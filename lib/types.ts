// Client-safe shapes for API responses. No SDK imports here.

export interface TokenInfo {
  mint: string;
  decimals: number;
  symbol: string;
}

export interface BinData {
  binId: number;
  xAmount: string;
  yAmount: string;
  supply: string;
  price: string;
  pricePerToken: string;
  version: number;
}

export interface PoolResponse {
  pool: {
    address: string;
    binStep: number;
    tokenX: TokenInfo;
    tokenY: TokenInfo;
    // Whether this LB pair supports native limit orders (gates the UI).
    supportsLimitOrder: boolean;
  };
  activeBin: { binId: number; price: string; pricePerToken: string };
  fees: { base: string; max: string; protocol: string; dynamic: string };
  bins: BinData[];
  datapi: { current_price?: number; liquidity?: number; name?: string } | null;
}

export interface PositionBin {
  binId: number;
  price: string;
  pricePerToken: string;
  positionXAmount: string;
  positionYAmount: string;
}

// Projected per-bin state of a position AFTER a previewed (dry-run) action.
// xAmount/yAmount are raw base units (same convention as PositionBin's
// positionXAmount/positionYAmount) so the chart can reuse toUi().
export interface ProjectedBin {
  binId: number;
  pricePerToken: string;
  xAmount: string;
  yAmount: string;
}

export interface PositionInfo {
  publicKey: string;
  lowerBinId: number;
  upperBinId: number;
  totalXAmount: string;
  totalYAmount: string;
  feeX: string;
  feeY: string;
  rewardOne: string;
  rewardTwo: string;
  binData: PositionBin[];
}

export interface PositionsResponse {
  owner: string;
  activeBinId: number;
  positions: PositionInfo[];
}

// One pool the active wallet holds open positions in, as returned by
// /api/portfolio. Carries enough to render a pool group on the home dashboard;
// full bins/fees are fetched per-pool via /api/pool?pool= when a panel needs them.
export interface PoolGroup {
  pool: {
    address: string;
    binStep: number;
    tokenX: TokenInfo;
    tokenY: TokenInfo;
  };
  activeBinId: number;
  activeBin: { binId: number; price: string; pricePerToken: string };
  positions: PositionInfo[];
}

export interface PortfolioResponse {
  owner: string;
  pools: PoolGroup[];
}

// Per-position PnL/analytics from the Meteora data API (client-safe subset).
export interface PositionPnL {
  positionAddress: string;
  createdAt: number; // unix seconds when the position was opened
  isClosed: boolean;
  pnlUsd: string;
  pnlSol: string | null;
  pnlPctChange: string;
  pnlSolPctChange: string | null;
  feePerTvl24h: string; // fee earned / TVL over a rolling 24h window
}

export interface PositionPnLResponse {
  positions: PositionPnL[];
}

// Lifetime claimed fees + LM rewards for the active wallet in this pool.
// Sourced from Meteora data API `/wallets/{w}/pools/{p}/total_claims`.
export interface WalletTotalClaimsResponse {
  totalClaimsUsd: string;
  totalClaimsSol: string;
  feeClaimCount: number;
  rewardClaimCount: number;
  lastFeeClaimTime?: string | null;
  lastRewardClaimTime?: string | null;
}

// Active wallet's available (uninvested) balances for the active pool's two
// tokens, raw base units as strings. `x`/`y` track the pool's tokenX/tokenY.
export interface WalletBalanceResponse {
  x: string;
  y: string;
}

// ── Limit orders ────────────────────────────────────────────────────────────
// Client-safe mirror of the SDK's ParsedLimitOrder (BN/PublicKey serialized to
// strings). A limit order is a standalone account (per user + pool, not tied to
// a position) holding up to 50 single-bin one-sided deposits.

// LimitOrderStatus from the SDK: 0 NotFilled · 1 PartialFilled · 2 Fulfilled.
export const LIMIT_ORDER_STATUS = ["Not filled", "Partial", "Filled"] as const;

export interface LimitOrderBin {
  binId: number;
  empty: boolean;
  isAskSide: boolean;
  depositAmountX: string;
  depositAmountY: string;
  unfilledAmountX: string;
  unfilledAmountY: string;
  filledAmountX: string;
  filledAmountY: string;
  feeAmountX: string;
  feeAmountY: string;
  status: number;
}

export interface LimitOrderInfo {
  publicKey: string;
  totalDepositAmountX: string;
  totalDepositAmountY: string;
  totalUnfilledAmountX: string;
  totalUnfilledAmountY: string;
  totalFilledAmountX: string;
  totalFilledAmountY: string;
  totalFeeAmountX: string;
  totalFeeAmountY: string;
  bins: LimitOrderBin[];
}

export interface LimitOrdersResponse {
  owner: string;
  orders: LimitOrderInfo[];
}

// raw amount string -> human number using token decimals
export function toUi(raw: string | number, decimals: number): number {
  return Number(raw) / 10 ** decimals;
}
