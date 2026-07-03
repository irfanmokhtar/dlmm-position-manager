// Server-only alert rule/history persistence helpers (used by API routes; the
// worker evaluates rules directly in worker/jobs/alerts.ts).
import { getDb } from "./db";

if (typeof window !== "undefined") {
  throw new Error("lib/alerts.ts must never be imported on the client");
}

export type AlertKind = "price_cross" | "out_of_range" | "fees_above" | "value_drop";

export interface AlertRule {
  id: number;
  createdAt: number;
  wallet: string | null;
  pool: string;
  position: string | null;
  kind: AlertKind;
  params: Record<string, unknown>;
  enabled: boolean;
  cooldownSec: number;
  lastFiredAt: number | null;
}

export interface AlertEvent {
  id: number;
  ruleId: number | null;
  createdAt: number;
  pool: string | null;
  wallet: string | null;
  position: string | null;
  kind: string;
  message: string;
  value: string | null;
  delivered: boolean;
}

interface RuleRow {
  id: number;
  created_at: number;
  wallet: string | null;
  pool: string;
  position: string | null;
  kind: AlertKind;
  params: string;
  enabled: number;
  cooldown_sec: number;
  last_fired_at: number | null;
}

function toRule(r: RuleRow): AlertRule {
  return {
    id: r.id,
    createdAt: r.created_at,
    wallet: r.wallet,
    pool: r.pool,
    position: r.position,
    kind: r.kind,
    params: JSON.parse(r.params),
    enabled: Boolean(r.enabled),
    cooldownSec: r.cooldown_sec,
    lastFiredAt: r.last_fired_at,
  };
}

export function listRules(wallet?: string): AlertRule[] {
  const db = getDb();
  const rows = (
    wallet
      ? db
          .prepare(
            "SELECT * FROM alert_rules WHERE wallet IS NULL OR wallet = ? ORDER BY id DESC",
          )
          .all(wallet)
      : db.prepare("SELECT * FROM alert_rules ORDER BY id DESC").all()
  ) as RuleRow[];
  return rows.map(toRule);
}

export function createRule(input: {
  wallet?: string;
  pool: string;
  position?: string;
  kind: AlertKind;
  params: Record<string, unknown>;
  cooldownSec?: number;
}): AlertRule {
  const db = getDb();
  const res = db
    .prepare(
      `INSERT INTO alert_rules (created_at, wallet, pool, position, kind, params, enabled, cooldown_sec, armed)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1)`,
    )
    .run(
      Date.now(),
      input.wallet ?? null,
      input.pool,
      input.position ?? null,
      input.kind,
      JSON.stringify(input.params),
      input.cooldownSec ?? 1800,
    );
  const row = db
    .prepare("SELECT * FROM alert_rules WHERE id = ?")
    .get(res.lastInsertRowid) as RuleRow;
  return toRule(row);
}

export function setRuleEnabled(id: number, enabled: boolean): boolean {
  const res = getDb()
    .prepare("UPDATE alert_rules SET enabled = ?, armed = 1, state = NULL WHERE id = ?")
    .run(enabled ? 1 : 0, id);
  return res.changes > 0;
}

export function deleteRule(id: number): boolean {
  return getDb().prepare("DELETE FROM alert_rules WHERE id = ?").run(id).changes > 0;
}

export function listAlerts(opts: { wallet?: string; limit?: number }): AlertEvent[] {
  const db = getDb();
  const limit = Math.min(opts.limit ?? 100, 500);
  const rows = (
    opts.wallet
      ? db
          .prepare(
            "SELECT * FROM alerts WHERE wallet IS NULL OR wallet = ? ORDER BY id DESC LIMIT ?",
          )
          .all(opts.wallet, limit)
      : db.prepare("SELECT * FROM alerts ORDER BY id DESC LIMIT ?").all(limit)
  ) as {
    id: number;
    rule_id: number | null;
    created_at: number;
    pool: string | null;
    wallet: string | null;
    position: string | null;
    kind: string;
    message: string;
    value: string | null;
    delivered: number;
  }[];
  return rows.map((r) => ({
    id: r.id,
    ruleId: r.rule_id,
    createdAt: r.created_at,
    pool: r.pool,
    wallet: r.wallet,
    position: r.position,
    kind: r.kind,
    message: r.message,
    value: r.value,
    delivered: Boolean(r.delivered),
  }));
}
