// Alert-rule evaluation. Each tick, every enabled rule is checked against the
// shared pool state. Fire-once semantics: a rule fires when armed and its
// condition holds, then stays quiet until it re-arms (condition clears) or its
// cooldown elapses.
import { getDb } from "../../lib/db";
import { sendTelegram } from "../../lib/telegram";
import type { Job, PoolTickState, TickContext } from "../types";
import { positionFeesQuote, positionValueQuote } from "../value";

interface RuleRow {
  id: number;
  wallet: string | null;
  pool: string;
  position: string | null;
  kind: "price_cross" | "out_of_range" | "fees_above" | "value_drop";
  params: string;
  enabled: number;
  cooldown_sec: number;
  last_fired_at: number | null;
  armed: number;
  state: string | null;
}

interface Firing {
  message: string;
  value: string;
  position?: string;
  wallet?: string;
}

const shortKey = (k: string, n = 4) => `${k.slice(0, n)}…${k.slice(-n)}`;

// Positions the rule applies to, flattened with their wallet.
function scopedPositions(state: PoolTickState, rule: RuleRow) {
  return state.byWallet
    .filter((w) => !rule.wallet || w.wallet === rule.wallet)
    .flatMap((w) =>
      w.positions
        .filter((p) => !rule.position || p.publicKey.toBase58() === rule.position)
        .map((p) => ({ wallet: w.wallet, p })),
    );
}

// Evaluate one rule. Returns `null` when the condition does not hold (rule
// re-arms), or a Firing when it does. `stateOut` persists scratch (e.g.
// out-of-range start time) even while not yet firing.
function evaluate(
  rule: RuleRow,
  state: PoolTickState,
  now: number,
  stateOut: { value: string | null },
): Firing | null {
  const params = JSON.parse(rule.params) as Record<string, number | string>;

  switch (rule.kind) {
    case "price_cross": {
      const target = Number(params.price);
      const dir = params.direction === "below" ? "below" : "above";
      const hit =
        dir === "above" ? state.activePrice >= target : state.activePrice <= target;
      if (!hit) return null;
      return {
        message: `price ${state.activePrice.toFixed(4)} crossed ${dir} ${target}`,
        value: state.activePrice.toFixed(6),
      };
    }

    case "out_of_range": {
      const minutes = Number(params.minutes ?? 0);
      const scoped = scopedPositions(state, rule);
      const out = scoped.filter(
        ({ p }) =>
          state.activeBinId < p.positionData.lowerBinId ||
          state.activeBinId > p.positionData.upperBinId,
      );
      if (out.length === 0) return null; // back in range → re-arm, clear timer
      const prev = rule.state ? (JSON.parse(rule.state) as { outSince?: number }) : {};
      const outSince = prev.outSince ?? now;
      stateOut.value = JSON.stringify({ outSince });
      if (now - outSince < minutes * 60_000) return null;
      const first = out[0];
      return {
        message: `${out.length} position(s) out of range for ${Math.round((now - outSince) / 60_000)}m (active bin ${state.activeBinId}, e.g. ${shortKey(first.p.publicKey.toBase58())})`,
        value: String(state.activeBinId),
        position: first.p.publicKey.toBase58(),
        wallet: first.wallet,
      };
    }

    case "fees_above": {
      const usd = Number(params.usd);
      const scoped = scopedPositions(state, rule);
      let best: { wallet: string; pos: string; fees: number } | null = null;
      for (const { wallet, p } of scoped) {
        const fees = positionFeesQuote(state, p);
        if (fees >= usd && (!best || fees > best.fees)) {
          best = { wallet, pos: p.publicKey.toBase58(), fees };
        }
      }
      if (!best) return null;
      return {
        message: `unclaimed fees $${best.fees.toFixed(2)} ≥ $${usd} on ${shortKey(best.pos)}`,
        value: best.fees.toFixed(2),
        position: best.pos,
        wallet: best.wallet,
      };
    }

    case "value_drop": {
      const pct = Number(params.pct);
      const db = getDb();
      const scoped = scopedPositions(state, rule);
      for (const { wallet, p } of scoped) {
        const pos = p.publicKey.toBase58();
        const ref = db
          .prepare(
            `SELECT value_quote FROM snapshots WHERE position = ? ORDER BY id DESC LIMIT 1`,
          )
          .get(pos) as { value_quote: number | null } | undefined;
        if (!ref?.value_quote) continue;
        const nowVal = positionValueQuote(state, p);
        const dropPct = ((ref.value_quote - nowVal) / ref.value_quote) * 100;
        if (dropPct >= pct) {
          return {
            message: `position ${shortKey(pos)} value dropped ${dropPct.toFixed(1)}% (from $${ref.value_quote.toFixed(2)} to $${nowVal.toFixed(2)})`,
            value: dropPct.toFixed(2),
            position: pos,
            wallet,
          };
        }
      }
      return null;
    }
  }
}

async function deliver(rule: RuleRow, state: PoolTickState, firing: Firing) {
  const db = getDb();
  const message = `[${rule.kind}] ${firing.message}`;
  const res = db
    .prepare(
      `INSERT INTO alerts (rule_id, created_at, pool, wallet, position, kind, message, value, delivered)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    )
    .run(
      rule.id,
      Date.now(),
      rule.pool,
      firing.wallet ?? rule.wallet,
      firing.position ?? rule.position,
      rule.kind,
      message,
      firing.value,
    );
  const base = process.env.APP_URL || "http://localhost:3000";
  const link = firing.position ? `\n${base}/positions/${firing.position}` : "";
  const sent = await sendTelegram(
    `<b>DLMM alert</b> · pool ${shortKey(state.pool)}\n${message}${link}`,
  );
  if (sent) {
    db.prepare("UPDATE alerts SET delivered = 1 WHERE id = ?").run(
      res.lastInsertRowid,
    );
  }
}

export const alertsJob: Job = {
  name: "alerts",
  async run(ctx: TickContext) {
    const db = getDb();
    const rules = db
      .prepare("SELECT * FROM alert_rules WHERE enabled = 1")
      .all() as RuleRow[];

    for (const rule of rules) {
      const state = ctx.pools.find((p) => p.pool === rule.pool);
      if (!state) continue;

      const stateOut: { value: string | null } = { value: null };
      let firing: Firing | null = null;
      try {
        firing = evaluate(rule, state, ctx.at, stateOut);
      } catch (e) {
        console.error(`[alerts] rule ${rule.id} evaluation failed:`, e);
        continue;
      }

      if (!firing) {
        // Condition clear → re-arm; persist/clear scratch state.
        db.prepare("UPDATE alert_rules SET armed = 1, state = ? WHERE id = ?").run(
          stateOut.value,
          rule.id,
        );
        continue;
      }

      const cooldownOver =
        !rule.last_fired_at || ctx.at - rule.last_fired_at >= rule.cooldown_sec * 1000;
      if (!rule.armed && !cooldownOver) {
        db.prepare("UPDATE alert_rules SET state = ? WHERE id = ?").run(
          stateOut.value,
          rule.id,
        );
        continue;
      }

      await deliver(rule, state, firing);
      db.prepare(
        "UPDATE alert_rules SET armed = 0, last_fired_at = ?, state = ? WHERE id = ?",
      ).run(ctx.at, stateOut.value, rule.id);
    }
  },
};
