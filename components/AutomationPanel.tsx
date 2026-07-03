"use client";

import { useCallback, useEffect, useState } from "react";
import { useWallet } from "@/lib/wallet-context";
import {
  AutomationActionInfo,
  AutomationResponse,
  PolicyInfo,
  PolicyKind,
  PoolResponse,
  PositionInfo,
} from "@/lib/types";
import { I } from "@/components/strata/ui";

const KIND_LABELS: Record<PolicyKind, string> = {
  auto_recenter: "Auto-recenter",
  trailing_recenter: "Trailing recenter",
  auto_compound: "Auto-compound",
  stop_loss: "Stop-loss",
};

export function policySummary(p: PolicyInfo): string {
  const prm = p.params as Record<string, string | number>;
  switch (p.kind) {
    case "auto_recenter":
      return `recenter after out-of-range ${prm.minutes ?? 0}m`;
    case "trailing_recenter":
      return `recenter when drift > ${prm.driftBins} bins`;
    case "auto_compound":
      return `compound fees ≥ $${prm.usd}`;
    case "stop_loss":
      return `exit if price ${prm.direction} ${prm.price}`;
  }
}

const MODE_COLORS: Record<string, string> = {
  paper: "var(--accent-1)",
  live: "var(--success)",
  paused: "var(--text-3)",
  disabled: "var(--text-3)",
};

export function fmtTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Per-position automation policies: list, create, mode toggle. `lockedPosition`
// scopes everything to one position (rail / Layout A usage).
export function AutomationPanel({
  pool,
  lockedPosition,
  onDone,
}: {
  pool: PoolResponse;
  lockedPosition?: PositionInfo;
  onDone?: () => void;
}) {
  const { selected } = useWallet();
  const [policies, setPolicies] = useState<PolicyInfo[]>([]);
  const [actions, setActions] = useState<AutomationActionInfo[]>([]);
  const [killSwitch, setKillSwitchState] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // create form
  const [kind, setKind] = useState<PolicyKind>("auto_recenter");
  const [num, setNum] = useState("");
  const [direction, setDirection] = useState<"above" | "below">("below");
  const [strategy, setStrategy] = useState<"Spot" | "Curve" | "BidAsk">("Spot");

  const position = lockedPosition?.publicKey;

  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams();
      if (selected) q.set("wallet", selected);
      if (position) q.set("position", position);
      const res = await fetch(`/api/automation?${q}`, { cache: "no-store" });
      const json = (await res.json()) as AutomationResponse & { error?: string };
      if (!res.ok) throw new Error(json.error || res.statusText);
      setPolicies(json.policies);
      setKillSwitchState(json.killSwitch);
      const ids = new Set(json.policies.map((p) => p.id));
      setActions(json.actions.filter((a) => ids.has(a.policyId)).slice(0, 12));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [selected, position]);

  useEffect(() => {
    load();
  }, [load]);

  async function createPolicy() {
    if (!position) return;
    const n = Number(num);
    if (kind !== "auto_recenter" && (!Number.isFinite(n) || n <= 0)) {
      setError("Enter a positive number.");
      return;
    }
    const params =
      kind === "auto_recenter"
        ? { minutes: Number.isFinite(n) && n >= 0 ? n : 0, strategy }
        : kind === "trailing_recenter"
          ? { driftBins: Math.round(n), strategy }
          : kind === "auto_compound"
            ? { usd: n, strategy }
            : { price: n, direction };
    setBusy(true);
    try {
      const res = await fetch("/api/automation/policies", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind,
          params,
          pool: pool.pool.address,
          position,
          wallet: selected ?? undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || res.statusText);
      setNum("");
      await load();
      onDone?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function setMode(p: PolicyInfo, mode: string) {
    if (
      mode === "live" &&
      !confirm(
        `Go LIVE on "${policySummary(p)}"?\n\nThe worker will sign and send real transactions without asking. Paper it first if you haven't.`,
      )
    ) {
      return;
    }
    await fetch(`/api/automation/policies/${p.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode }),
    });
    await load();
  }

  async function remove(p: PolicyInfo) {
    await fetch(`/api/automation/policies/${p.id}`, { method: "DELETE" });
    await load();
  }

  if (!position) {
    return (
      <div style={{ color: "var(--text-3)", fontSize: "var(--text-sm)" }}>
        Open a position to manage its automation.
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {killSwitch && (
        <div
          className="mono"
          style={{ color: "var(--danger)", fontSize: "var(--text-xs)", fontWeight: 600 }}
        >
          ⛔ Global kill switch is ON — live actions are blocked.
        </div>
      )}
      {error && (
        <div className="mono" style={{ color: "var(--danger)", fontSize: "var(--text-xs)" }}>{error}</div>
      )}

      {/* create */}
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <select className="input" style={{ width: "auto" }} value={kind} onChange={(e) => setKind(e.target.value as PolicyKind)}>
          {(Object.keys(KIND_LABELS) as PolicyKind[]).map((k) => (
            <option key={k} value={k}>{KIND_LABELS[k]}</option>
          ))}
        </select>
        {kind === "stop_loss" && (
          <select className="input" style={{ width: "auto" }} value={direction} onChange={(e) => setDirection(e.target.value as "above" | "below")}>
            <option value="below">below</option>
            <option value="above">above</option>
          </select>
        )}
        {(kind === "auto_recenter" || kind === "trailing_recenter" || kind === "auto_compound") && (
          <select className="input" style={{ width: "auto" }} value={strategy} onChange={(e) => setStrategy(e.target.value as "Spot" | "Curve" | "BidAsk")}>
            <option value="Spot">Spot</option>
            <option value="Curve">Curve</option>
            <option value="BidAsk">BidAsk</option>
          </select>
        )}
        <input
          className="input"
          style={{ width: 130 }}
          placeholder={
            kind === "auto_recenter"
              ? "minutes (0=now)"
              : kind === "trailing_recenter"
                ? "drift (bins)"
                : kind === "auto_compound"
                  ? "fees USD"
                  : "price"
          }
          value={num}
          onChange={(e) => setNum(e.target.value)}
        />
        <button className="btn btn-sm btn-primary" disabled={busy} onClick={createPolicy}>
          {I.plus} Add policy
        </button>
      </div>
      <div style={{ fontSize: "var(--text-xs)", color: "var(--text-3)" }}>
        New policies start in <b>paper</b> mode: the worker simulates the action and logs it,
        but signs nothing until you flip the policy to live.
      </div>

      {/* policies */}
      <div>
        {policies.length === 0 && (
          <div style={{ color: "var(--text-3)", fontSize: "var(--text-sm)" }}>No policies on this position.</div>
        )}
        {policies.map((p) => (
          <div
            key={p.id}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "8px 2px",
              borderBottom: "1px solid var(--border-1)",
              fontSize: "var(--text-sm)",
              opacity: p.mode === "disabled" ? 0.55 : 1,
            }}
          >
            <span className="mono" style={{ fontSize: 11, fontWeight: 700, color: MODE_COLORS[p.mode], textTransform: "uppercase", width: 52 }}>
              {p.mode}
            </span>
            <span style={{ flex: 1 }}>{policySummary(p)}</span>
            {p.mode === "paper" && (
              <button className="btn btn-sm btn-ghost" onClick={() => setMode(p, "live")}>Go live</button>
            )}
            {p.mode === "live" && (
              <button className="btn btn-sm btn-ghost" onClick={() => setMode(p, "paper")}>To paper</button>
            )}
            {(p.mode === "paper" || p.mode === "live") && (
              <button className="btn btn-sm btn-ghost" onClick={() => setMode(p, "paused")}>Pause</button>
            )}
            {p.mode === "paused" && (
              <button className="btn btn-sm btn-ghost" onClick={() => setMode(p, "paper")}>Resume</button>
            )}
            <button className="btn btn-sm btn-ghost btn-danger" onClick={() => remove(p)}>Delete</button>
          </div>
        ))}
      </div>

      {/* recent actions for this position's policies */}
      {actions.length > 0 && (
        <div>
          <div className="label" style={{ marginBottom: 4 }}>Recent actions</div>
          {actions.map((a) => (
            <div
              key={a.id}
              style={{ display: "flex", gap: 8, alignItems: "baseline", padding: "6px 2px", borderBottom: "1px solid var(--border-1)", fontSize: "var(--text-xs)" }}
            >
              <span className="mono" style={{ color: "var(--text-3)", whiteSpace: "nowrap" }}>{fmtTime(a.createdAt)}</span>
              <span
                className="mono"
                style={{
                  fontWeight: 700,
                  color:
                    a.status === "failed" || a.status === "needs_review"
                      ? "var(--danger)"
                      : a.decision === "simulated"
                        ? "var(--accent-1)"
                        : a.decision === "skipped"
                          ? "var(--text-3)"
                          : "var(--success)",
                }}
              >
                {a.decision === "simulated" ? "paper" : a.decision}
              </span>
              <span style={{ flex: 1, color: "var(--text-2)" }} title={a.error ?? undefined}>
                {a.reason ?? (a.error ? a.error.slice(0, 120) : a.status)}
                {a.result?.steps?.filter((s) => s.signature).map((s) => (
                  <a
                    key={s.signature}
                    href={`https://solscan.io/tx/${s.signature}`}
                    target="_blank"
                    rel="noreferrer"
                    className="mono"
                    style={{ color: "var(--accent-1)", marginLeft: 6 }}
                  >
                    tx↗
                  </a>
                ))}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
