"use client";

import { useCallback, useEffect, useState } from "react";
import { useWallet } from "@/lib/wallet-context";
import {
  AlertEventInfo,
  AlertKind,
  AlertRuleInfo,
  AlertRulesResponse,
  AlertsResponse,
} from "@/lib/types";
import { I, shortKey } from "./ui";

const KIND_LABELS: Record<AlertKind, string> = {
  price_cross: "Price crosses",
  out_of_range: "Out of range",
  fees_above: "Fees above",
  value_drop: "Value drops",
};

function ruleSummary(r: AlertRuleInfo): string {
  const p = r.params as Record<string, string | number>;
  switch (r.kind) {
    case "price_cross":
      return `price ${p.direction} ${p.price}`;
    case "out_of_range":
      return Number(p.minutes) > 0 ? `out of range ≥ ${p.minutes}m` : "out of range";
    case "fees_above":
      return `unclaimed fees ≥ $${p.usd}`;
    case "value_drop":
      return `value drops ≥ ${p.pct}%`;
  }
}

function fmtTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function AlertsModal({
  pools,
  onClose,
}: {
  pools: { address: string; label: string }[];
  onClose: () => void;
}) {
  const { selected } = useWallet();
  const [rules, setRules] = useState<AlertRuleInfo[]>([]);
  const [alerts, setAlerts] = useState<AlertEventInfo[]>([]);
  const [telegramOk, setTelegramOk] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // new-rule form
  const [kind, setKind] = useState<AlertKind>("out_of_range");
  const [pool, setPool] = useState(pools[0]?.address ?? "");
  const [num, setNum] = useState("");
  const [direction, setDirection] = useState<"above" | "below">("above");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const load = useCallback(async () => {
    try {
      const q = selected ? `?wallet=${selected}` : "";
      const [rulesRes, alertsRes] = await Promise.all([
        fetch(`/api/alerts/rules${q}`, { cache: "no-store" }),
        fetch(`/api/alerts${q}`, { cache: "no-store" }),
      ]);
      const rulesJson = (await rulesRes.json()) as AlertRulesResponse & { error?: string };
      const alertsJson = (await alertsRes.json()) as AlertsResponse & { error?: string };
      if (!rulesRes.ok) throw new Error(rulesJson.error || rulesRes.statusText);
      if (!alertsRes.ok) throw new Error(alertsJson.error || alertsRes.statusText);
      setRules(rulesJson.rules);
      setTelegramOk(rulesJson.telegramConfigured);
      setAlerts(alertsJson.alerts);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [selected]);

  useEffect(() => {
    load();
  }, [load]);

  async function addRule() {
    const n = Number(num);
    if (kind !== "out_of_range" && (!Number.isFinite(n) || n <= 0)) {
      setError("Enter a positive number for the threshold.");
      return;
    }
    const params =
      kind === "price_cross"
        ? { price: n, direction }
        : kind === "out_of_range"
          ? { minutes: Number.isFinite(n) && n > 0 ? n : 0 }
          : kind === "fees_above"
            ? { usd: n }
            : { pct: n };
    setBusy(true);
    try {
      const res = await fetch("/api/alerts/rules", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, pool, params, wallet: selected ?? undefined }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || res.statusText);
      setNum("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggleRule(r: AlertRuleInfo) {
    await fetch(`/api/alerts/rules/${r.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: !r.enabled }),
    });
    await load();
  }

  async function removeRule(r: AlertRuleInfo) {
    await fetch(`/api/alerts/rules/${r.id}`, { method: "DELETE" });
    await load();
  }

  return (
    <div className="strata-scrim" onClick={onClose}>
      <div
        className="card"
        style={{
          width: 680,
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
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ fontWeight: 600, fontSize: 15 }}>Alerts</div>
            {telegramOk !== null && (
              <span className="mono" style={{ fontSize: 11, color: telegramOk ? "var(--success)" : "var(--text-3)" }}>
                {telegramOk ? "telegram connected" : "telegram not configured"}
              </span>
            )}
          </div>
          <button className="btn btn-icon btn-ghost btn-sm" aria-label="Close" onClick={onClose}>
            {I.close}
          </button>
        </div>

        {error && (
          <div className="mono" style={{ color: "var(--danger)", fontSize: "var(--text-xs)" }}>{error}</div>
        )}

        {/* new rule */}
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <select className="input" style={{ width: "auto" }} value={kind} onChange={(e) => setKind(e.target.value as AlertKind)}>
            {(Object.keys(KIND_LABELS) as AlertKind[]).map((k) => (
              <option key={k} value={k}>{KIND_LABELS[k]}</option>
            ))}
          </select>
          {pools.length > 1 && (
            <select className="input" style={{ width: "auto" }} value={pool} onChange={(e) => setPool(e.target.value)}>
              {pools.map((p) => (
                <option key={p.address} value={p.address}>{p.label}</option>
              ))}
            </select>
          )}
          {kind === "price_cross" && (
            <select className="input" style={{ width: "auto" }} value={direction} onChange={(e) => setDirection(e.target.value as "above" | "below")}>
              <option value="above">above</option>
              <option value="below">below</option>
            </select>
          )}
          <input
            className="input"
            style={{ width: 120 }}
            placeholder={
              kind === "price_cross" ? "price" : kind === "out_of_range" ? "minutes (0=now)" : kind === "fees_above" ? "USD" : "%"
            }
            value={num}
            onChange={(e) => setNum(e.target.value)}
          />
          <button className="btn btn-sm btn-primary" disabled={busy || !pool} onClick={addRule}>
            {I.plus} Add rule
          </button>
        </div>

        {/* rules list */}
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div className="label" style={{ marginBottom: 6 }}>Rules</div>
          {rules.length === 0 && (
            <div style={{ color: "var(--text-3)", fontSize: "var(--text-sm)" }}>No rules yet.</div>
          )}
          {rules.map((r) => (
            <div
              key={r.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "8px 4px",
                borderBottom: "1px solid var(--border-1)",
                fontSize: "var(--text-sm)",
                opacity: r.enabled ? 1 : 0.55,
              }}
            >
              <span style={{ flex: 1 }}>
                {ruleSummary(r)}
                <span className="mono" style={{ color: "var(--text-3)", fontSize: 11 }}>
                  {" "}· {shortKey(r.pool)}{r.position ? ` · pos ${shortKey(r.position)}` : ""}
                </span>
              </span>
              {r.lastFiredAt && (
                <span className="mono" style={{ color: "var(--text-3)", fontSize: 11 }}>
                  fired {fmtTime(r.lastFiredAt)}
                </span>
              )}
              <button className="btn btn-sm btn-ghost" onClick={() => toggleRule(r)}>
                {r.enabled ? "Disable" : "Enable"}
              </button>
              <button className="btn btn-sm btn-ghost btn-danger" onClick={() => removeRule(r)}>
                Delete
              </button>
            </div>
          ))}
        </div>

        {/* alert history */}
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div className="label" style={{ marginBottom: 6 }}>Recent alerts</div>
          {alerts.length === 0 && (
            <div style={{ color: "var(--text-3)", fontSize: "var(--text-sm)" }}>Nothing fired yet.</div>
          )}
          {alerts.map((a) => (
            <div
              key={a.id}
              style={{
                display: "flex",
                gap: 10,
                alignItems: "baseline",
                padding: "7px 4px",
                borderBottom: "1px solid var(--border-1)",
                fontSize: "var(--text-sm)",
              }}
            >
              <span className="mono" style={{ whiteSpace: "nowrap", fontSize: 12, color: "var(--text-3)" }}>
                {fmtTime(a.createdAt)}
              </span>
              <span style={{ flex: 1 }}>{a.message}</span>
              {!a.delivered && (
                <span className="mono" style={{ fontSize: 11, color: "var(--text-3)" }} title="Not delivered to Telegram">
                  local
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
