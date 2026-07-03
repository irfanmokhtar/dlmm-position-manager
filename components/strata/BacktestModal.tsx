"use client";

import { useEffect, useState } from "react";
import { fmtUsd, I } from "./ui";

interface BacktestRow {
  config: {
    pool: string;
    days: number;
    widthBins: number;
    strategy: string;
    rebalance: string;
    capitalQuote: number;
  };
  candles: number;
  endValueQuote: number;
  hodlValueQuote: number;
  vsHodlPct: number;
  feesQuote: number;
  feeAprPct: number;
  ilQuote: number;
  timeInRangePct: number;
  rebalances: number;
  disclaimer: string;
}

const COLS = "1.6fr 0.9fr 0.9fr 0.9fr 0.9fr 0.8fr 0.7fr";

export function BacktestModal({
  pools,
  onClose,
}: {
  pools: { address: string; label: string }[];
  onClose: () => void;
}) {
  const [pool, setPool] = useState(pools[0]?.address ?? "");
  const [days, setDays] = useState("30");
  const [width, setWidth] = useState("69");
  const [strategy, setStrategy] = useState<"Spot" | "Curve" | "BidAsk">("Spot");
  const [rebalance, setRebalance] = useState<"none" | "recenter">("none");
  const [capital, setCapital] = useState("1000");
  const [rows, setRows] = useState<BacktestRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/backtest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pool,
          days: Number(days),
          widthBins: Number(width),
          strategy,
          rebalance,
          capitalQuote: Number(capital),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || res.statusText);
      setRows((prev) => [json.result as BacktestRow, ...prev].slice(0, 8));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="strata-scrim" onClick={onClose}>
      <div
        className="card"
        style={{
          width: 860,
          maxWidth: "96vw",
          maxHeight: "86vh",
          boxShadow: "var(--shadow-elev)",
          display: "flex",
          flexDirection: "column",
          gap: 12,
          overflowY: "auto",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ fontWeight: 600, fontSize: 15 }}>Strategy backtest</div>
          <button className="btn btn-icon btn-ghost btn-sm" aria-label="Close" onClick={onClose}>
            {I.close}
          </button>
        </div>

        {/* config row */}
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {pools.length > 1 && (
            <select className="input" style={{ width: "auto" }} value={pool} onChange={(e) => setPool(e.target.value)}>
              {pools.map((p) => (
                <option key={p.address} value={p.address}>{p.label}</option>
              ))}
            </select>
          )}
          <select className="input" style={{ width: "auto" }} value={strategy} onChange={(e) => setStrategy(e.target.value as typeof strategy)}>
            <option value="Spot">Spot</option>
            <option value="Curve">Curve</option>
            <option value="BidAsk">BidAsk</option>
          </select>
          <select className="input" style={{ width: "auto" }} value={rebalance} onChange={(e) => setRebalance(e.target.value as typeof rebalance)}>
            <option value="none">no rebalance</option>
            <option value="recenter">recenter when out</option>
          </select>
          <input className="input" style={{ width: 84 }} value={width} onChange={(e) => setWidth(e.target.value)} placeholder="width (bins)" title="Width in bins" />
          <input className="input" style={{ width: 70 }} value={days} onChange={(e) => setDays(e.target.value)} placeholder="days" title="Lookback days (max 90)" />
          <input className="input" style={{ width: 90 }} value={capital} onChange={(e) => setCapital(e.target.value)} placeholder="capital $" title="Starting capital (quote)" />
          <button className="btn btn-sm btn-primary" disabled={busy || !pool} onClick={run}>
            {busy ? "Running…" : "Run"}
          </button>
        </div>

        {error && (
          <div className="mono" style={{ color: "var(--danger)", fontSize: "var(--text-xs)" }}>{error}</div>
        )}

        {/* comparison table */}
        {rows.length > 0 && (
          <div style={{ overflowX: "auto" }}>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: COLS,
                padding: "6px 4px",
                color: "var(--text-3)",
                fontSize: "var(--text-xs)",
                textTransform: "uppercase",
                letterSpacing: "0.08em",
                borderBottom: "1px solid var(--border-1)",
                minWidth: 720,
              }}
            >
              <div>Config</div>
              <div>Fees (est)</div>
              <div>Fee APR</div>
              <div>vs HODL</div>
              <div>IL</div>
              <div>In range</div>
              <div>Rebal.</div>
            </div>
            {rows.map((row, i) => (
              <div
                key={i}
                style={{
                  display: "grid",
                  gridTemplateColumns: COLS,
                  alignItems: "center",
                  padding: "8px 4px",
                  borderBottom: "1px solid var(--border-1)",
                  fontSize: "var(--text-sm)",
                  minWidth: 720,
                }}
              >
                <div>
                  {row.config.strategy} · {row.config.widthBins} bins · {row.config.rebalance === "recenter" ? "auto-recenter" : "static"}
                  <span className="mono" style={{ color: "var(--text-3)", fontSize: 11 }}>
                    {" "}· {row.config.days}d · {fmtUsd(row.config.capitalQuote, { dec: 0 })}
                  </span>
                </div>
                <div className="mono num" style={{ color: "var(--success)" }}>{fmtUsd(row.feesQuote, { dec: 2 })}</div>
                <div className="mono num">{row.feeAprPct.toFixed(1)}%</div>
                <div className="mono num" style={{ color: row.vsHodlPct >= 0 ? "var(--success)" : "var(--danger)" }}>
                  {row.vsHodlPct >= 0 ? "+" : ""}{row.vsHodlPct.toFixed(2)}%
                </div>
                <div className="mono num" style={{ color: row.ilQuote < 0 ? "var(--danger)" : "var(--text-2)" }}>
                  {fmtUsd(row.ilQuote, { dec: 2 })}
                </div>
                <div className="mono num">{row.timeInRangePct.toFixed(0)}%</div>
                <div className="mono num">{row.rebalances}</div>
              </div>
            ))}
          </div>
        )}

        {rows.length > 0 && (
          <div style={{ fontSize: "var(--text-xs)", color: "var(--text-3)" }}>{rows[0].disclaimer}</div>
        )}
      </div>
    </div>
  );
}
