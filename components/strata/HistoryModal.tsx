"use client";

import { useEffect, useState } from "react";
import { useWallet } from "@/lib/wallet-context";
import { TxHistoryEntry, TxHistoryResponse } from "@/lib/types";
import { I, shortKey } from "./ui";

const COLS = "1.1fr 1.4fr 0.8fr 0.9fr 1fr";

function fmtTime(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function HistoryModal({ onClose }: { onClose: () => void }) {
  const { selected } = useWallet();
  const [entries, setEntries] = useState<TxHistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const url = selected ? `/api/history?wallet=${selected}` : "/api/history";
        const res = await fetch(url, { cache: "no-store" });
        const json = (await res.json()) as TxHistoryResponse & { error?: string };
        if (!res.ok) throw new Error(json.error || res.statusText);
        if (!cancelled) setEntries(json.entries);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selected]);

  return (
    <div className="strata-scrim" onClick={onClose}>
      <div
        className="card"
        style={{
          width: 720,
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
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ fontWeight: 600, fontSize: 15 }}>Transaction history</div>
            <span className="mono" style={{ fontSize: 11, color: "var(--text-3)" }}>
              {selected ? shortKey(selected) : "default wallet"}
            </span>
          </div>
          <button className="btn btn-icon btn-ghost btn-sm" aria-label="Close" onClick={onClose}>
            {I.close}
          </button>
        </div>

        {error && (
          <div className="mono" style={{ color: "var(--danger)", fontSize: "var(--text-xs)" }}>{error}</div>
        )}
        {!entries && !error && <div style={{ color: "var(--text-3)" }}>Loading…</div>}
        {entries && entries.length === 0 && (
          <div style={{ color: "var(--text-3)", fontSize: "var(--text-sm)" }}>
            No transactions recorded yet. Actions executed from this app appear here.
          </div>
        )}

        {entries && entries.length > 0 && (
          <div style={{ overflowY: "auto", minHeight: 0 }}>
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
              }}
            >
              <div>Time</div>
              <div>Action</div>
              <div>Origin</div>
              <div>Status</div>
              <div>Tx</div>
            </div>
            {entries.map((e) => (
              <div
                key={e.id}
                style={{
                  display: "grid",
                  gridTemplateColumns: COLS,
                  alignItems: "center",
                  padding: "8px 4px",
                  borderBottom: "1px solid var(--border-1)",
                  fontSize: "var(--text-sm)",
                }}
              >
                <div className="mono" style={{ whiteSpace: "nowrap", fontSize: 12 }}>{fmtTime(e.createdAt)}</div>
                <div>
                  {e.action}
                  {e.step > 0 && (
                    <span className="mono" style={{ color: "var(--text-3)", fontSize: 11 }}> #{e.step + 1}</span>
                  )}
                </div>
                <div style={{ color: "var(--text-3)" }}>{e.origin}</div>
                <div
                  style={{
                    color: e.status === "confirmed" ? "var(--success)" : "var(--danger)",
                    fontWeight: 600,
                  }}
                  title={e.error ?? undefined}
                >
                  {e.status}
                </div>
                <div className="mono" style={{ fontSize: 12 }}>
                  {e.signature ? (
                    <a
                      href={`https://solscan.io/tx/${e.signature}`}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: "var(--accent-1)" }}
                    >
                      {shortKey(e.signature, 6)}
                    </a>
                  ) : (
                    <span style={{ color: "var(--text-3)" }} title={e.error ?? undefined}>—</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
