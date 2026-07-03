"use client";

import { useEffect, useRef, useState } from "react";
import { PoolSearchResult } from "@/lib/types";
import { fmtUsd, I, shortKey, TokenPair } from "./ui";

export function PoolSearchModal({
  watchlist,
  onClose,
  onChanged,
}: {
  watchlist: string[];
  onClose: () => void;
  onChanged: () => void; // watchlist mutated — reload dashboard
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<PoolSearchResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null); // address being added
  const [added, setAdded] = useState<Set<string>>(new Set(watchlist));
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (debounce.current) clearTimeout(debounce.current);
    if (!q.trim()) {
      setResults(null);
      return;
    }
    debounce.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/pools/search?q=${encodeURIComponent(q.trim())}`, {
          cache: "no-store",
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || res.statusText);
        setResults(json.results as PoolSearchResult[]);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    }, 350);
    return () => {
      if (debounce.current) clearTimeout(debounce.current);
    };
  }, [q]);

  async function addPool(r: PoolSearchResult) {
    setBusy(r.address);
    setError(null);
    try {
      const res = await fetch("/api/pools", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: r.address, name: r.name }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || res.statusText);
      setAdded((prev) => new Set(prev).add(r.address));
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="strata-scrim" onClick={onClose}>
      <div
        className="card"
        style={{
          width: 640,
          maxWidth: "94vw",
          maxHeight: "80vh",
          boxShadow: "var(--shadow-elev)",
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ fontWeight: 600, fontSize: 15 }}>Add pool</div>
          <button className="btn btn-icon btn-ghost btn-sm" aria-label="Close" onClick={onClose}>
            {I.close}
          </button>
        </div>

        <input
          className="input"
          autoFocus
          placeholder="Search pairs (e.g. SOL, JUP-USDC) or paste a pool address"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />

        {error && (
          <div className="mono" style={{ color: "var(--danger)", fontSize: "var(--text-xs)" }}>{error}</div>
        )}

        <div style={{ overflowY: "auto", minHeight: 0 }}>
          {results?.length === 0 && (
            <div style={{ color: "var(--text-3)", fontSize: "var(--text-sm)" }}>No pools found.</div>
          )}
          {(results ?? []).map((r) => (
            <div
              key={r.address}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                padding: "9px 4px",
                borderBottom: "1px solid var(--border-1)",
                fontSize: "var(--text-sm)",
              }}
            >
              <TokenPair x={r.tokenX.symbol} y={r.tokenY.symbol} />
              <div style={{ display: "flex", flexDirection: "column", flex: 1 }}>
                <span style={{ fontWeight: 600 }}>{r.name}</span>
                <span className="mono" style={{ fontSize: 11, color: "var(--text-3)" }}>
                  {shortKey(r.address)} · bin step {r.binStep} · fee {r.baseFeePct}%
                </span>
              </div>
              <div style={{ textAlign: "right" }}>
                <div className="mono num">{fmtUsd(r.tvl, { dec: 0 })} TVL</div>
                <div className="mono num" style={{ fontSize: 11, color: "var(--text-3)" }}>
                  {fmtUsd(r.volume24h, { dec: 0 })} 24h vol
                </div>
              </div>
              <button
                className="btn btn-sm btn-primary"
                disabled={busy === r.address || added.has(r.address)}
                onClick={() => addPool(r)}
              >
                {added.has(r.address) ? "Added" : busy === r.address ? "Adding…" : "Add"}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
