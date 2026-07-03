"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AutomationActionInfo,
  AutomationResponse,
  PolicyInfo,
} from "@/lib/types";
import { fmtTime, policySummary } from "@/components/AutomationPanel";
import { I, shortKey } from "./ui";

// Global automation dashboard: kill switch, worker liveness, every policy
// across positions, full action feed. Per-position management lives in the
// rail's Auto tab.
export function AutomationModal({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<AutomationResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/automation", { cache: "no-store" });
      const json = (await res.json()) as AutomationResponse & { error?: string };
      if (!res.ok) throw new Error(json.error || res.statusText);
      setData(json);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, 15_000);
    return () => clearInterval(id);
  }, [load]);

  async function toggleKillSwitch() {
    if (!data) return;
    const next = !data.killSwitch;
    if (
      !next &&
      !confirm("Disable the kill switch? Live policies will execute again on the next worker tick.")
    ) {
      return;
    }
    await fetch("/api/automation/killswitch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ on: next }),
    });
    await load();
  }

  const workerAlive =
    data?.heartbeat && Date.now() - data.heartbeat.ts <= data.heartbeat.intervalMs * 2;

  const policyById = new Map<number, PolicyInfo>(
    (data?.policies ?? []).map((p) => [p.id, p]),
  );

  return (
    <div className="strata-scrim" onClick={onClose}>
      <div
        className="card"
        style={{
          width: 760,
          maxWidth: "94vw",
          maxHeight: "84vh",
          boxShadow: "var(--shadow-elev)",
          display: "flex",
          flexDirection: "column",
          gap: 14,
          overflowY: "auto",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div style={{ fontWeight: 600, fontSize: 15 }}>Automation</div>
            <span
              className="mono"
              style={{ fontSize: 11, color: workerAlive ? "var(--success)" : "var(--danger)" }}
            >
              worker {workerAlive ? "running" : "not running"}
            </span>
          </div>
          <button className="btn btn-icon btn-ghost btn-sm" aria-label="Close" onClick={onClose}>
            {I.close}
          </button>
        </div>

        {error && (
          <div className="mono" style={{ color: "var(--danger)", fontSize: "var(--text-xs)" }}>{error}</div>
        )}

        {/* kill switch */}
        {data && (
          <div
            className="card"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 14,
              borderColor: data.killSwitch
                ? "color-mix(in oklab, var(--danger) 40%, transparent)"
                : undefined,
            }}
          >
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 600 }}>
                Kill switch {data.killSwitch ? "ON" : "off"}
              </div>
              <div style={{ fontSize: "var(--text-xs)", color: "var(--text-3)" }}>
                When on, the worker refuses every live execution. Paper simulations keep running.
              </div>
            </div>
            <button
              className={`btn btn-sm ${data.killSwitch ? "btn-primary" : "btn-danger"}`}
              onClick={toggleKillSwitch}
            >
              {data.killSwitch ? "Re-enable live actions" : "Stop all live actions"}
            </button>
          </div>
        )}

        {/* policies overview */}
        <div>
          <div className="label" style={{ marginBottom: 6 }}>Policies</div>
          {data && data.policies.length === 0 && (
            <div style={{ color: "var(--text-3)", fontSize: "var(--text-sm)" }}>
              None yet. Open a position and use its <b>Auto</b> tab to add one.
            </div>
          )}
          {(data?.policies ?? []).map((p) => (
            <div
              key={p.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "7px 2px",
                borderBottom: "1px solid var(--border-1)",
                fontSize: "var(--text-sm)",
                opacity: p.mode === "disabled" ? 0.5 : 1,
              }}
            >
              <span
                className="mono"
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  width: 56,
                  textTransform: "uppercase",
                  color:
                    p.mode === "live"
                      ? "var(--success)"
                      : p.mode === "paper"
                        ? "var(--accent-1)"
                        : "var(--text-3)",
                }}
              >
                {p.mode}
              </span>
              <span style={{ flex: 1 }}>{policySummary(p)}</span>
              <span className="mono" style={{ fontSize: 11, color: "var(--text-3)" }}>
                pos {shortKey(p.position)} · pool {shortKey(p.pool)}
              </span>
            </div>
          ))}
        </div>

        {/* action feed */}
        <div>
          <div className="label" style={{ marginBottom: 6 }}>Action feed</div>
          {data && data.actions.length === 0 && (
            <div style={{ color: "var(--text-3)", fontSize: "var(--text-sm)" }}>No actions yet.</div>
          )}
          {(data?.actions ?? []).map((a) => {
            const p = policyById.get(a.policyId);
            return (
              <details
                key={a.id}
                style={{ borderBottom: "1px solid var(--border-1)", padding: "6px 2px", fontSize: "var(--text-xs)" }}
              >
                <summary style={{ display: "flex", gap: 8, alignItems: "baseline", cursor: "pointer", listStyle: "none" }}>
                  <span className="mono" style={{ color: "var(--text-3)", whiteSpace: "nowrap" }}>
                    {fmtTime(a.createdAt)}
                  </span>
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
                    {a.status === "needs_review" ? " · needs review" : ""}
                  </span>
                  <span style={{ flex: 1, color: "var(--text-2)" }}>
                    {p ? policySummary(p) : `policy #${a.policyId}`}
                    {a.reason ? ` — ${a.reason}` : ""}
                  </span>
                  {a.result?.steps?.filter((s) => s.signature).map((s) => (
                    <a
                      key={s.signature}
                      href={`https://solscan.io/tx/${s.signature}`}
                      target="_blank"
                      rel="noreferrer"
                      className="mono"
                      style={{ color: "var(--accent-1)" }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      tx↗
                    </a>
                  ))}
                </summary>
                <pre
                  className="mono"
                  style={{
                    margin: "6px 0 2px",
                    padding: 8,
                    background: "var(--bg-2)",
                    borderRadius: "var(--r-md)",
                    overflowX: "auto",
                    fontSize: 10.5,
                    color: a.error ? "var(--danger)" : "var(--text-2)",
                  }}
                >
                  {JSON.stringify({ trigger: a.trigger, result: a.result, error: a.error }, null, 2)}
                </pre>
              </details>
            );
          })}
        </div>
      </div>
    </div>
  );
}
