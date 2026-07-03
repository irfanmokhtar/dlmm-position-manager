// Long-lived background worker. Runs beside the Next server, shares lib/ (and
// therefore the same local-keypair trust model — secrets never leave this box).
//
//   npm run worker
//
// Each tick builds ONE shared state snapshot and hands it to every registered
// job (snapshots, alerts, automation). Position discovery is a single
// getAllLbPairPositionsByUser scan per wallet (same call the dashboard's
// /api/portfolio uses); watch-only pools (watchlist/rules/policies but no
// position) are topped up via getDlmm. Heartbeat goes to the kv table so the
// UI can show liveness.
import DLMM from "@meteora-ag/dlmm";
import { PublicKey } from "@solana/web3.js";
import { getDb, kvSet } from "../lib/db";
import { env } from "../lib/env";
import { getDlmm } from "../lib/dlmm";
import { getConnection, listWallets } from "../lib/solana";
import { jobs } from "./jobs";
import type { PoolTickState, TickContext } from "./types";

const INTERVAL_MS = Number(process.env.WORKER_INTERVAL_MS || 30_000);

// Pools that must be watched even without an open position: env default ∪
// watchlist ∪ anything an enabled alert rule or active policy references.
function pinnedPools(): string[] {
  const db = getDb();
  const set = new Set<string>([env.POOL_ADDRESS]);
  const add = (rows: { pool: string }[]) => rows.forEach((r) => set.add(r.pool));
  add(db.prepare("SELECT address AS pool FROM pools").all() as { pool: string }[]);
  add(
    db.prepare("SELECT DISTINCT pool FROM alert_rules WHERE enabled = 1").all() as {
      pool: string;
    }[],
  );
  add(
    db
      .prepare("SELECT DISTINCT pool FROM automation_policies WHERE mode IN ('paper','live')")
      .all() as { pool: string }[],
  );
  return [...set];
}

async function buildTickState(at: number): Promise<TickContext> {
  const connection = getConnection();
  const states = new Map<string, PoolTickState>();

  // Position-bearing pools: one scan per wallet.
  for (const w of listWallets()) {
    const byUser = await DLMM.getAllLbPairPositionsByUser(
      connection,
      new PublicKey(w.pubkey),
    );
    for (const [pool, info] of byUser) {
      let state = states.get(pool);
      if (!state) {
        const binStep = info.lbPair.binStep;
        const activeId = info.lbPair.activeId;
        const dx = info.tokenX.mint.decimals;
        const dy = info.tokenY.mint.decimals;
        state = {
          pool,
          activeBinId: activeId,
          // geometric bin price adjusted for decimals — same fallback as /api/portfolio
          activePrice: Math.pow(1 + binStep / 10000, activeId) * 10 ** (dx - dy),
          dx,
          dy,
          byWallet: [],
        };
        states.set(pool, state);
      }
      if (info.lbPairPositionsData.length) {
        state.byWallet.push({ wallet: w.pubkey, positions: info.lbPairPositionsData });
      }
    }
  }

  // Watch-only pools (no position yet): fetch live state via the cached DLMM.
  for (const pool of pinnedPools()) {
    if (states.has(pool)) continue;
    try {
      const dlmm = await getDlmm(pool);
      const active = await dlmm.getActiveBin();
      states.set(pool, {
        pool,
        activeBinId: active.binId,
        activePrice: Number(active.pricePerToken),
        dx: dlmm.tokenX.mint.decimals,
        dy: dlmm.tokenY.mint.decimals,
        byWallet: [],
      });
    } catch (e) {
      console.error(`[worker] state fetch failed for pool ${pool}:`, e);
    }
  }

  return { at, pools: [...states.values()] };
}

let tickCount = 0;

async function tick() {
  const ctx = await buildTickState(Date.now());
  for (const job of jobs) {
    try {
      await job.run(ctx);
    } catch (e) {
      console.error(`[worker] job ${job.name} failed:`, e);
    }
  }
  tickCount++;
  kvSet(
    "worker.heartbeat",
    JSON.stringify({ ts: Date.now(), tickCount, intervalMs: INTERVAL_MS }),
  );
}

async function main() {
  console.log(
    `[worker] starting: interval=${INTERVAL_MS}ms jobs=[${jobs.map((j) => j.name).join(", ") || "none"}]`,
  );
  // Serialized loop (no overlapping ticks): sleep AFTER each tick completes.
  for (;;) {
    const started = Date.now();
    try {
      await tick();
    } catch (e) {
      console.error("[worker] tick failed:", e);
    }
    const elapsed = Date.now() - started;
    await new Promise((r) => setTimeout(r, Math.max(1000, INTERVAL_MS - elapsed)));
  }
}

main().catch((e) => {
  console.error("[worker] fatal:", e);
  process.exit(1);
});
