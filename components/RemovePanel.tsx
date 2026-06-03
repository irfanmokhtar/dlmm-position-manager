"use client";

import { useEffect, useRef, useState } from "react";
import { PoolResponse, PositionInfo, ProjectedBin } from "@/lib/types";
import { ActionResponse, postJson } from "@/lib/client";
import { useWallet } from "@/lib/wallet-context";
import { I, PanelCard, Field, sx } from "@/components/strata/ui";
import { ActionResult } from "./ActionResult";

const grid2 = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 } as const;

export function RemovePanel({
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
  // chart-driven pre-fill from the "withdraw band" gesture
  draft?: { fromBinId: number; toBinId: number; bps: number; key: number };
  // Lift the previewed projection to the chart (null clears the ghost overlay).
  onProjected?: (bins: ProjectedBin[] | null) => void;
}) {
  const { selected } = useWallet();
  const [target, setTarget] = useState(lockedPosition?.publicKey ?? positions[0]?.publicKey ?? "");
  const [fromBinId, setFromBinId] = useState(0);
  const [toBinId, setToBinId] = useState(0);
  const [bps, setBps] = useState(10000);
  const [claimClose, setClaimClose] = useState(false);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<ActionResponse | null>(null);
  const [previewOk, setPreviewOk] = useState(false);

  // Seed the bin range from the target only when the *target* changes — not on
  // every positions refetch (auto-refresh), which would otherwise clobber a chart
  // "withdraw band" drag back to the position bounds.
  const seededTarget = useRef<string | null>(null);
  useEffect(() => {
    if (seededTarget.current === target) return;
    const p = positions.find((x) => x.publicKey === target);
    if (!p) return; // positions not loaded yet — seed once they arrive
    setFromBinId(p.lowerBinId);
    setToBinId(p.upperBinId);
    seededTarget.current = target;
    setPreviewOk(false);
    setRes(null);
    onProjected?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, positions]);

  // apply a chart "withdraw band" gesture (keyed)
  useEffect(() => {
    if (!draft) return;
    setFromBinId(draft.fromBinId);
    setToBinId(draft.toBinId);
    setBps(draft.bps);
    setPreviewOk(false);
    setRes(null);
    onProjected?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.key]);

  async function run(dryRun: boolean) {
    setBusy(true);
    setRes(null);
    try {
      const r = await postJson<ActionResponse>("/api/liquidity/remove", {
        dryRun,
        pool: pool.pool.address,
        wallet: selected || undefined,
        positionPubKey: target,
        fromBinId,
        toBinId,
        bps,
        shouldClaimAndClose: claimClose,
      });
      setRes(r);
      if (dryRun) {
        setPreviewOk(Boolean(r.preview?.ok));
        onProjected?.(r.preview?.ok ? r.projected ?? null : null);
      } else {
        setPreviewOk(false);
        onProjected?.(null);
        if (r.ok) onDone();
      }
    } catch (e) {
      setRes({ dryRun, preview: { txCount: 0, ok: false, error: String(e) } });
      onProjected?.(null);
    } finally {
      setBusy(false);
    }
  }

  function execute() {
    if (confirm("Send real transaction(s)? This withdraws liquidity.")) run(false);
  }

  if (positions.length === 0) {
    return (
      <PanelCard icon={I.minus} title="Remove liquidity" accent="var(--danger)">
        <div style={{ fontSize: "var(--text-sm)", color: "var(--text-3)" }}>No positions to remove from.</div>
      </PanelCard>
    );
  }

  return (
    <PanelCard icon={I.minus} title="Remove liquidity" accent="var(--danger)">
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

      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 6 }}>
          <div className={sx.label}>Withdraw amount</div>
          <span className="mono num" style={{ color: "var(--danger)", fontWeight: 600 }}>{(bps / 100).toFixed(0)}%</span>
        </div>
        <input type="range" min={1} max={10000} value={bps} onChange={(e) => setBps(Number(e.target.value))} />
        <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
          {[2500, 5000, 7500, 10000].map((v) => (
            <button key={v} className="btn btn-sm btn-ghost" style={{ flex: 1 }} onClick={() => setBps(v)}>
              {v / 100}%
            </button>
          ))}
        </div>
      </div>

      <div style={grid2}>
        <Field label="From bin" value={fromBinId} type="number" onChange={(v) => setFromBinId(Number(v))} />
        <Field label="To bin" value={toBinId} type="number" onChange={(v) => setToBinId(Number(v))} />
      </div>

      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "var(--text-xs)", color: "var(--text-2)" }}>
        <input type="checkbox" checked={claimClose} onChange={(e) => setClaimClose(e.target.checked)} />
        Claim fees &amp; close position if fully emptied
      </label>

      <div style={{ display: "flex", gap: 8 }}>
        <button className="btn btn-ghost" style={{ flex: 1 }} disabled={busy} onClick={() => run(true)}>
          {busy ? "…" : "Preview"}
        </button>
        <button className="btn btn-danger" style={{ flex: 1 }} disabled={busy || !previewOk} onClick={execute}>
          {I.minus} Withdraw
        </button>
      </div>

      <ActionResult res={res} />
    </PanelCard>
  );
}
