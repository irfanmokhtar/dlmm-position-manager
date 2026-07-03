// Server-only pool watchlist. Watchlisted pools appear on the dashboard even
// with zero open positions (so a first position can be opened from the UI) and
// are pinned into the worker's tick state.
import { getDb } from "./db";

if (typeof window !== "undefined") {
  throw new Error("lib/pools.ts must never be imported on the client");
}

export interface WatchedPool {
  address: string;
  name: string | null;
  addedAt: number;
}

export function listWatchedPools(): WatchedPool[] {
  const rows = getDb()
    .prepare("SELECT address, name, added_at FROM pools ORDER BY added_at")
    .all() as { address: string; name: string | null; added_at: number }[];
  return rows.map((r) => ({ address: r.address, name: r.name, addedAt: r.added_at }));
}

export function addWatchedPool(address: string, name?: string) {
  getDb()
    .prepare(
      "INSERT INTO pools (address, name, added_at) VALUES (?, ?, ?) ON CONFLICT(address) DO UPDATE SET name = excluded.name",
    )
    .run(address, name ?? null, Date.now());
}

export function removeWatchedPool(address: string): boolean {
  return getDb().prepare("DELETE FROM pools WHERE address = ?").run(address).changes > 0;
}
