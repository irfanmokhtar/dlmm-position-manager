"use client";

import { useEffect, useRef, useState } from "react";
import BN from "bn.js";
import { PoolResponse } from "@/lib/types";
import { ActionResponse, postJson } from "@/lib/client";
import { useWallet, useTokenBalances } from "@/lib/wallet-context";
import { priceToBinId, binIdToPrice } from "@/lib/binmath";
import { toRaw, fromRaw } from "@/lib/amount";
import { TOKENS, SOL_RESERVE_LAMPORTS } from "@/lib/constants";
import { I, PanelCard, Seg, Field, PctButtons, BalLabel, sx } from "@/components/strata/ui";
import { ActionResult } from "./ActionResult";

const MAX_BINS = 50; // MAX_BIN_PER_LIMIT_ORDER
const grid2 = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 } as const;

type Side = "ask" | "bid";

// Standalone limit-order placement. A limit order is NOT tied to a position —
// it fills once at the bin price (zero slippage), earns the maker fee share on
// fill, and stops (unlike an LP bin that oscillates). Ask = sell tokenX as price
// rises; bid = buy tokenX (spend tokenY) as price falls.
export function LimitOrderPanel({
  pool,
  onDone,
}: {
  pool: PoolResponse;
  onDone?: () => void;
}) {
  const { selected } = useWallet();
  const { balances, refresh: refreshBalances } = useTokenBalances(pool.pool.address);
  const tokX = pool.pool.tokenX;
  const tokY = pool.pool.tokenY;
  const xIsSol = tokX.mint === TOKENS.SOL.mint;
  const active = pool.activeBin.binId;
  const activePrice = Number(pool.activeBin.pricePerToken);
  const binStep = pool.pool.binStep;

  const [side, setSide] = useState<Side>("ask");
  // ask rests above the active price (sell higher); bid rests below (buy lower).
  const [minPrice, setMinPrice] = useState((activePrice * 1.01).toFixed(4));
  const [maxPrice, setMaxPrice] = useState((activePrice * 1.05).toFixed(4));
  const [amount, setAmount] = useState("0"); // total in the deposited token
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<ActionResponse | null>(null);
  const [previewOk, setPreviewOk] = useState(false);

  // deposited token follows the side
  const dep = side === "ask" ? tokX : tokY;
  const depBal = side === "ask" ? balances?.x ?? null : balances?.y ?? null;

  // Reseed a sensible price band when the side flips.
  const seededSide = useRef<Side | null>(null);
  useEffect(() => {
    if (seededSide.current === side) return;
    seededSide.current = side;
    if (side === "ask") {
      setMinPrice((activePrice * 1.01).toFixed(4));
      setMaxPrice((activePrice * 1.05).toFixed(4));
    } else {
      setMinPrice((activePrice * 0.95).toFixed(4));
      setMaxPrice((activePrice * 0.99).toFixed(4));
    }
    setPreviewOk(false);
    setRes(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side]);

  // price band → bin id range (clamped to the side relative to active)
  const loBin = priceToBinId(Number(minPrice), active, activePrice, binStep, "floor");
  const hiBin = priceToBinId(Number(maxPrice), active, activePrice, binStep, "ceil");
  const minBin = Math.min(loBin, hiBin);
  const maxBin = Math.max(loBin, hiBin);
  const binCount = maxBin - minBin + 1;
  const tooMany = binCount > MAX_BINS;

  // Ask bins must sit above the active bin, bid bins below — warn otherwise.
  const wrongSide =
    side === "ask" ? minBin <= active : maxBin >= active;

  // Split the total evenly across bins in raw units (remainder on the first bin),
  // then hand back human strings — the route re-applies toRaw exactly.
  function buildBins(): { id: number; amount: string }[] {
    const ids: number[] = [];
    for (let id = minBin; id <= maxBin; id++) ids.push(id);
    const totalRaw = toRaw(amount || "0", dep.decimals);
    const n = ids.length;
    if (n === 0) return [];
    const per = totalRaw.divn(n);
    const rem = totalRaw.sub(per.muln(n));
    return ids.map((id, i) => ({
      id,
      amount: fromRaw(i === 0 ? per.add(rem) : per, dep.decimals),
    }));
  }

  async function run(dryRun: boolean) {
    setBusy(true);
    setRes(null);
    try {
      const r = await postJson<ActionResponse>("/api/limit-order/place", {
        dryRun,
        pool: pool.pool.address,
        wallet: selected || undefined,
        isAskSide: side === "ask",
        bins: buildBins(),
      });
      setRes(r);
      if (dryRun) {
        setPreviewOk(Boolean(r.preview?.ok));
      } else {
        setPreviewOk(false);
        if (r.ok) {
          onDone?.();
          refreshBalances();
        }
      }
    } catch (e) {
      setRes({ dryRun, preview: { txCount: 0, ok: false, error: String(e) } });
    } finally {
      setBusy(false);
    }
  }

  function execute() {
    if (confirm("Place limit order? This moves funds from your wallet into resting orders.")) run(false);
  }

  const amountInvalid = !(Number(amount) > 0);
  const blocked = tooMany || wrongSide || amountInvalid;

  return (
    <PanelCard icon={I.target} title="Limit order" accent="var(--accent-1)">
      <Seg
        value={side}
        options={[["ask", `Sell ${tokX.symbol} ↑`], ["bid", `Buy ${tokX.symbol} ↓`]]}
        onChange={setSide}
      />

      <div style={{ fontSize: "var(--text-xs)", color: "var(--text-3)" }}>
        {side === "ask"
          ? `Rest ${tokX.symbol} above $${activePrice.toFixed(4)} — fills to ${tokY.symbol} as price rises.`
          : `Rest ${tokY.symbol} below $${activePrice.toFixed(4)} — fills to ${tokX.symbol} as price falls.`}
      </div>

      <div style={grid2}>
        <Field
          label={`Min price (active $${activePrice.toFixed(4)})`}
          value={minPrice}
          onChange={(v) => {
            setMinPrice(v);
            setPreviewOk(false);
          }}
        />
        <Field
          label="Max price"
          value={maxPrice}
          onChange={(v) => {
            setMaxPrice(v);
            setPreviewOk(false);
          }}
        />
      </div>

      <div>
        <Field
          label={
            <span style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              {dep.symbol} total <BalLabel balanceRaw={depBal} decimals={dep.decimals} symbol={dep.symbol} />
            </span>
          }
          value={amount}
          suffix={dep.symbol}
          onChange={(v) => {
            setAmount(v);
            setPreviewOk(false);
          }}
        />
        <PctButtons
          balanceRaw={depBal}
          decimals={dep.decimals}
          reserveRaw={side === "ask" && xIsSol ? SOL_RESERVE_LAMPORTS : undefined}
          onPick={(v) => {
            setAmount(v);
            setPreviewOk(false);
          }}
        />
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "var(--text-xs)", color: "var(--text-3)" }}>
        <span>
          bins {minBin}–{maxBin} ({binCount})
        </span>
        <span style={{ marginLeft: "auto" }}>
          ${binIdToPrice(minBin, active, activePrice, binStep).toFixed(4)} – $
          {binIdToPrice(maxBin, active, activePrice, binStep).toFixed(4)}
        </span>
      </div>

      {tooMany && (
        <div style={{ fontSize: "var(--text-xs)", color: "var(--danger)" }}>
          Max {MAX_BINS} bins per order — narrow the price band.
        </div>
      )}
      {!tooMany && wrongSide && (
        <div style={{ fontSize: "var(--text-xs)", color: "var(--warn)" }}>
          {side === "ask"
            ? "Ask bins must sit above the active price."
            : "Bid bins must sit below the active price."}
        </div>
      )}

      <div style={{ fontSize: "var(--text-xs)", color: "var(--text-3)" }}>
        Fills once at the bin price · no slippage · earns the maker fee share. No rent refund until closed.
      </div>

      <div style={{ display: "flex", gap: 8 }}>
        <button className="btn btn-ghost" style={{ flex: 1 }} disabled={busy || blocked} onClick={() => run(true)}>
          {busy ? "…" : "Preview"}
        </button>
        <button className="btn btn-primary" style={{ flex: 1 }} disabled={busy || !previewOk || blocked} onClick={execute}>
          {I.target} Place
        </button>
      </div>

      <ActionResult res={res} />
    </PanelCard>
  );
}
