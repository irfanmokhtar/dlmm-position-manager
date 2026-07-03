// Periodic per-position snapshots. Powers value_drop alerts now and the
// analytics/performance views later. Runs every SNAPSHOT_INTERVAL_MS (default
// 5 min) regardless of the worker tick rate.
import { getDb, kvGet, kvSet } from "../../lib/db";
import type { Job, TickContext } from "../types";
import { positionFeesQuote, positionValueQuote } from "../value";

const SNAPSHOT_INTERVAL_MS = Number(process.env.SNAPSHOT_INTERVAL_MS || 300_000);

export const snapshotsJob: Job = {
  name: "snapshots",
  async run(ctx: TickContext) {
    const last = Number(kvGet("snapshots.lastRun") || 0);
    if (ctx.at - last < SNAPSHOT_INTERVAL_MS) return;

    const db = getDb();
    const insert = db.prepare(
      `INSERT INTO snapshots
         (created_at, wallet, pool, position, active_bin, lower_bin, upper_bin,
          price, value_quote, amount_x, amount_y, fees_x, fees_y, fee_value_quote)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const state of ctx.pools) {
      for (const w of state.byWallet) {
        for (const p of w.positions) {
          const d = p.positionData;
          insert.run(
            ctx.at,
            w.wallet,
            state.pool,
            p.publicKey.toBase58(),
            state.activeBinId,
            d.lowerBinId,
            d.upperBinId,
            state.activePrice,
            positionValueQuote(state, p),
            d.totalXAmount.toString(),
            d.totalYAmount.toString(),
            d.feeX.toString(),
            d.feeY.toString(),
            positionFeesQuote(state, p),
          );
        }
      }
    }
    kvSet("snapshots.lastRun", String(ctx.at));
  },
};
