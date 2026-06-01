// Liquidity distribution builders. Server-side (imports the SDK).
//
// Two paths:
//  - preset: map to StrategyType.{Spot,Curve,BidAsk} for addLiquidityByStrategy.
//  - custom blend: weighted sum of the per-bin bps of each base shape, renormalized
//    to 10000 bps per side, for addLiquidityByWeight.
//
// The blend's base shapes are derived from the SAME on-chain strategy math the
// Meteora app uses (toAmountsBothSideByStrategy → the linear-ramp BidAsk, the
// balanced Spot, the bell Curve), NOT the legacy calculate{Spot,BidAsk}Distribution
// helpers (whose BidAsk is an exponential 1/gaussian and renders as a curve).
import DLMM, {
  StrategyType,
  toAmountsBothSideByStrategy,
  type BinAndAmount,
  type Clock,
} from "@meteora-ag/dlmm";
import BN from "bn.js";

// Mint info, as carried on the DLMM instance (avoids a direct @solana/spl-token dep).
type Mint = DLMM["tokenX"]["mint"];

if (typeof window !== "undefined") {
  throw new Error("lib/strategies.ts must never be imported on the client");
}

export const BPS_TOTAL = 10000;

export type PresetKind = "Spot" | "Curve" | "BidAsk";

export const STRATEGY_TYPE: Record<PresetKind, StrategyType> = {
  Spot: StrategyType.Spot,
  Curve: StrategyType.Curve, // SDK "Curve" == normal/bell distribution
  BidAsk: StrategyType.BidAsk,
};

// Mix of the three base shapes; values are relative weights (need not sum to 1).
export interface BlendWeights {
  spot?: number;
  curve?: number;
  bidask?: number;
}

function range(min: number, max: number): number[] {
  const out: number[] = [];
  for (let b = min; b <= max; b++) out.push(b);
  return out;
}

// Largest-remainder rounding so the integer bps sum to exactly BPS_TOTAL.
function normalizeToBps(values: number[]): number[] {
  const total = values.reduce((a, b) => a + b, 0);
  if (total <= 0) return values.map(() => 0);
  const scaled = values.map((v) => (v / total) * BPS_TOTAL);
  const floored = scaled.map((v) => Math.floor(v));
  let remainder = BPS_TOTAL - floored.reduce((a, b) => a + b, 0);
  const byFrac = scaled
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; remainder > 0 && byFrac.length > 0; k++, remainder--) {
    floored[byFrac[k % byFrac.length].i]++;
  }
  return floored;
}

// Pool/epoch context needed to evaluate the on-chain strategy shapes.
export interface BlendContext {
  activeId: number;
  binStep: number;
  mintX: Mint;
  mintY: Mint;
  clock: Clock;
}

// Large reference amount used only to read out a strategy's *shape* (relative
// per-bin split). Stays well under Number.MAX_SAFE_INTEGER once divided across
// up to 70 bins, so the per-bin amounts survive Number() for normalization.
const SHAPE_REF = new BN(1_000_000_000_000); // 1e12

// Per-bin bps (per side) of a single on-chain strategy over [minBinId, maxBinId].
function strategyShapeBps(
  strategyType: StrategyType,
  ctx: BlendContext,
  minBinId: number,
  maxBinId: number,
): BinAndAmount[] {
  const amounts = toAmountsBothSideByStrategy(
    ctx.activeId,
    ctx.binStep,
    minBinId,
    maxBinId,
    SHAPE_REF, // amountX (ask side)
    SHAPE_REF, // amountY (bid side)
    new BN(0), // amountXInActiveBin
    new BN(0), // amountYInActiveBin
    strategyType,
    ctx.mintX,
    ctx.mintY,
    ctx.clock,
  );
  const byId = new Map(amounts.map((a) => [a.binId, a]));
  const ids = range(minBinId, maxBinId);
  const xRaw = ids.map((id) => Number(byId.get(id)?.amountX.toString() ?? "0"));
  const yRaw = ids.map((id) => Number(byId.get(id)?.amountY.toString() ?? "0"));
  const xBps = normalizeToBps(xRaw);
  const yBps = normalizeToBps(yRaw);
  return ids.map((binId, i) => ({
    binId,
    xAmountBpsOfTotal: new BN(xBps[i]),
    yAmountBpsOfTotal: new BN(yBps[i]),
  }));
}

/**
 * Build a custom per-bin distribution by blending the on-chain Spot / Curve /
 * BidAsk shapes (weighted sum, renormalized to 10000 bps per side). Because each
 * shape is the real strategy distribution, e.g. `spot + bidask` produces the same
 * slanted-line shape as depositing each strategy's share independently.
 * Returns BinAndAmount[] ready for addLiquidityByWeight.
 */
export function buildBlendedDistribution(
  ctx: BlendContext,
  minBinId: number,
  maxBinId: number,
  weights: BlendWeights,
): BinAndAmount[] {
  const binIds = range(minBinId, maxBinId);
  const w = {
    spot: Math.max(0, weights.spot ?? 0),
    curve: Math.max(0, weights.curve ?? 0),
    bidask: Math.max(0, weights.bidask ?? 0),
  };
  if (w.spot + w.curve + w.bidask === 0) {
    throw new Error("blend weights must not all be zero");
  }

  const shapes: { weight: number; dist: BinAndAmount[] }[] = [];
  if (w.spot > 0)
    shapes.push({ weight: w.spot, dist: strategyShapeBps(StrategyType.Spot, ctx, minBinId, maxBinId) });
  if (w.curve > 0)
    shapes.push({ weight: w.curve, dist: strategyShapeBps(StrategyType.Curve, ctx, minBinId, maxBinId) });
  if (w.bidask > 0)
    shapes.push({ weight: w.bidask, dist: strategyShapeBps(StrategyType.BidAsk, ctx, minBinId, maxBinId) });

  // accumulate weighted bps per bin per side
  const xAcc = new Array(binIds.length).fill(0);
  const yAcc = new Array(binIds.length).fill(0);
  for (const { weight, dist } of shapes) {
    const byId = new Map(dist.map((d) => [d.binId, d]));
    binIds.forEach((binId, idx) => {
      const d = byId.get(binId);
      if (!d) return;
      xAcc[idx] += weight * d.xAmountBpsOfTotal.toNumber();
      yAcc[idx] += weight * d.yAmountBpsOfTotal.toNumber();
    });
  }

  const xBps = normalizeToBps(xAcc);
  const yBps = normalizeToBps(yAcc);

  return binIds.map((binId, idx) => ({
    binId,
    xAmountBpsOfTotal: new BN(xBps[idx]),
    yAmountBpsOfTotal: new BN(yBps[idx]),
  }));
}

export function presetStrategy(
  kind: PresetKind,
  minBinId: number,
  maxBinId: number,
) {
  return { minBinId, maxBinId, strategyType: STRATEGY_TYPE[kind] };
}
