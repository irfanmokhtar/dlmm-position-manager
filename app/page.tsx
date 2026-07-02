"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppHeader } from "@/components/strata/AppHeader";
import { PoolHeader } from "@/components/PoolHeader";
import { BinChart } from "@/components/BinChart";
import { PositionTable } from "@/components/PositionTable";
import { WalletSummary } from "@/components/strata/WalletSummary";
import { PositionRail } from "@/components/strata/PositionRail";
import { LimitOrders } from "@/components/strata/LimitOrders";
import { SwapModal } from "@/components/strata/SwapModal";
import { useWallet } from "@/lib/wallet-context";
import { useAutoRefresh } from "@/lib/refresh-context";
import {
  PoolResponse,
  PositionInfo,
  PositionsResponse,
  PortfolioResponse,
  toUi,
} from "@/lib/types";
import { fmtUsd } from "@/components/strata/ui";

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json as T;
}

// One pool the wallet holds positions in: full pool data (bins/fees) paired with
// that pool's positions. The home dashboard renders one section per view.
interface PoolView {
  pool: PoolResponse;
  positions: PositionsResponse;
}

export default function Dashboard() {
  const { selected } = useWallet();
  const [views, setViews] = useState<PoolView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // right-rail state — Layout B: position detail opens in place, no route change
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createMode, setCreateMode] = useState(false);
  const [createPool, setCreatePool] = useState<string | null>(null);
  const [swapOpen, setSwapOpen] = useState(false);

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    setError(null);
    try {
      const url = selected ? `/api/portfolio?wallet=${selected}` : "/api/portfolio";
      const portfolio = await fetchJson<PortfolioResponse>(url);
      // Each pool needs full bins/fees for its chart + panels — fetch in parallel.
      const next = await Promise.all(
        portfolio.pools.map(async (g): Promise<PoolView> => {
          const pool = await fetchJson<PoolResponse>(`/api/pool?pool=${g.pool.address}`);
          return {
            pool,
            positions: {
              owner: portfolio.owner,
              activeBinId: pool.activeBin.binId,
              positions: g.positions,
            },
          };
        }),
      );
      setViews(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [selected]);

  useEffect(() => {
    load();
  }, [load]);

  useAutoRefresh(() => load({ silent: true }));

  // deep-link: /?pos=<pubkey> opens that position's rail
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("pos");
    if (id) setSelectedId(id);
  }, []);

  // Locate the selected position (and its pool view) across all pools.
  const selectedView = useMemo(
    () =>
      selectedId
        ? views.find((v) => v.positions.positions.some((p) => p.publicKey === selectedId)) ?? null
        : null,
    [selectedId, views],
  );
  const selectedPosition: PositionInfo | null =
    selectedView?.positions.positions.find((p) => p.publicKey === selectedId) ?? null;

  const createView =
    views.find((v) => v.pool.pool.address === createPool) ?? views[0] ?? null;
  const railOpen = (createMode && Boolean(createView)) || Boolean(selectedPosition);

  function openPosition(p: PositionInfo) {
    setCreateMode(false);
    setSelectedId(p.publicKey);
  }
  function openNew(poolAddress: string) {
    setSelectedId(null);
    setCreatePool(poolAddress);
    setCreateMode(true);
  }
  function closeRail() {
    setSelectedId(null);
    setCreateMode(false);
  }

  // aggregate totals across every pool
  const totals = useMemo(() => {
    let value = 0;
    let fees = 0;
    let count = 0;
    for (const v of views) {
      const dx = v.pool.pool.tokenX.decimals;
      const dy = v.pool.pool.tokenY.decimals;
      const price = Number(v.pool.activeBin.pricePerToken);
      for (const p of v.positions.positions) {
        value += toUi(p.totalXAmount, dx) * price + toUi(p.totalYAmount, dy);
        fees += toUi(p.feeX, dx) * price + toUi(p.feeY, dy);
        count++;
      }
    }
    return { value, fees, count };
  }, [views]);

  const railView = createMode ? createView : selectedView;

  return (
    <div className="strata" style={{ minHeight: "100vh", display: "flex", flexDirection: "column", background: "var(--bg-0)" }}>
      <AppHeader onSwap={() => setSwapOpen(true)} onRefresh={() => load()} loading={loading} />

      <div style={{ display: "flex", flex: 1, alignItems: "flex-start", minHeight: 0 }}>
        <main style={{ flex: 1, minWidth: 0, padding: 20, display: "flex", flexDirection: "column", gap: "var(--gap-card)" }}>
          {error && (
            <div
              className="card"
              style={{ borderColor: "color-mix(in oklab, var(--danger) 30%, transparent)", color: "var(--danger)" }}
            >
              <p style={{ fontWeight: 600, margin: 0 }}>Failed to load.</p>
              <p className="mono" style={{ marginTop: 4, fontSize: "var(--text-xs)" }}>{error}</p>
              <p style={{ marginTop: 8, color: "var(--text-3)", fontSize: "var(--text-xs)" }}>
                Check that <code>RPC_URL</code> and <code>WALLETS</code> (or legacy <code>WALLET_SECRET</code>) are set in
                <code> .env.local</code>.
              </p>
            </div>
          )}

          {/* aggregate strip across all pools */}
          {views.length > 0 && (
            <div className="card" style={{ display: "flex", gap: 28, alignItems: "center", flexWrap: "wrap" }}>
              <div>
                <div className="label">Pools</div>
                <div style={{ fontWeight: 700, fontSize: 20 }}>{views.length}</div>
              </div>
              <div>
                <div className="label">Open positions</div>
                <div style={{ fontWeight: 700, fontSize: 20 }}>{totals.count}</div>
              </div>
              <div>
                <div className="label">Total value</div>
                <div style={{ fontWeight: 700, fontSize: 20 }}>{fmtUsd(totals.value, { dec: 0 })}</div>
              </div>
              <div>
                <div className="label">Unclaimed</div>
                <div style={{ fontWeight: 700, fontSize: 20, color: "var(--success)" }}>{fmtUsd(totals.fees, { dec: 2 })}</div>
              </div>
            </div>
          )}

          {/* one section per pool */}
          {views.map((v) => (
            <section key={v.pool.pool.address} style={{ display: "flex", flexDirection: "column", gap: "var(--gap-card)" }}>
              <PoolHeader data={v.pool} />
              <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 300px", gap: "var(--gap-card)", alignItems: "start" }}>
                <BinChart pool={v.pool} positions={v.positions} />
                <WalletSummary pool={v.pool} positions={v.positions} onDone={load} />
              </div>
              <PositionTable
                pool={v.pool}
                data={v.positions}
                selectedId={selectedPosition?.publicKey}
                onOpen={openPosition}
                onNew={() => openNew(v.pool.pool.address)}
              />
              <LimitOrders pool={v.pool} onDone={() => load({ silent: true })} />
            </section>
          ))}

          {!loading && !error && views.length === 0 && (
            <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <p style={{ fontWeight: 600, margin: 0 }}>No open positions</p>
              <p style={{ margin: 0, color: "var(--text-3)", fontSize: "var(--text-sm)" }}>
                This wallet has no open DLMM positions in any pool. Open one from the Meteora app, then it will appear here.
              </p>
            </div>
          )}

          {loading && views.length === 0 && !error && <div style={{ color: "var(--text-3)" }}>Loading pools…</div>}
        </main>

        {railView && railOpen && (
          <PositionRail
            pool={railView.pool}
            positions={railView.positions}
            selected={selectedPosition}
            createMode={createMode}
            createPools={createMode ? views.map((v) => ({ address: v.pool.pool.address, pool: v.pool })) : undefined}
            onCreatePoolChange={setCreatePool}
            onClose={closeRail}
            onDone={load}
          />
        )}
      </div>

      {swapOpen && (railView ?? views[0]) && (
        <SwapModal pool={(railView ?? views[0]).pool} onClose={() => setSwapOpen(false)} onDone={load} />
      )}
    </div>
  );
}
