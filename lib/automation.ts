// Server-only automation policy/action persistence + kill switch. The engine
// that evaluates and executes policies lives in worker/jobs/automation.ts.
import { getDb, kvGet, kvSet } from "./db";

if (typeof window !== "undefined") {
  throw new Error("lib/automation.ts must never be imported on the client");
}

export type PolicyKind =
  | "auto_recenter"
  | "trailing_recenter"
  | "auto_compound"
  | "stop_loss";

// paper: full pipeline with dryRun simulation only (default for new policies).
// live: signs and sends. paused: kept but not evaluated. disabled: terminal
// (stop_loss self-disables after firing).
export type PolicyMode = "paper" | "live" | "paused" | "disabled";

export interface Policy {
  id: number;
  createdAt: number;
  wallet: string;
  pool: string;
  position: string;
  kind: PolicyKind;
  params: Record<string, unknown>;
  mode: PolicyMode;
  maxActionsPerDay: number;
  cooldownSec: number;
  lastActionAt: number | null;
  state: Record<string, unknown> | null;
}

export interface AutomationAction {
  id: number;
  policyId: number;
  createdAt: number;
  mode: "paper" | "live";
  decision: "executed" | "simulated" | "skipped";
  reason: string | null;
  trigger: Record<string, unknown> | null;
  result: unknown;
  status: "pending" | "done" | "failed" | "needs_review";
  error: string | null;
}

interface PolicyRow {
  id: number;
  created_at: number;
  wallet: string;
  pool: string;
  position: string;
  kind: PolicyKind;
  params: string;
  mode: PolicyMode;
  max_actions_per_day: number;
  cooldown_sec: number;
  last_action_at: number | null;
  state: string | null;
}

function toPolicy(r: PolicyRow): Policy {
  return {
    id: r.id,
    createdAt: r.created_at,
    wallet: r.wallet,
    pool: r.pool,
    position: r.position,
    kind: r.kind,
    params: JSON.parse(r.params),
    mode: r.mode,
    maxActionsPerDay: r.max_actions_per_day,
    cooldownSec: r.cooldown_sec,
    lastActionAt: r.last_action_at,
    state: r.state ? JSON.parse(r.state) : null,
  };
}

export function listPolicies(opts?: { wallet?: string; position?: string }): Policy[] {
  const db = getDb();
  const where: string[] = ["1=1"];
  const params: string[] = [];
  if (opts?.wallet) {
    where.push("wallet = ?");
    params.push(opts.wallet);
  }
  if (opts?.position) {
    where.push("position = ?");
    params.push(opts.position);
  }
  const rows = db
    .prepare(
      `SELECT * FROM automation_policies WHERE ${where.join(" AND ")} ORDER BY id DESC`,
    )
    .all(...params) as PolicyRow[];
  return rows.map(toPolicy);
}

export function getPolicy(id: number): Policy | null {
  const row = getDb()
    .prepare("SELECT * FROM automation_policies WHERE id = ?")
    .get(id) as PolicyRow | undefined;
  return row ? toPolicy(row) : null;
}

export function createPolicy(input: {
  wallet: string;
  pool: string;
  position: string;
  kind: PolicyKind;
  params: Record<string, unknown>;
  maxActionsPerDay?: number;
  cooldownSec?: number;
}): Policy {
  const db = getDb();
  const res = db
    .prepare(
      `INSERT INTO automation_policies
         (created_at, wallet, pool, position, kind, params, mode, max_actions_per_day, cooldown_sec)
       VALUES (?, ?, ?, ?, ?, ?, 'paper', ?, ?)`,
    )
    .run(
      Date.now(),
      input.wallet,
      input.pool,
      input.position,
      input.kind,
      JSON.stringify(input.params),
      input.maxActionsPerDay ?? 4,
      input.cooldownSec ?? 900,
    );
  return getPolicy(Number(res.lastInsertRowid))!;
}

export function updatePolicy(
  id: number,
  patch: { mode?: PolicyMode; params?: Record<string, unknown> },
): boolean {
  const db = getDb();
  const sets: string[] = [];
  const vals: string[] = [];
  if (patch.mode) {
    sets.push("mode = ?");
    vals.push(patch.mode);
  }
  if (patch.params) {
    sets.push("params = ?");
    vals.push(JSON.stringify(patch.params));
  }
  if (!sets.length) return false;
  return (
    db
      .prepare(`UPDATE automation_policies SET ${sets.join(", ")} WHERE id = ?`)
      .run(...vals, id).changes > 0
  );
}

export function deletePolicy(id: number): boolean {
  return (
    getDb().prepare("DELETE FROM automation_policies WHERE id = ?").run(id).changes > 0
  );
}

export function listActions(opts?: { policyId?: number; limit?: number }): AutomationAction[] {
  const db = getDb();
  const limit = Math.min(opts?.limit ?? 100, 500);
  const rows = (
    opts?.policyId
      ? db
          .prepare(
            "SELECT * FROM automation_actions WHERE policy_id = ? ORDER BY id DESC LIMIT ?",
          )
          .all(opts.policyId, limit)
      : db.prepare("SELECT * FROM automation_actions ORDER BY id DESC LIMIT ?").all(limit)
  ) as {
    id: number;
    policy_id: number;
    created_at: number;
    mode: "paper" | "live";
    decision: "executed" | "simulated" | "skipped";
    reason: string | null;
    trigger_json: string | null;
    result_json: string | null;
    status: "pending" | "done" | "failed" | "needs_review";
    error: string | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    policyId: r.policy_id,
    createdAt: r.created_at,
    mode: r.mode,
    decision: r.decision,
    reason: r.reason,
    trigger: r.trigger_json ? JSON.parse(r.trigger_json) : null,
    result: r.result_json ? JSON.parse(r.result_json) : null,
    status: r.status,
    error: r.error,
  }));
}

// ── kill switch ──────────────────────────────────────────────────────────────
// One global toggle: when on, the worker refuses every LIVE execution (paper
// simulations keep running so the pipeline stays observable).

export function killSwitchOn(): boolean {
  return kvGet("automation.killswitch") === "1";
}

export function setKillSwitch(on: boolean) {
  kvSet("automation.killswitch", on ? "1" : "0");
}
