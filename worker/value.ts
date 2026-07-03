// Position valuation shared by worker jobs. Mirrors the client-side math in
// PositionTable/WalletSummary (value in quote-token units, "USD" for a
// USDC-quoted pool).
import type { LbPosition } from "@meteora-ag/dlmm";
import type { PoolTickState } from "./types";

export function toUiNum(raw: string | number | { toString(): string }, decimals: number): number {
  return Number(raw.toString()) / 10 ** decimals;
}

export function positionValueQuote(state: PoolTickState, p: LbPosition): number {
  return (
    toUiNum(p.positionData.totalXAmount, state.dx) * state.activePrice +
    toUiNum(p.positionData.totalYAmount, state.dy)
  );
}

export function positionFeesQuote(state: PoolTickState, p: LbPosition): number {
  return (
    toUiNum(p.positionData.feeX, state.dx) * state.activePrice +
    toUiNum(p.positionData.feeY, state.dy)
  );
}
