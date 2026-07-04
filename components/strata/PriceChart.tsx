"use client";

import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { PoolResponse, PositionInfo } from "@/lib/types";
import { useTheme } from "@/lib/theme-context";
import { useAutoRefresh } from "@/lib/refresh-context";
import { Seg } from "./ui";

interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// timeframe → lookback window
const WINDOWS: { tf: string; days: number; label: string }[] = [
  { tf: "1h", days: 7, label: "1H · 7d" },
  { tf: "4h", days: 30, label: "4H · 30d" },
  { tf: "24h", days: 90, label: "1D · 90d" },
];

// Pool price candles (Meteora data API) with the position's range overlaid as
// price lines — price history vs your range at a glance.
export function PriceChart({
  pool,
  position,
}: {
  pool: PoolResponse;
  position?: PositionInfo;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const lastTimeRef = useRef(0);
  const { theme } = useTheme();
  const [tf, setTf] = useState("1h");
  const [candles, setCandles] = useState<Candle[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Live tail: on each auto-refresh tick (header interval; off = no polling),
  // refetch the last day of candles and push only the new/current bar via
  // series.update() — no chart rebuild, no flicker.
  useAutoRefresh(async () => {
    const series = seriesRef.current;
    if (!series) return;
    try {
      const res = await fetch(
        `/api/pool/ohlcv?pool=${pool.pool.address}&timeframe=${tf}&days=1`,
        { cache: "no-store" },
      );
      if (!res.ok) return;
      const json = (await res.json()) as { candles?: Candle[] };
      for (const c of json.candles ?? []) {
        // update() rejects bars older than the last one plotted
        if (c.timestamp < lastTimeRef.current) continue;
        series.update({
          time: c.timestamp as UTCTimestamp,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        });
        lastTimeRef.current = c.timestamp;
      }
    } catch {
      // tail refresh is best-effort; the next tick retries
    }
  });

  useEffect(() => {
    let cancelled = false;
    setCandles(null);
    (async () => {
      try {
        const win = WINDOWS.find((w) => w.tf === tf) ?? WINDOWS[0];
        const res = await fetch(
          `/api/pool/ohlcv?pool=${pool.pool.address}&timeframe=${win.tf}&days=${win.days}`,
          { cache: "no-store" },
        );
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || res.statusText);
        if (!cancelled) {
          setCandles(json.candles as Candle[]);
          setError(null);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pool.pool.address, tf]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !candles || candles.length === 0) return;

    // lightweight-charts needs concrete colors — read the live STRATA tokens
    // so dark/light both work.
    const css = getComputedStyle(el);
    const token = (name: string, fallback: string) =>
      css.getPropertyValue(name).trim() || fallback;
    const up = token("--success", "#34d399");
    const down = token("--danger", "#f87171");
    const text3 = token("--text-3", "#5a6577");
    const border = token("--border-1", "#1c2433");
    const accent = token("--accent-1", "#22d3ee");

    const chart = createChart(el, {
      width: el.clientWidth,
      height: 280,
      layout: {
        background: { color: "transparent" },
        textColor: text3,
        fontSize: 10,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: border },
        horzLines: { color: border },
      },
      rightPriceScale: { borderColor: border },
      timeScale: { borderColor: border, timeVisible: true },
      crosshair: {
        horzLine: { labelBackgroundColor: accent },
        vertLine: { labelBackgroundColor: accent },
      },
    });
    chartRef.current = chart;

    const series = chart.addSeries(CandlestickSeries, {
      upColor: up,
      downColor: down,
      wickUpColor: up,
      wickDownColor: down,
      borderVisible: false,
    });
    series.setData(
      candles.map((c) => ({
        time: c.timestamp as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );
    seriesRef.current = series;
    lastTimeRef.current = candles[candles.length - 1]?.timestamp ?? 0;

    // Position range overlay: bin → price via geometric spacing from the
    // live active bin (ratios are decimals-invariant).
    if (position) {
      const activePrice = Number(pool.activeBin.pricePerToken);
      const r = 1 + pool.pool.binStep / 10000;
      const priceOf = (binId: number) =>
        activePrice * Math.pow(r, binId - pool.activeBin.binId);
      series.createPriceLine({
        price: priceOf(position.lowerBinId),
        color: accent,
        lineWidth: 1,
        lineStyle: 2, // dashed
        title: "range low",
      });
      series.createPriceLine({
        price: priceOf(position.upperBinId + 1),
        color: accent,
        lineWidth: 1,
        lineStyle: 2,
        title: "range high",
      });
    }

    chart.timeScale().fitContent();

    const ro = new ResizeObserver(() => {
      chart.applyOptions({ width: el.clientWidth });
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [candles, position, pool, theme]);

  return (
    <div className="card">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: 14 }}>
            Price · {pool.pool.tokenX.symbol}/{pool.pool.tokenY.symbol}
          </div>
          <div style={{ color: "var(--text-3)", fontSize: "var(--text-xs)", marginTop: 2 }}>
            Pool candles from the Meteora data API{position ? " · dashed lines mark your range" : ""}
          </div>
        </div>
        <Seg
          value={tf}
          onChange={setTf}
          options={WINDOWS.map((w) => [w.tf, w.label] as [string, string])}
        />
      </div>
      {error && (
        <div className="mono" style={{ color: "var(--danger)", fontSize: "var(--text-xs)" }}>{error}</div>
      )}
      {!candles && !error && (
        <div style={{ height: 280, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-3)" }}>
          Loading candles…
        </div>
      )}
      <div ref={containerRef} style={{ width: "100%", display: candles && candles.length ? "block" : "none" }} />
      {candles && candles.length === 0 && (
        <div style={{ color: "var(--text-3)", fontSize: "var(--text-sm)" }}>No price history for this pool.</div>
      )}
    </div>
  );
}
