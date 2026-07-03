"use client";

import { useEffect, useState } from "react";

type WorkerStatus = "off" | "ok" | "stale";

const COLORS: Record<WorkerStatus, string> = {
  ok: "var(--success)",
  stale: "var(--warning, #d97706)",
  off: "var(--text-3)",
};

const LABELS: Record<WorkerStatus, string> = {
  ok: "Worker",
  stale: "Worker stale",
  off: "Worker off",
};

// Liveness of the background worker process (npm run worker). Polls the
// heartbeat it writes each tick.
export function WorkerBadge() {
  const [status, setStatus] = useState<WorkerStatus>("off");

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch("/api/worker/status", { cache: "no-store" });
        const json = await res.json();
        if (!cancelled) setStatus((json.status as WorkerStatus) ?? "off");
      } catch {
        if (!cancelled) setStatus("off");
      }
    };
    poll();
    const id = setInterval(poll, 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  return (
    <div
      title="Background worker (alerts, snapshots, automation)"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        padding: "0 10px",
        height: "var(--ctrl-h)",
        border: "1px solid var(--border-1)",
        borderRadius: "var(--r-md)",
        fontSize: "var(--text-xs)",
        color: "var(--text-2)",
      }}
    >
      <span
        style={{
          width: 7,
          height: 7,
          borderRadius: "50%",
          background: COLORS[status],
          boxShadow: status === "ok" ? `0 0 6px ${COLORS.ok}` : undefined,
        }}
      />
      {LABELS[status]}
    </div>
  );
}
