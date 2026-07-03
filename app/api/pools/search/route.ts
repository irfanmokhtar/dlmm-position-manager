import { NextResponse } from "next/server";
import { meteoraApi } from "@/lib/meteora-api";

export const dynamic = "force-dynamic";

// Pool discovery backed by the Meteora data API (sorted by TVL).
export async function GET(req: Request) {
  try {
    const q = new URL(req.url).searchParams.get("q")?.trim();
    if (!q) return NextResponse.json({ results: [] });
    const res = await meteoraApi.searchPools(q, 20);
    return NextResponse.json({
      results: res.data.map((p) => ({
        address: p.address,
        name: p.name,
        binStep: p.pool_config.bin_step,
        baseFeePct: p.pool_config.base_fee_pct,
        tokenX: { mint: p.token_x.address, symbol: p.token_x.symbol, decimals: p.token_x.decimals },
        tokenY: { mint: p.token_y.address, symbol: p.token_y.symbol, decimals: p.token_y.decimals },
        tvl: p.tvl ?? 0,
        price: p.current_price ?? null,
        volume24h: p.volume?.["24h"] ?? 0,
      })),
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
