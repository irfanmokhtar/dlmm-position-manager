"use client";

import { useCallback, useEffect, useState } from "react";
import {
  PoolResponse,
  LimitOrderInfo,
  LimitOrdersResponse,
  LIMIT_ORDER_STATUS,
  toUi,
} from "@/lib/types";
import { ActionResponse, postJson } from "@/lib/client";
import { useWallet } from "@/lib/wallet-context";
import { useAutoRefresh } from "@/lib/refresh-context";
import { binIdToPrice } from "@/lib/binmath";
import { I, Pill, shortKey } from "./ui";
import { ActionResult } from "@/components/ActionResult";

// Standalone list of the active wallet's open limit orders for one pool, with
// per-order cancel (withdraws filled proceeds) and close (reclaims rent once
// empty). Lives outside the position table since orders are their own accounts.
export function LimitOrders({ pool, onDone }: { pool: PoolResponse; onDone?: () => void }) {
  const { selected } = useWallet();
  const [orders, setOrders] = useState<LimitOrderInfo[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const url = `/api/limit-orders?pool=${pool.pool.address}${selected ? `&wallet=${selected}` : ""}`;
      const res = await fetch(url, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || res.statusText);
      setOrders((json as LimitOrdersResponse).orders);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [pool.pool.address, selected]);

  useEffect(() => {
    load();
  }, [load]);
  useAutoRefresh(load);

  if (!pool.pool.supportsLimitOrder) return null;

  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ color: "var(--accent-1)" }}>{I.target}</span>
        <span style={{ fontWeight: 600, fontSize: 14 }}>Limit orders</span>
        <span style={{ marginLeft: "auto", fontSize: "var(--text-xs)", color: "var(--text-3)" }}>
          {orders.length} open
        </span>
      </div>

      {error && (
        <div className="mono" style={{ fontSize: "var(--text-xs)", color: "var(--danger)" }}>{error}</div>
      )}

      {orders.length === 0 && !error && (
        <div style={{ fontSize: "var(--text-sm)", color: "var(--text-3)" }}>
          No open limit orders. Place one from the position rail or a position page.
        </div>
      )}

      {orders.map((o) => (
        <OrderRow
          key={o.publicKey}
          order={o}
          pool={pool}
          onDone={() => {
            load();
            onDone?.();
          }}
        />
      ))}
    </div>
  );
}

function OrderRow({
  order,
  pool,
  onDone,
}: {
  order: LimitOrderInfo;
  pool: PoolResponse;
  onDone: () => void;
}) {
  const { selected } = useWallet();
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<ActionResponse | null>(null);

  const dx = pool.pool.tokenX.decimals;
  const dy = pool.pool.tokenY.decimals;
  const symX = pool.pool.tokenX.symbol;
  const symY = pool.pool.tokenY.symbol;
  const active = pool.activeBin.binId;
  const activePrice = Number(pool.activeBin.pricePerToken);
  const binStep = pool.pool.binStep;

  const nonEmpty = order.bins.filter((b) => !b.empty);
  const allEmpty = nonEmpty.length === 0;
  const isAsk = (nonEmpty[0] ?? order.bins[0])?.isAskSide ?? true;
  const binIds = order.bins.map((b) => b.binId);
  const loBin = Math.min(...binIds);
  const hiBin = Math.max(...binIds);

  // aggregate status from totals
  const unfilled = Number(order.totalUnfilledAmountX) + Number(order.totalUnfilledAmountY);
  const filled = Number(order.totalFilledAmountX) + Number(order.totalFilledAmountY);
  const statusIdx = unfilled === 0 && filled > 0 ? 2 : filled > 0 ? 1 : 0;

  const depSym = isAsk ? symX : symY;
  const deposited = isAsk ? toUi(order.totalDepositAmountX, dx) : toUi(order.totalDepositAmountY, dy);
  const filledOut = isAsk ? toUi(order.totalFilledAmountY, dy) : toUi(order.totalFilledAmountX, dx);
  const filledSym = isAsk ? symY : symX;
  const feeUi = toUi(order.totalFeeAmountX, dx) * activePrice + toUi(order.totalFeeAmountY, dy);

  // Preview the action, then confirm + execute on a successful sim.
  async function act(url: string, body: Record<string, unknown>, confirmMsg: string) {
    setBusy(true);
    setRes(null);
    try {
      const preview = await postJson<ActionResponse>(url, { ...body, dryRun: true });
      setRes(preview);
      if (!preview.preview?.ok) return;
      if (!confirm(confirmMsg)) return;
      const sent = await postJson<ActionResponse>(url, { ...body, dryRun: false });
      setRes(sent);
      if (sent.ok) onDone();
    } catch (e) {
      setRes({ dryRun: true, preview: { txCount: 0, ok: false, error: String(e) } });
    } finally {
      setBusy(false);
    }
  }

  const base = { pool: pool.pool.address, wallet: selected || undefined };

  return (
    <div style={{ border: "1px solid var(--border-1)", borderRadius: 8, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        {isAsk ? <Pill kind="out">SELL {symX}</Pill> : <Pill kind="in">BUY {symX}</Pill>}
        <span className="mono" style={{ fontSize: 11, color: "var(--text-3)" }}>{shortKey(order.publicKey, 5)}</span>
        <Pill kind={statusIdx === 2 ? "in" : statusIdx === 1 ? "accent" : undefined}>
          {LIMIT_ORDER_STATUS[statusIdx]}
        </Pill>
        <span style={{ marginLeft: "auto", fontSize: "var(--text-xs)", color: "var(--text-3)" }}>
          ${binIdToPrice(loBin, active, activePrice, binStep).toFixed(4)} – $
          {binIdToPrice(hiBin, active, activePrice, binStep).toFixed(4)}
        </span>
      </div>

      <div style={{ display: "flex", gap: 18, fontSize: "var(--text-xs)", color: "var(--text-2)", flexWrap: "wrap" }}>
        <span>Deposited: <b className="mono">{deposited.toFixed(4)} {depSym}</b></span>
        <span>Filled: <b className="mono">{filledOut.toFixed(4)} {filledSym}</b></span>
        <span>Fees: <b className="mono" style={{ color: "var(--success)" }}>${feeUi.toFixed(2)}</b></span>
        <span style={{ color: "var(--text-3)" }}>{order.bins.length} bins</span>
      </div>

      <div style={{ display: "flex", gap: 8 }}>
        <button
          className="btn btn-sm btn-ghost"
          style={{ flex: 1 }}
          disabled={busy || allEmpty}
          onClick={() =>
            act(
              "/api/limit-order/cancel",
              { ...base, limitOrderPubkey: order.publicKey, binIds: nonEmpty.map((b) => b.binId) },
              "Cancel these bins and withdraw any filled proceeds?",
            )
          }
        >
          {busy ? "…" : "Cancel & withdraw"}
        </button>
        <button
          className="btn btn-sm btn-ghost"
          style={{ flex: 1 }}
          disabled={busy || !allEmpty}
          title={allEmpty ? "Reclaim rent" : "Cancel all bins first"}
          onClick={() =>
            act(
              "/api/limit-order/close",
              { ...base, limitOrder: order.publicKey },
              "Close this empty order and reclaim rent?",
            )
          }
        >
          Close
        </button>
      </div>

      <ActionResult res={res} />
    </div>
  );
}
