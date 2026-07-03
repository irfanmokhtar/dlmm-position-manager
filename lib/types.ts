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
  // Pool addresses pinned via the watchlist (may have zero open positions).
  watchlist?: string[];
}

// One row from /api/pools/search (Meteora data API, TVL-sorted).
export interface PoolSearchResult {
  address: string;
  name: string;
  binStep: number;
  baseFeePct: number;
  tokenX: { mint: string; symbol: string; decimals: number };
  tokenY: { mint: string; symbol: string; decimals: number };
  tvl: number;
  price: number | null;
  volume24h: number;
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

// ── Transaction history ─────────────────────────────────────────────────────
// Client-safe mirror of lib/txlog.ts rows, served by GET /api/history.

export interface TxHistoryEntry {
  id: number;
  createdAt: number;
  wallet: string;
  pool: string | null;
  action: string;
  origin: "manual" | "automation";
  step: number;
  status: "confirmed" | "failed";
  signature: string | null;
  error: string | null;
}

export interface TxHistoryResponse {
  entries: TxHistoryEntry[];
}

// ── Alerts ──────────────────────────────────────────────────────────────────
// Client-safe mirrors of lib/alerts.ts shapes.

export type AlertKind = "price_cross" | "out_of_range" | "fees_above" | "value_drop";

export interface AlertRuleInfo {
  id: number;
  createdAt: number;
  wallet: string | null;
  pool: string;
  position: string | null;
  kind: AlertKind;
  params: Record<string, unknown>;
  enabled: boolean;
  cooldownSec: number;
  lastFiredAt: number | null;
}

export interface AlertEventInfo {
  id: number;
  ruleId: number | null;
  createdAt: number;
  pool: string | null;
  wallet: string | null;
  position: string | null;
  kind: string;
  message: string;
  value: string | null;
  delivered: boolean;
}

export interface AlertRulesResponse {
  rules: AlertRuleInfo[];
  telegramConfigured: boolean;
}

export interface AlertsResponse {
  alerts: AlertEventInfo[];
}

// ── Automation ──────────────────────────────────────────────────────────────
// Client-safe mirrors of lib/automation.ts shapes.

export type PolicyKind =
  | "auto_recenter"
  | "trailing_recenter"
  | "auto_compound"
  | "stop_loss";

export type PolicyMode = "paper" | "live" | "paused" | "disabled";

export interface PolicyInfo {
  id: number;
  createdAt: number;
  wallet: string;
  pool: string;
  position: string;
  kind: PolicyKind;
  params: Record<string, unknown>;
  mode: PolicyMode;
  maxActionsPerDay: number;
  cooldownSec: number;
  lastActionAt: number | null;
}

export interface AutomationActionInfo {
  id: number;
  policyId: number;
  createdAt: number;
  mode: "paper" | "live";
  decision: "executed" | "simulated" | "skipped";
  reason: string | null;
  trigger: Record<string, unknown> | null;
  result: {
    summary?: Record<string, unknown>;
    preview?: { ok: boolean; error?: string };
    steps?: { ok: boolean; signature?: string; error?: string }[];
  } | null;
  status: "pending" | "done" | "failed" | "needs_review";
  error: string | null;
}

export interface AutomationResponse {
  killSwitch: boolean;
  heartbeat: { ts: number; tickCount: number; intervalMs: number } | null;
  policies: PolicyInfo[];
  actions: AutomationActionInfo[];
}

// ── Snapshots / performance ─────────────────────────────────────────────────
// One worker-written snapshot of a position (GET /api/position/history).

export interface SnapshotInfo {
  at: number;
  activeBin: number | null;
  lowerBin: number | null;
  upperBin: number | null;
  price: number | null;
  valueQuote: number | null;
  amountX: string | null;
  amountY: string | null;
  feeValueQuote: number | null;
}

export interface SnapshotsResponse {
  snapshots: SnapshotInfo[];
}

// raw amount string -> human number using token decimals
export function toUi(raw: string | number, decimals: number): number {
  return Number(raw) / 10 ** decimals;
}
