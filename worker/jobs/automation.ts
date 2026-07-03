// Automation engine. Evaluates per-position policies against the shared tick
// state and executes (live) or simulates (paper) the resulting action.
//
// Guardrail order, all before any send:
//   kill switch → trigger → cooldown → daily cap → build txs → simulation must
//   pass → SOL fee floor → price sanity vs the Meteora data API.
// Actions are recorded BEFORE sending (status 'pending'); rows still pending
// at worker start are flagged needs_review and never auto-retried, so a crash
// mid-send can't double-execute. stop_loss additionally self-disables in the
// same DB transaction that records the pending action (at-most-once).
import BN from "bn.js";
import { PublicKey, Transaction } from "@solana/web3.js";
import { StrategyType, type LbPosition } from "@meteora-ag/dlmm";
import { getDb } from "../../lib/db";
import { getDlmm } from "../../lib/dlmm";
import { getConnection, getWallet } from "../../lib/solana";
import { previewTransactions, sendTransactions, instructionsToTxs } from "../../lib/tx";
import { killSwitchOn, type Policy, type PolicyKind } from "../../lib/automation";
import { meteoraApi } from "../../lib/meteora-api";
import { sendTelegram } from "../../lib/telegram";
import { toRaw } from "../../lib/amount";
import type { Job, PoolTickState, TickContext } from "../types";
import { positionFeesQuote, toUiNum } from "../value";

const SOL_FEE_FLOOR_LAMPORTS = Number(process.env.AUTOMATION_SOL_FLOOR || 0.02e9);
const PRICE_SANITY_MAX_DIVERGENCE = 0.02; // 2%

const STRATEGY: Record<string, StrategyType> = {
  Spot: StrategyType.Spot,
  Curve: StrategyType.Curve,
  BidAsk: StrategyType.BidAsk,
};

const shortKey = (k: string, n = 4) => `${k.slice(0, n)}…${k.slice(-n)}`;

interface PolicyRowLite {
  id: number;
  state: string | null;
}

interface Trigger {
  summary: string;
  detail: Record<string, unknown>;
}

// ── trigger evaluation ───────────────────────────────────────────────────────

function findPosition(
  state: PoolTickState,
  policy: Policy,
): LbPosition | null {
  const w = state.byWallet.find((x) => x.wallet === policy.wallet);
  return (
    w?.positions.find((p) => p.publicKey.toBase58() === policy.position) ?? null
  );
}

function checkTrigger(
  policy: Policy,
  state: PoolTickState,
  pos: LbPosition,
  now: number,
  stateOut: { value: string | null },
): Trigger | null {
  const params = policy.params as Record<string, number | string>;
  const lower = pos.positionData.lowerBinId;
  const upper = pos.positionData.upperBinId;

  switch (policy.kind) {
    case "auto_recenter": {
      const minutes = Number(params.minutes ?? 0);
      const out = state.activeBinId < lower || state.activeBinId > upper;
      if (!out) return null; // stateOut stays null → timer resets
      const prev = (policy.state ?? {}) as { outSince?: number };
      const outSince = prev.outSince ?? now;
      stateOut.value = JSON.stringify({ outSince });
      if (now - outSince < minutes * 60_000) return null;
      return {
        summary: `out of range ${Math.round((now - outSince) / 60_000)}m (active ${state.activeBinId}, range ${lower}–${upper})`,
        detail: { activeBinId: state.activeBinId, lower, upper, outSince },
      };
    }

    case "trailing_recenter": {
      const drift = Number(params.driftBins ?? 0);
      const center = Math.round((lower + upper) / 2);
      const d = Math.abs(state.activeBinId - center);
      if (d <= drift) return null;
      return {
        summary: `drifted ${d} bins from center ${center} (max ${drift})`,
        detail: { activeBinId: state.activeBinId, center, drift: d },
      };
    }

    case "auto_compound": {
      const usd = Number(params.usd ?? 0);
      const fees = positionFeesQuote(state, pos);
      if (fees < usd) return null;
      return {
        summary: `unclaimed fees $${fees.toFixed(2)} ≥ $${usd}`,
        detail: { feesQuote: fees, threshold: usd },
      };
    }

    case "stop_loss": {
      const price = Number(params.price);
      const dir = params.direction === "above" ? "above" : "below";
      const hit =
        dir === "below" ? state.activePrice <= price : state.activePrice >= price;
      if (!hit) return null;
      return {
        summary: `price ${state.activePrice.toFixed(4)} crossed ${dir} ${price}`,
        detail: { activePrice: state.activePrice, threshold: price, direction: dir },
      };
    }
  }
}

// ── action building (shared by paper + live) ────────────────────────────────

async function buildTxs(
  policy: Policy,
  state: PoolTickState,
  pos: LbPosition,
): Promise<{ txs: Transaction[]; summary: Record<string, unknown> }> {
  const dlmm = await getDlmm(policy.pool);
  const owner = new PublicKey(policy.wallet);
  const params = policy.params as Record<string, number | string>;

  switch (policy.kind) {
    case "auto_recenter":
    case "trailing_recenter": {
      const strategy = STRATEGY[String(params.strategy ?? "Spot")] ?? StrategyType.Spot;
      const { positionData } = await dlmm.getPosition(pos.publicKey);
      const sim = await dlmm.simulateRebalancePositionWithBalancedStrategy(
        pos.publicKey,
        positionData,
        strategy,
        toRaw("0", state.dx),
        toRaw("0", state.dy),
        new BN(10000),
        new BN(10000),
      );
      const { initBinArrayInstructions, rebalancePositionInstruction } =
        await dlmm.rebalancePosition(sim, new BN(10), owner);
      // rebalancePositionInstruction is one atomic tx's worth — never chunk it.
      const txs = instructionsToTxs([
        { ixs: initBinArrayInstructions, perTx: 8 },
        {
          ixs: rebalancePositionInstruction,
          perTx: Math.max(rebalancePositionInstruction.length, 1),
        },
      ]);
      return {
        txs,
        summary: {
          kind: "recenter",
          initBinArrayIxs: initBinArrayInstructions.length,
          txCount: txs.length,
        },
      };
    }

    case "auto_compound": {
      // Step 1: claim swap fees. The re-add (step 2) is built AFTER the claim
      // confirms, from the claimed amounts — see executeCompoundReAdd.
      const txs = await dlmm.claimSwapFee({ owner, position: pos });
      return { txs, summary: { kind: "compound.claim", txCount: txs.length } };
    }

    case "stop_loss": {
      const txsOrOne = await dlmm.removeLiquidity({
        user: owner,
        position: pos.publicKey,
        fromBinId: pos.positionData.lowerBinId,
        toBinId: pos.positionData.upperBinId,
        bps: new BN(10000),
        shouldClaimAndClose: true,
      });
      const txs = Array.isArray(txsOrOne) ? txsOrOne : [txsOrOne];
      return { txs, summary: { kind: "stop_loss.exit", txCount: txs.length } };
    }
  }
}

// Step 2 of auto_compound: redeposit the claimed fee amounts across the
// position's existing range with the configured preset strategy.
async function buildCompoundReAdd(
  policy: Policy,
  state: PoolTickState,
  pos: LbPosition,
): Promise<Transaction | null> {
  const feeX = pos.positionData.feeX;
  const feeY = pos.positionData.feeY;
  if (feeX.isZero() && feeY.isZero()) return null;
  const dlmm = await getDlmm(policy.pool);
  const params = policy.params as Record<string, number | string>;
  const strategy = STRATEGY[String(params.strategy ?? "Spot")] ?? StrategyType.Spot;
  return dlmm.addLiquidityByStrategy({
    positionPubKey: pos.publicKey,
    totalXAmount: feeX,
    totalYAmount: feeY,
    strategy: {
      minBinId: pos.positionData.lowerBinId,
      maxBinId: pos.positionData.upperBinId,
      strategyType: strategy,
    },
    user: new PublicKey(policy.wallet),
  });
}

// ── guardrails ───────────────────────────────────────────────────────────────

function countActionsLast24h(policyId: number): number {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS c FROM automation_actions
       WHERE policy_id = ? AND created_at > ? AND decision IN ('executed','simulated')`,
    )
    .get(policyId, Date.now() - 86_400_000) as { c: number };
  return row.c;
}

async function priceSane(policy: Policy, state: PoolTickState): Promise<boolean> {
  try {
    const apiPool = await meteoraApi.pool(policy.pool);
    const apiPrice = Number(apiPool.current_price);
    if (!Number.isFinite(apiPrice) || apiPrice <= 0) return true; // no reference — don't block
    return (
      Math.abs(state.activePrice - apiPrice) / apiPrice <= PRICE_SANITY_MAX_DIVERGENCE
    );
  } catch {
    return true; // data API down — on-chain state is still authoritative
  }
}

// ── action recording ─────────────────────────────────────────────────────────

function recordSkip(policy: Policy, reason: string, trigger: Trigger | null) {
  getDb()
    .prepare(
      `INSERT INTO automation_actions
         (policy_id, created_at, mode, decision, reason, trigger_json, status)
       VALUES (?, ?, ?, 'skipped', ?, ?, 'done')`,
    )
    .run(
      policy.id,
      Date.now(),
      policy.mode === "live" ? "live" : "paper",
      reason,
      trigger ? JSON.stringify(trigger.detail) : null,
    );
}

// Insert the pending action; for stop_loss also flip the policy to disabled in
// the SAME transaction so it can never fire twice even across a crash.
function recordPendingAction(policy: Policy, trigger: Trigger): number {
  const db = getDb();
  let actionId = 0;
  const txn = db.transaction(() => {
    const res = db
      .prepare(
        `INSERT INTO automation_actions
           (policy_id, created_at, mode, decision, reason, trigger_json, status)
         VALUES (?, ?, 'live', 'executed', NULL, ?, 'pending')`,
      )
      .run(policy.id, Date.now(), JSON.stringify(trigger.detail));
    actionId = Number(res.lastInsertRowid);
    if (policy.kind === "stop_loss") {
      db.prepare("UPDATE automation_policies SET mode = 'disabled' WHERE id = ?").run(
        policy.id,
      );
    }
  });
  txn();
  return actionId;
}

function finishAction(
  actionId: number,
  status: "done" | "failed",
  result: unknown,
  error?: string,
) {
  getDb()
    .prepare(
      "UPDATE automation_actions SET status = ?, result_json = ?, error = ? WHERE id = ?",
    )
    .run(status, JSON.stringify(result ?? null), error ?? null, actionId);
}

function touchPolicy(policy: Policy, stateJson: string | null, at: number) {
  getDb()
    .prepare(
      "UPDATE automation_policies SET last_action_at = ?, state = ? WHERE id = ?",
    )
    .run(at, stateJson, policy.id);
}

// ── engine ───────────────────────────────────────────────────────────────────

let recoveredStalePending = false;

function recoverStalePending() {
  if (recoveredStalePending) return;
  recoveredStalePending = true;
  const res = getDb()
    .prepare(
      "UPDATE automation_actions SET status = 'needs_review', error = COALESCE(error, 'worker restarted mid-send') WHERE status = 'pending'",
    )
    .run();
  if (res.changes > 0) {
    console.warn(
      `[automation] flagged ${res.changes} interrupted action(s) as needs_review — inspect before re-enabling`,
    );
  }
}

async function notify(text: string) {
  await sendTelegram(`<b>DLMM automation</b>\n${text}`);
}

async function runPolicy(policy: Policy, state: PoolTickState, now: number) {
  const pos = findPosition(state, policy);
  const label = `${policy.kind}#${policy.id} ${shortKey(policy.position)}`;

  if (!pos) {
    // Position gone (closed elsewhere). Disable so it stops evaluating.
    getDb()
      .prepare("UPDATE automation_policies SET mode = 'disabled' WHERE id = ?")
      .run(policy.id);
    console.warn(`[automation] ${label}: position not found — policy disabled`);
    return;
  }

  const stateOut: { value: string | null } = { value: null };
  const trigger = checkTrigger(policy, state, pos, now, stateOut);
  if (!trigger) {
    if (stateOut.value !== JSON.stringify(policy.state ?? null) ) {
      getDb()
        .prepare("UPDATE automation_policies SET state = ? WHERE id = ?")
        .run(stateOut.value, policy.id);
    }
    return;
  }

  // Cooldown (silent — no row spam while waiting).
  if (policy.lastActionAt && now - policy.lastActionAt < policy.cooldownSec * 1000) {
    return;
  }

  // Daily cap.
  const used = countActionsLast24h(policy.id);
  if (used >= policy.maxActionsPerDay) {
    // Log the cap hit once per cooldown window, then stay quiet.
    recordSkip(policy, `cap: ${used}/${policy.maxActionsPerDay} actions in 24h`, trigger);
    touchPolicy(policy, stateOut.value, now);
    await notify(`⚠️ ${label}: daily cap reached (${used}/${policy.maxActionsPerDay}), trigger: ${trigger.summary}`);
    return;
  }

  // Build + simulate (both modes).
  const wallet = getWallet(policy.wallet);
  const { txs, summary } = await buildTxs(policy, state, pos);
  if (txs.length === 0) {
    recordSkip(policy, "nothing to do", trigger);
    touchPolicy(policy, stateOut.value, now);
    return;
  }
  const preview = await previewTransactions(txs, wallet);

  if (policy.mode === "paper") {
    getDb()
      .prepare(
        `INSERT INTO automation_actions
           (policy_id, created_at, mode, decision, reason, trigger_json, result_json, status, error)
         VALUES (?, ?, 'paper', 'simulated', NULL, ?, ?, ?, ?)`,
      )
      .run(
        policy.id,
        now,
        JSON.stringify(trigger.detail),
        JSON.stringify({ summary, preview }),
        preview.ok ? "done" : "failed",
        preview.ok ? null : preview.error ?? "simulation failed",
      );
    touchPolicy(policy, stateOut.value, now);
    console.log(`[automation] ${label} (paper): ${trigger.summary} → sim ${preview.ok ? "ok" : "FAILED"}`);
    return;
  }

  // LIVE preconditions.
  if (killSwitchOn()) {
    recordSkip(policy, "kill switch on", trigger);
    return;
  }
  if (!preview.ok) {
    recordSkip(policy, `simulation failed: ${preview.error ?? "unknown"}`, trigger);
    touchPolicy(policy, stateOut.value, now);
    await notify(`⚠️ ${label}: trigger hit but simulation failed — skipped.\n${trigger.summary}`);
    return;
  }
  const balance = await getConnection().getBalance(wallet.publicKey);
  if (balance < SOL_FEE_FLOOR_LAMPORTS) {
    recordSkip(policy, `SOL balance ${(balance / 1e9).toFixed(4)} below fee floor`, trigger);
    await notify(`⚠️ ${label}: skipped — SOL balance too low for fees.`);
    return;
  }
  if (!(await priceSane(policy, state))) {
    recordSkip(policy, "price sanity check failed (on-chain vs data API divergence)", trigger);
    await notify(`⚠️ ${label}: skipped — price sanity check failed.`);
    return;
  }

  // Execute. Record first (crash safety), then send.
  const actionId = recordPendingAction(policy, trigger);
  touchPolicy(policy, stateOut.value, now);
  try {
    const results = await sendTransactions(txs, wallet, [], {
      action: `automation.${policy.kind}`,
      pool: policy.pool,
      origin: "automation",
    });
    const ok = results.every((r) => r.ok) && results.length > 0;

    // auto_compound step 2: redeposit claimed fees after the claim landed.
    let compound: unknown;
    if (ok && policy.kind === "auto_compound") {
      const reAdd = await buildCompoundReAdd(policy, state, pos);
      if (reAdd) {
        const reResults = await sendTransactions(reAdd, wallet, [], {
          action: "automation.auto_compound.readd",
          pool: policy.pool,
          origin: "automation",
        });
        compound = reResults.map((r) => ({ ok: r.ok, signature: r.signature, error: r.error }));
      }
    }

    const resultPayload = {
      summary,
      steps: results.map((r) => ({ ok: r.ok, signature: r.signature, error: r.error })),
      compound,
    };
    finishAction(actionId, ok ? "done" : "failed", resultPayload, ok ? undefined : "one or more txs failed");
    const sigs = results
      .filter((r) => r.signature)
      .map((r) => `https://solscan.io/tx/${r.signature}`)
      .join("\n");
    await notify(
      `${ok ? "✅" : "❌"} ${label} (live): ${trigger.summary}\n${sigs}${ok ? "" : "\nOne or more transactions failed — check the action feed."}`,
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    finishAction(actionId, "failed", null, msg);
    await notify(`❌ ${label} (live) errored: ${msg}`);
  }
}

export const automationJob: Job = {
  name: "automation",
  async run(ctx: TickContext) {
    recoverStalePending();
    const db = getDb();
    const rows = db
      .prepare("SELECT * FROM automation_policies WHERE mode IN ('paper','live') ORDER BY wallet, id")
      .all() as (PolicyRowLite & Record<string, unknown>)[];

    for (const raw of rows) {
      const policy: Policy = {
        id: raw.id as number,
        createdAt: raw.created_at as number,
        wallet: raw.wallet as string,
        pool: raw.pool as string,
        position: raw.position as string,
        kind: raw.kind as PolicyKind,
        params: JSON.parse(raw.params as string),
        mode: raw.mode as Policy["mode"],
        maxActionsPerDay: raw.max_actions_per_day as number,
        cooldownSec: raw.cooldown_sec as number,
        lastActionAt: raw.last_action_at as number | null,
        state: raw.state ? JSON.parse(raw.state as string) : null,
      };
      const state = ctx.pools.find((p) => p.pool === policy.pool);
      if (!state) continue;
      try {
        // Policies ordered by wallet; execution within the loop is strictly
        // sequential, so a wallet never has two in-flight transactions.
        await runPolicy(policy, state, ctx.at);
      } catch (e) {
        console.error(`[automation] policy ${policy.id} failed:`, e);
      }
    }
  },
};
