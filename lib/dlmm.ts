// Server-only cached DLMM pool instance.
import DLMM from "@meteora-ag/dlmm";
import { PublicKey } from "@solana/web3.js";
import { getConnection } from "./solana";
import { env } from "./env";

if (typeof window !== "undefined") {
  throw new Error("lib/dlmm.ts must never be imported on the client");
}

// One cached DLMM instance per pool address. A wallet may hold positions across
// many pools, so the cache is keyed by base58 pool address (not a singleton).
const _cache = new Map<string, DLMM>();

// Returns the cached instance for `poolAddress` (defaults to env.POOL_ADDRESS),
// refreshing its on-chain state each call so reads (active bin, reserves, fees)
// reflect the latest slot.
export async function getDlmm(poolAddress?: string): Promise<DLMM> {
  const key = poolAddress?.trim() || env.POOL_ADDRESS;
  const cached = _cache.get(key);
  if (cached) {
    await cached.refetchStates();
    return cached;
  }
  const dlmm = await DLMM.create(getConnection(), new PublicKey(key));
  _cache.set(key, dlmm);
  return dlmm;
}
