import { NextResponse, type NextRequest } from "next/server";
import { meteoraApi, type PositionPnLData } from "@/lib/meteora-api";
import { env } from "@/lib/env";
import { getWalletPublicKey } from "@/lib/solana";
import type { PositionPnL, PositionPnLResponse } from "@/lib/types";

export const dynamic = "force-dynamic";

// Per-position analytics (APR proxy + age) sourced from the Meteora data API.
// The on-chain SDK has no PnL/age, so this is a separate read path — see
// lib/meteora-api.ts. The upstream endpoint requires a `user` query param;
// resolve via the same wallet selector used by /api/positions.
export async function GET(req: NextRequest) {
  try {
    const sp = new URL(req.url).searchParams;
    const walletParam = sp.get("wallet") ?? undefined;
    const pool = sp.get("pool")?.trim() || env.POOL_ADDRESS;
    const user = getWalletPublicKey(walletParam).toBase58();
    const raw = await meteoraApi.positionPnl(pool, user);
    const list: PositionPnLData[] = Array.isArray(raw)
      ? (raw as PositionPnLData[])
      : (raw?.positions ?? []);

    const positions: PositionPnL[] = list.map((p) => ({
      positionAddress: p.positionAddress,
      createdAt: Number(p.createdAt),
      isClosed: Boolean(p.isClosed),
      pnlUsd: String(p.pnlUsd ?? "0"),
      pnlSol: p.pnlSol != null ? String(p.pnlSol) : null,
      pnlPctChange: String(p.pnlPctChange ?? "0"),
      pnlSolPctChange: p.pnlSolPctChange != null ? String(p.pnlSolPctChange) : null,
      feePerTvl24h: String(p.feePerTvl24h ?? "0"),
    }));

    return NextResponse.json({ positions } satisfies PositionPnLResponse);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
