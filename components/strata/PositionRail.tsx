"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PoolResponse, PositionInfo, PositionsResponse, ProjectedBin, toUi } from "@/lib/types";
import { AddLiquidityPanel } from "@/components/AddLiquidityPanel";
import { RemovePanel } from "@/components/RemovePanel";
import { ResizePanel } from "@/components/ResizePanel";
import { RecenterPanel } from "@/components/RecenterPanel";
import { RebalancePanel } from "@/components/RebalancePanel";
import { LimitOrderPanel } from "@/components/LimitOrderPanel";
import { AutomationPanel } from "@/components/AutomationPanel";
import { PositionLiqChart } from "./PositionLiqChart";
import { I, Pill, Stat, TokenPair, shortKey, fmtUsd, sx } from "./ui";

const RAIL_W = 480;

const HINTS: { c: string; s: string; t: string }[] = [
  { c: "var(--accent-1)", s: "↔", t: "Drag edges to resize" },
  { c: "var(--accent-1)", s: "⇔", t: "Drag grip to recenter" },
  { c: "var(--danger)", s: "−", t: "Drag pip to withdraw band" },
  { c: "var(--accent-1)", s: "+", t: "Drop slot to add band" },
];

type Tab = "add" | "remove" | "resize" | "recenter" | "rebalance" | "limit" | "auto";

export function PositionRail({
  pool,
  positions,
  selected,
  createMode,
  createPools,
  onCreatePoolChange,
  onClose,
  onDone,
}: {
  pool: PoolResponse;
  positions: PositionsResponse;
  selected: PositionInfo | null;
  createMode: boolean;
  // when creating a new position: the pools the wallet can target + a setter
  createPools?: { address: string; pool: PoolResponse }[];
  onCreatePoolChange?: (address: string) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const [tab, setTab] = useState<Tab>("add");
  // Previewed projection for the active tab's panel (cleared on tab switch).
  const [projected, setProjected] = useState<ProjectedBin[] | null>(null);
  const pickTab = (t: Tab) => {
    setTab(t);
    setProjected(null);
  };
  const router = useRouter();
  const dx = pool.pool.tokenX.decimals;
  const dy = pool.pool.tokenY.decimals;
  const symX = pool.pool.tokenX.symbol;
  const symY = pool.pool.tokenY.symbol;
  const price = Number(pool.activeBin.pricePerToken);

  const railShell: React.CSSProperties = {
    width: RAIL_W,
    flex: "none",
    background: "var(--bg-1)",
    boxShadow: "-24px 0 60px -20px rgba(0,0,0,0.55)",
    display: "flex",
    flexDirection: "column",
    borderLeft: "1px solid var(--border-1)",
    position: "sticky",
    top: 0,
    alignSelf: "flex-start",
    height: "100vh",
    overflow: "hidden",
  };

  // ── Create-new-position mode ──
  if (createMode || !selected) {
    return (
      <aside className="strata" style={railShell}>
        <div style={headerStyle}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <button className="btn btn-icon btn-ghost btn-sm" aria-label="Close" onClick={onClose}>{I.arrowL}</button>
            <span style={{ fontWeight: 600 }}>New position</span>
          </div>
          <button className="btn btn-sm btn-ghost btn-icon" aria-label="Close" onClick={onClose}>{I.close}</button>
        </div>
        <div style={bodyStyle}>
          {createPools && createPools.length > 1 && (
            <div>
              <div className="label" style={{ marginBottom: 6 }}>Pool</div>
              <select
                className={sx.inputText}
                value={pool.pool.address}
                onChange={(e) => onCreatePoolChange?.(e.target.value)}
                style={{ width: "100%" }}
              >
                {createPools.map((cp) => (
                  <option key={cp.address} value={cp.address}>
                    {cp.pool.pool.tokenX.symbol} / {cp.pool.pool.tokenY.symbol} · {shortKey(cp.address, 4)}
                  </option>
                ))}
              </select>
            </div>
          )}
          <AddLiquidityPanel pool={pool} positions={positions.positions} onDone={onDone} />
        </div>
      </aside>
    );
  }

  const inRange = positions.activeBinId >= selected.lowerBinId && positions.activeBinId <= selected.upperBinId;
  const sol = toUi(selected.totalXAmount, dx);
  const usdc = toUi(selected.totalYAmount, dy);
  const value = sol * price + usdc;
  const feeUsd = toUi(selected.feeX, dx) * price + toUi(selected.feeY, dy);
  const width = selected.upperBinId - selected.lowerBinId + 1;

  const panelProps = { positions: [selected], lockedPosition: selected, onDone, onProjected: setProjected };

  return (
    <aside className="strata" style={railShell}>
      {/* rail header */}
      <div style={headerStyle}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
          <button className="btn btn-icon btn-ghost btn-sm" aria-label="Close" onClick={onClose}>{I.arrowL}</button>
          <TokenPair x={symX} y={symY} />
          <span className="mono" style={{ fontSize: 11, color: "var(--text-3)" }}>{shortKey(selected.publicKey, 5)}</span>
          {inRange ? <Pill kind="in" dot="pulse">in range</Pill> : <Pill kind="out">out</Pill>}
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button
            className="btn btn-sm btn-ghost btn-icon"
            aria-label="Open full page"
            title="Open full position page"
            onClick={() => router.push(`/positions/${selected.publicKey}`)}
          >
            {I.expand}
          </button>
          <a className="btn btn-sm btn-ghost btn-icon" href={`https://solscan.io/account/${selected.publicKey}`} target="_blank" rel="noreferrer" aria-label="Solscan">
            {I.ext}
          </a>
          <button className="btn btn-sm btn-ghost btn-icon" aria-label="Close" onClick={onClose}>{I.close}</button>
        </div>
      </div>

      {/* rail body */}
      <div style={bodyStyle}>
        {/* compact stats */}
        <div className="card" style={{ padding: "14px 16px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr 1fr", gap: 14 }}>
            <Stat label="Value" value={fmtUsd(value, { dec: 0 })} sub={`${sol.toFixed(2)} ${symX} + ${usdc.toFixed(0)} ${symY}`} size="lg" />
            <Stat label="Range" value={`${width} bins`} sub={`${selected.lowerBinId}–${selected.upperBinId}`} />
            <Stat label="Unclaimed" value={`$${feeUsd.toFixed(2)}`} accent="var(--success)" />
          </div>
        </div>

        {/* interactive chart (planned) */}
        <div className="card">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
            <div>
              <div style={{ fontWeight: 600, fontSize: 13 }}>Position liquidity</div>
              <div style={{ fontSize: 11, color: "var(--text-3)", marginTop: 2 }}>Drag handles to resize · grip to recenter</div>
            </div>
            <Pill kind="accent" dot>PLANNED</Pill>
          </div>
          <PositionLiqChart
            pool={pool}
            position={selected}
            activeBinId={positions.activeBinId}
            width={RAIL_W - 64}
            height={260}
            showPriceScale={false}
            mode={tab === "limit" || tab === "auto" ? null : tab}
            projectedBinData={projected ?? undefined}
          />
        </div>

        {/* action tabs */}
        <div className="tabs">
          <button aria-current={tab === "add"} onClick={() => pickTab("add")}>Add</button>
          <button aria-current={tab === "remove"} onClick={() => pickTab("remove")}>Remove</button>
          <button aria-current={tab === "resize"} onClick={() => pickTab("resize")}>Resize</button>
          <button aria-current={tab === "recenter"} onClick={() => pickTab("recenter")}>Recenter</button>
          <button aria-current={tab === "rebalance"} onClick={() => pickTab("rebalance")}>Rebalance</button>
          {pool.pool.supportsLimitOrder && (
            <button aria-current={tab === "limit"} onClick={() => pickTab("limit")}>Limit</button>
          )}
          <button aria-current={tab === "auto"} onClick={() => pickTab("auto")}>Auto</button>
        </div>
        {tab === "add" && <AddLiquidityPanel pool={pool} {...panelProps} />}
        {tab === "remove" && <RemovePanel pool={pool} {...panelProps} />}
        {tab === "resize" && <ResizePanel pool={pool} {...panelProps} />}
        {tab === "recenter" && <RecenterPanel pool={pool} {...panelProps} />}
        {tab === "rebalance" && <RebalancePanel pool={pool} {...panelProps} />}
        {tab === "limit" && <LimitOrderPanel pool={pool} onDone={onDone} />}
        {tab === "auto" && <AutomationPanel pool={pool} lockedPosition={selected} onDone={onDone} />}

        {/* gesture hints (planned) */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          {HINTS.map((g) => (
            <div
              key={g.s}
              style={{ display: "flex", alignItems: "center", gap: 8, padding: 8, border: "1px solid var(--border-1)", borderRadius: 8, background: "var(--bg-2)" }}
            >
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 5,
                  color: g.c,
                  background: `color-mix(in oklab, ${g.c} 14%, transparent)`,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontWeight: 700,
                  fontSize: 12,
                }}
              >
                {g.s}
              </span>
              <span style={{ fontSize: 11.5, color: "var(--text-2)" }}>{g.t}</span>
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}

const headerStyle: React.CSSProperties = {
  padding: "14px 20px",
  borderBottom: "1px solid var(--border-1)",
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  background: "var(--bg-0)",
  flex: "none",
};

const bodyStyle: React.CSSProperties = {
  padding: 16,
  display: "flex",
  flexDirection: "column",
  gap: 14,
  overflow: "auto",
};
