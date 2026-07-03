// Server-only tx history log backed by lib/db.ts.
import { getDb } from "./db";
import { env } from "./env";

if (typeof window !== "undefined") {
  throw new Error("lib/txlog.ts must never be imported on the client");
}

export type TxOrigin = "manual" | "automation";

// Passed by routes (or the worker) into sendTransactions so every sent tx
// lands in tx_log without per-route logging code.
export interface TxLogMeta {
  action: string; // e.g. "liquidity.add", "position.recenter", "swap"
  pool?: string;
  origin?: TxOrigin;
}

export interface TxLogEntry {
  id: number;
  createdAt: number;
  wallet: string;
  pool: string | null;
  action: string;
  origin: TxOrigin;
  step: number;
  status: "confirmed" | "failed";
  signature: string | null;
  error: string | null;
}

export function logTx(row: {
  wallet: string;
  meta: TxLogMeta;
  step: number;
  status: "confirmed" | "failed";
  signature?: string;
  error?: string;
}) {
  getDb()
    .prepare(
      `INSERT INTO tx_log (created_at, wallet, pool, action, origin, step, status, signature, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      Date.now(),
      row.wallet,
      row.meta.pool ?? env.POOL_ADDRESS,
      row.meta.action,
      row.meta.origin ?? "manual",
      row.step,
      row.status,
      row.signature ?? null,
      row.error ?? null,
    );
}

export function listTxLog(opts: {
  wallet?: string;
  pool?: string;
  limit?: number;
}): TxLogEntry[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts.wallet) {
    where.push("wallet = ?");
    params.push(opts.wallet);
  }
  if (opts.pool) {
    where.push("pool = ?");
    params.push(opts.pool);
  }
  const sql = `
    SELECT id, created_at, wallet, pool, action, origin, step, status, signature, error
    FROM tx_log
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY id DESC
    LIMIT ?`;
  params.push(Math.min(opts.limit ?? 100, 500));
  const rows = getDb().prepare(sql).all(...params) as {
    id: number;
    created_at: number;
    wallet: string;
    pool: string | null;
    action: string;
    origin: TxOrigin;
    step: number;
    status: "confirmed" | "failed";
    signature: string | null;
    error: string | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.created_at,
    wallet: r.wallet,
    pool: r.pool,
    action: r.action,
    origin: r.origin,
    step: r.step,
    status: r.status,
    signature: r.signature,
    error: r.error,
  }));
}
