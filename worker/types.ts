// Shared shapes for worker jobs. Server-side only — jobs receive live SDK
// objects (BN/PublicKey), not serialized API responses. Note: no DLMM instance
// here; jobs that execute transactions (automation) call getDlmm(pool) lazily.
import type { LbPosition } from "@meteora-ag/dlmm";

export interface WalletPositions {
  wallet: string; // base58 pubkey
  positions: LbPosition[];
}

export interface PoolTickState {
  pool: string; // base58 pool address
  activeBinId: number;
  activePrice: number; // tokenY per tokenX, human units (pricePerToken)
  dx: number; // tokenX decimals
  dy: number; // tokenY decimals
  byWallet: WalletPositions[];
}

export interface TickContext {
  at: number; // Date.now() at tick start
  pools: PoolTickState[];
}

export interface Job {
  name: string;
  run(ctx: TickContext): Promise<void>;
}
