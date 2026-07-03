// Typed client for Meteora's DLMM data API (read-only analytics + PnL).
// Docs: https://dlmm.datapi.meteora.ag/api-docs/openapi.json
import { DATAPI_BASE } from "./constants";

async function get<T>(path: string, params?: Record<string, string | number>): Promise<T> {
  const url = new URL(path, DATAPI_BASE);
  if (params) {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  }
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    // Data API tolerates short caching; revalidate frequently.
    next: { revalidate: 15 },
  });
  if (!res.ok) {
    throw new Error(`datapi ${path} -> ${res.status} ${res.statusText}`);
  }
  return (await res.json()) as T;
}

export interface DataApiPool {
  address: string;
  name?: string;
  current_price?: number;
  liquidity?: number; // TVL (USD)
  bin_step?: number;
  base_fee_percentage?: string | number;
  [k: string]: unknown;
}

// `/positions/{pool}/pnl` → GetPoolPositionPnLResponse (subset we consume).
// Verified against https://dlmm.datapi.meteora.ag/api-docs/openapi.json
export interface PositionPnLData {
  positionAddress: string;
  createdAt: number; // int64 unix seconds
  isClosed: boolean;
  closedAt?: number | null;
  pnlUsd: string;
  pnlSol?: number | null;
  pnlPctChange: string;
  pnlSolPctChange?: number | null;
  feePerTvl24h: string; // user's fee per tvl in rolling 24h
  lowerBinId: number;
  upperBinId: number;
  [k: string]: unknown;
}

export interface GetPoolPositionPnLResponse {
  positions: PositionPnLData[];
  [k: string]: unknown;
}

// `/wallets/{wallet}/pools/{pool_address}/total_claims` → GetWalletTotalClaimsResponse.
// Lifetime claimed fees + LM rewards for a wallet in one pool. All numeric fields
// are JSON strings to preserve precision.
export interface WalletTotalClaims {
  pool_address: string;
  user_address: string;
  total_fee_x: string;
  total_fee_y: string;
  total_fee_x_usd: string;
  total_fee_y_usd: string;
  total_fee_x_sol: string;
  total_fee_y_sol: string;
  fee_claim_count: number;
  last_fee_claim_time?: string | null;
  total_reward_x: string;
  total_reward_y: string;
  total_reward_x_usd: string;
  total_reward_y_usd: string;
  total_reward_x_sol: string;
  total_reward_y_sol: string;
  reward_claim_count: number;
  last_reward_claim_time?: string | null;
  total_claims_usd: string;
  total_claims_sol: string;
}

// `/portfolio/open` → GetOpenPortfolioResponse (subset we consume). Lists every
// pool the wallet holds an open position in, with token symbols + current price
// the on-chain SDK can't supply. Verified against the OpenAPI spec.
export interface PoolOpenPortfolioItem {
  poolAddress: string;
  binStep: number;
  tokenXMint: string;
  tokenYMint: string;
  tokenX: string; // token X symbol
  tokenY: string; // token Y symbol
  poolPrice?: string | number | null;
  pnl?: string | number | null;
  unclaimedFees?: string | number | null;
  openPositionCount?: number;
  listPositions?: string[];
  [k: string]: unknown;
}

export interface GetOpenPortfolioResponse {
  pools: PoolOpenPortfolioItem[];
  totalPositions?: number;
  solPrice?: string | null;
  [k: string]: unknown;
}

// `/pools?query=` search result item (subset we consume). Token objects carry
// symbol/decimals; pool_config carries bin_step.
export interface PoolSearchItem {
  address: string;
  name: string;
  token_x: { address: string; symbol: string; decimals: number };
  token_y: { address: string; symbol: string; decimals: number };
  pool_config: { bin_step: number; base_fee_pct: number };
  tvl?: number;
  current_price?: number;
  apr?: number;
  volume?: Record<string, number>;
  [k: string]: unknown;
}

export interface PoolSearchResponse {
  total: number;
  data: PoolSearchItem[];
  [k: string]: unknown;
}

// One `/pools/{address}/ohlcv` candle.
export interface OhlcvCandle {
  timestamp: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export const meteoraApi = {
  pool: (address: string) => get<DataApiPool>(`/pools/${address}`),

  searchPools: (query: string, pageSize = 20) =>
    get<PoolSearchResponse>(`/pools`, {
      query,
      page_size: pageSize,
      sort_by: "tvl:desc",
    }),

  ohlcv: (address: string, timeframe = "1h", startTime?: number, endTime?: number) =>
    get<unknown>(`/pools/${address}/ohlcv`, {
      timeframe,
      ...(startTime != null ? { start_time: startTime } : {}),
      ...(endTime != null ? { end_time: endTime } : {}),
    }),

  // Chunked OHLCV: the data API caps each request at ~100 candles, so long
  // windows are fetched in ≤90-candle slices and concatenated (deduped,
  // ascending). Times are unix seconds.
  ohlcvRange: async (
    address: string,
    timeframe: string,
    startTime: number,
    endTime: number,
  ): Promise<OhlcvCandle[]> => {
    const TF_SEC: Record<string, number> = {
      "30m": 1800,
      "1h": 3600,
      "2h": 7200,
      "4h": 14400,
      "12h": 43200,
      "24h": 86400,
    };
    const step = (TF_SEC[timeframe] ?? 3600) * 90;
    const raw: OhlcvCandle[] = [];
    for (let from = startTime; from < endTime; from += step) {
      const res = (await get<{ data?: OhlcvCandle[] }>(`/pools/${address}/ohlcv`, {
        timeframe,
        start_time: from,
        end_time: Math.min(from + step, endTime),
      })) as { data?: OhlcvCandle[] };
      raw.push(...(res.data ?? []));
    }
    const seen = new Set<number>();
    return raw
      .filter((c) => (seen.has(c.timestamp) ? false : (seen.add(c.timestamp), true)))
      .sort((a, b) => a.timestamp - b.timestamp);
  },

  positionPnl: (
    poolAddress: string,
    user: string,
    opts?: { status?: "open" | "closed" | "all"; page?: number; page_size?: number },
  ) =>
    get<GetPoolPositionPnLResponse>(`/positions/${poolAddress}/pnl`, {
      user,
      status: opts?.status ?? "all",
      page: opts?.page ?? 1,
      page_size: opts?.page_size ?? 100,
    }),

  totalClaims: (wallet: string, poolAddress: string) =>
    get<WalletTotalClaims>(`/wallets/${wallet}/pools/${poolAddress}/total_claims`),

  portfolioOpen: (wallet: string) =>
    get<GetOpenPortfolioResponse>(`/portfolio/open`, { user: wallet, page_size: 50 }),

  portfolioTotal: (wallet: string) =>
    get<unknown>(`/portfolio/total`, { wallet }),
};
