"use client";

import { useEffect, useRef, useState } from "react";
import { PoolResponse, PositionInfo, ProjectedBin } from "@/lib/types";
import { ActionResponse, postJson } from "@/lib/client";
import { useWallet, useTokenBalances } from "@/lib/wallet-context";
import { I, PanelCard, Seg, Field, PctButtons, BalLabel, sx } from "@/components/strata/ui";
import { TOKENS, SOL_RESERVE_LAMPORTS } from "@/lib/constants";
import { ActionResult } from "./ActionResult";

const grid2 = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 } as const;

// "Rebalance" = pick a bin range, reshape the liquidity sitting there into a new
// distribution. Preset shapes use the SDK's single-instruction rebalance; a custom
// blend falls back to remove + add-by-weight (≤70 bins). Distinct from Recenter,
// which always recenters on the active bin.
export function RebalancePanel({
  pool,
  positions,
  onDone,
  lockedPosition,
  draft,
  onProjected,
}: {
  pool: PoolResponse;
  positions: PositionInfo[];
  onDone: () => void;
  lockedPosition?: PositionInfo;
  // chart-driven pre-fill: a new `key` applies the reshape range
  draft?: { fromBinId: number; toBinId: number; key: number };
  // Lift the previewed projection to the chart (null clears the ghost overlay).
  onProjected?: (bins: ProjectedBin[] | null) => void;
}) {
  const { selected } = useWallet();
  const { balances, refresh: refreshBalances } = useTokenBalances(pool.pool.address);
  const tokX = pool.pool.tokenX;
  const tokY = pool.pool.tokenY;
  const xIsSol = tokX.mint === TOKENS.SOL.mint;
  const pos = lockedPosition ?? positions[0];
  const [target, setTarget] = useState(pos?.publicKey ?? "");
  const [fromBinId, setFromBinId] = useState(pos?.lowerBinId ?? 0);
  const [toBinId, setToBinId] = useState(pos?.upperBinId ?? 0);
  const [withdrawBps, setWithdrawBps] = useState(10000);
  const [mode, setMode] = useState<"preset" | "blend">("preset");
  const [kind, setKind] = useState<"Spot" | "Curve" | "BidAsk">("Spot");
  const [weights, setWeights] = useState({ spot: 50, curve: 0, bidask: 50 });
  const [topUpX, setTopUpX] = useState("0");
  const [topUpY, setTopUpY] = useState("0");
  const [slip, setSlip] = useState("5");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<ActionResponse | null>(null);
  const [previewOk, setPreviewOk] = useState(false);

  // Seed the range from the position only when the *target* changes — not on
  // every positions refetch (auto-refresh), which would clobber a chart drag or
  // a manual edit back to the position bounds.
  const seededTarget = useRef<string | null>(null);
  useEffect(() => {
    if (seededTarget.current === target) return;
    const p = positions.find((x) => x.publicKey === target);
    if (!p) return; // positions not loaded yet — seed once they arrive
    setFromBinId(p.lowerBinId);
    setToBinId(p.upperBinId);
    seededTarget.current = target;
  }, [target, positions]);

  const binCount = toBinId - fromBinId + 1;

  // >70 bins can't use a custom blend (the add-by-weight fallback is 70-bin capped).
  useEffect(() => {
    if (binCount > 70) setMode("preset");
  }, [binCount]);

  // apply a chart "reshape band" gesture (keyed so it never clobbers later edits)
  useEffect(() => {
    if (!draft) return;
    setFromBinId(draft.fromBinId);
    setToBinId(draft.toBinId);
    setPreviewOk(false);
    setRes(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.key]);

  useEffect(() => {
    setPreviewOk(false);
    setRes(null);
    onProjected?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, fromBinId, toBinId, withdrawBps, mode, kind, weights, topUpX, topUpY]);

  async function run(dryRun: boolean) {
    setBusy(true);
    setRes(null);
    try {
      const r = await postJson<ActionResponse>("/api/position/rebalance", {
        dryRun,
        pool: pool.pool.address,
        wallet: selected || undefined,
        positionPubKey: target,
        fromBinId,
        toBinId,
        withdrawBps,
        topUpX,
        topUpY,
        maxActiveBinSlippage: Number(slip) || 5,
        shape: mode === "preset" ? { type: "preset", kind } : { type: "blend", weights },
      });
      setRes(r);
      if (dryRun) {
        setPreviewOk(Boolean(r.preview?.ok));
        onProjected?.(r.preview?.ok ? r.projected ?? null : null);
      } else {
        setPreviewOk(false);
        onProjected?.(null);
        if (r.ok) {
          onDone();
          refreshBalances();
        }
      }
    } catch (e) {
      setRes({ dryRun, preview: { txCount: 0, ok: false, error: String(e) } });
      onProjected?.(null);
    } finally {
      setBusy(false);
    }
  }

  function execute() {
    if (confirm("Rebalance? This withdraws the selected range and redeposits it in the new shape.")) run(false);
  }

  if (positions.length === 0) {
    return (
      <PanelCard icon={I.target} title="Rebalance · reshape range" accent="var(--accent-1)">
        <div style={{ fontSize: "var(--text-sm)", color: "var(--text-3)" }}>No positions to rebalance.</div>
      </PanelCard>
    );
  }

  return (
    <PanelCard icon={I.target} title="Rebalance · reshape range" accent="var(--accent-1)">
      {!lockedPosition && (
        <div>
          <div className={sx.label} style={{ marginBottom: 6 }}>Position</div>
          <select className={sx.inputText} value={target} onChange={(e) => setTarget(e.target.value)}>
            {positions.map((p) => (
              <option key={p.publicKey} value={p.publicKey}>
                {p.publicKey.slice(0, 6)}… ({p.lowerBinId}–{p.upperBinId})
              </option>
            ))}
          </select>
        </div>
      )}

      <div style={grid2}>
        <Field label="From bin" value={fromBinId} type="number" onChange={(v) => setFromBinId(Number(v))} />
        <Field label="To bin" value={toBinId} type="number" onChange={(v) => setToBinId(Number(v))} />
      </div>

      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 4 }}>
          <div className={sx.label}>Withdraw from range</div>
          <span className="mono num" style={{ fontWeight: 600 }}>{(withdrawBps / 100).toFixed(0)}%</span>
        </div>
        <input type="range" min={1} max={10000} value={withdrawBps} onChange={(e) => setWithdrawBps(Number(e.target.value))} />
      </div>

      <Seg
        value={mode}
        options={[["preset", "Preset"], ["blend", "Custom blend"]]}
        onChange={setMode}
        disabledValues={binCount > 70 ? ["blend"] : []}
      />

      {mode === "preset" ? (
        <div>
          <div className={sx.label} style={{ marginBottom: 6 }}>New shape</div>
          <select className={sx.inputText} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="Spot">Spot (uniform)</option>
            <option value="Curve">Curve (bell)</option>
            <option value="BidAsk">BidAsk (edges)</option>
          </select>
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
          {(["spot", "curve", "bidask"] as const).map((k) => (
            <Field key={k} label={`${k} wt`} value={weights[k]} type="number" onChange={(v) => setWeights({ ...weights, [k]: Number(v) })} />
          ))}
        </div>
      )}

      <div style={grid2}>
        <div>
          <Field
            label={<span style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>Top-up {tokX.symbol} <BalLabel balanceRaw={balances?.x ?? null} decimals={tokX.decimals} symbol={tokX.symbol} /></span>}
            value={topUpX}
            suffix={tokX.symbol}
            onChange={setTopUpX}
          />
          <PctButtons balanceRaw={balances?.x ?? null} decimals={tokX.decimals} reserveRaw={xIsSol ? SOL_RESERVE_LAMPORTS : undefined} onPick={setTopUpX} />
        </div>
        <div>
          <Field
            label={<span style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>Top-up {tokY.symbol} <BalLabel balanceRaw={balances?.y ?? null} decimals={tokY.decimals} symbol={tokY.symbol} /></span>}
            value={topUpY}
            suffix={tokY.symbol}
            onChange={setTopUpY}
          />
          <PctButtons balanceRaw={balances?.y ?? null} decimals={tokY.decimals} onPick={setTopUpY} />
        </div>
        <Field label="Active-bin slippage" value={slip} type="number" onChange={setSlip} />
        <div style={{ display: "flex", alignItems: "flex-end", fontSize: "var(--text-xs)", color: "var(--text-3)" }}>
          {binCount} bins
          {binCount > 70 ? <span style={{ marginLeft: 4, color: "var(--warn)" }}>preset only</span> : null}
        </div>
      </div>

      {res?.summary && (
        <div style={{ fontSize: "var(--text-xs)", color: "var(--text-3)" }}>
          {res.summary.txCount} tx
          {res.summary.rebalanceIxs != null
            ? ` · ${res.summary.initBinArrayIxs} bin-array init · ${res.summary.rebalanceIxs} rebalance ix`
            : ` · ${res.summary.removeTxs} remove · ${res.summary.addTxs} add`}
        </div>
      )}

      <div style={{ display: "flex", gap: 8 }}>
        <button className="btn btn-ghost" style={{ flex: 1 }} disabled={busy || fromBinId > toBinId} onClick={() => run(true)}>
          {busy ? "…" : "Preview (simulate)"}
        </button>
        <button className="btn btn-primary" style={{ flex: 1 }} disabled={busy || !previewOk} onClick={execute}>
          {I.target} Rebalance
        </button>
      </div>

      <ActionResult res={res} />
    </PanelCard>
  );
}
