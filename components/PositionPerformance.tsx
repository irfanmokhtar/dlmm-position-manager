"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { PoolResponse, PositionInfo, SnapshotInfo, SnapshotsResponse, toUi } from "@/lib/types";
import { Stat } from "@/components/strata/ui";

function fmtTick(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit" });
}

// Performance from worker snapshots: position value vs a HODL baseline (the
// first snapshot's token amounts marked to each snapshot's price — the gap is
// IL + fees), plus estimated fee APR from unclaimed-fee growth.
export function PositionPerformance({
  pool,
  position,
}: {
  pool: PoolResponse;
  position: PositionInfo;
}) {
  const [snaps, setSnaps] = useState<SnapshotInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/position/history?position=${position.publicKey}`, {
          cache: "no-store",
        });
        const json = (await res.json()) as SnapshotsResponse & { error?: string };
        if (!res.ok) throw new Error(json.error || res.statusText);
        if (!cancelled) setSnaps(json.snapshots);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [position.publicKey]);

  const dx = pool.pool.tokenX.decimals;
  const dy = pool.pool.tokenY.decimals;

  const { series, feeApr, vsHodlPct } = useMemo(() => {
    const rows = (snaps ?? []).filter(
      (s) => s.valueQuote != null && s.price != null && s.amountX && s.amountY,
    );
    if (rows.length < 2) return { series: [], feeApr: null, vsHodlPct: null };
    const first = rows[0];
    const x0 = toUi(first.amountX!, dx);
    const y0 = toUi(first.amountY!, dy);

    // Gap detection: snapshots more than 3× the median interval apart get a
    // null bridge so the line breaks instead of interpolating offline periods.
    const intervals = rows.slice(1).map((r, i) => r.at - rows[i].at).sort((a, b) => a - b);
    const median = intervals[Math.floor(intervals.length / 2)] || 300_000;

    const series: { at: number; value: number | null; hodl: number | null }[] = [];
    for (let i = 0; i < rows.length; i++) {
      const s = rows[i];
      if (i > 0 && s.at - rows[i - 1].at > median * 3) {
        series.push({ at: (rows[i - 1].at + s.at) / 2, value: null, hodl: null });
      }
      series.push({ at: s.at, value: s.valueQuote, hodl: x0 * s.price! + y0 });
    }

    const last = rows[rows.length - 1];
    const spanMs = last.at - first.at;
    const avgValue = rows.reduce((a, r) => a + (r.valueQuote ?? 0), 0) / rows.length;
    // Unclaimed-fee growth over the window, annualized. Claims reset the level;
    // clamp negatives to zero rather than pretending to know claim history.
    const feeDelta = Math.max(0, (last.feeValueQuote ?? 0) - (first.feeValueQuote ?? 0));
    const feeApr =
      spanMs > 3_600_000 && avgValue > 0
        ? (feeDelta / avgValue) * (31_557_600_000 / spanMs) * 100
        : null;

    const hodlNow = x0 * last.price! + y0;
    const vsHodlPct = hodlNow > 0 ? ((last.valueQuote! - hodlNow) / hodlNow) * 100 : null;

    return { series, feeApr, vsHodlPct };
  }, [snaps, dx, dy]);

  if (error) {
    return (
      <div className="card mono" style={{ color: "var(--danger)", fontSize: "var(--text-xs)" }}>
        {error}
      </div>
    );
  }
  if (!snaps) return null;
  if (series.length < 2) {
    return (
      <div className="card" style={{ color: "var(--text-3)", fontSize: "var(--text-sm)" }}>
        Performance history appears once the background worker (<span className="mono">npm run worker</span>)
        has collected a few snapshots of this position.
      </div>
    );
  }

  return (
    <div className="card">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: 14 }}>Performance</div>
          <div style={{ color: "var(--text-3)", fontSize: "var(--text-xs)", marginTop: 2 }}>
            Snapshots every few minutes while the worker runs · gaps shown as breaks
          </div>
        </div>
        <div style={{ display: "flex", gap: 20 }}>
          <Stat
            label="Fee APR (est)"
            value={feeApr != null ? `${feeApr.toFixed(1)}%` : "—"}
            accent="var(--success)"
          />
          <Stat
            label="vs HODL"
            value={vsHodlPct != null ? `${vsHodlPct >= 0 ? "+" : ""}${vsHodlPct.toFixed(2)}%` : "—"}
            accent={vsHodlPct != null && vsHodlPct < 0 ? "var(--danger)" : "var(--success)"}
          />
        </div>
      </div>

      <ResponsiveContainer width="100%" height={220}>
        <LineChart data={series} margin={{ top: 8, right: 12, left: 8, bottom: 4 }}>
          <XAxis
            dataKey="at"
            tick={{ fontSize: 10, fill: "var(--text-3)" }}
            tickFormatter={(v) => fmtTick(Number(v))}
            minTickGap={60}
          />
          <YAxis
            tick={{ fontSize: 10, fill: "var(--text-3)" }}
            tickFormatter={(v) => `$${Number(v).toFixed(0)}`}
            width={54}
            domain={["auto", "auto"]}
          />
          <Tooltip
            contentStyle={{
              background: "var(--bg-1)",
              border: "1px solid var(--border-2)",
              borderRadius: 10,
              fontSize: 12,
              color: "var(--text-1)",
            }}
            labelStyle={{ color: "var(--text-1)" }}
            itemStyle={{ color: "var(--text-1)" }}
            labelFormatter={(v) => new Date(Number(v)).toLocaleString()}
            formatter={(v, name) => [
              `$${Number(v).toFixed(2)}`,
              name === "value" ? "position" : "HODL baseline",
            ]}
          />
          <Line
            type="monotone"
            dataKey="value"
            stroke="var(--accent-1)"
            strokeWidth={2}
            dot={false}
            connectNulls={false}
          />
          <Line
            type="monotone"
            dataKey="hodl"
            stroke="var(--text-3)"
            strokeWidth={2}
            strokeDasharray="5 4"
            dot={false}
            connectNulls={false}
          />
        </LineChart>
      </ResponsiveContainer>

      <div style={{ display: "flex", gap: 16, marginTop: 6, fontSize: "var(--text-xs)", color: "var(--text-3)" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <span style={{ width: 12, height: 2, background: "var(--accent-1)" }} /> position value
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <span style={{ width: 12, height: 2, background: "var(--text-3)", borderTop: "2px dashed var(--text-3)" }} /> HODL baseline (initial tokens, marked to price)
        </span>
      </div>
    </div>
  );
}
