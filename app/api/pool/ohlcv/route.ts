import { NextResponse } from "next/server";
import { meteoraApi } from "@/lib/meteora-api";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

const TIMEFRAMES = new Set(["30m", "1h", "2h", "4h", "12h", "24h"]);

// Pool price candles for the position-page chart (Meteora data API, chunked).
export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const pool = sp.get("pool") ?? env.POOL_ADDRESS;
    const timeframe = sp.get("timeframe") ?? "1h";
    if (!TIMEFRAMES.has(timeframe)) {
      return NextResponse.json({ error: `timeframe must be one of ${[...TIMEFRAMES].join(", ")}` }, { status: 400 });
    }
    const days = Math.min(Math.max(Number(sp.get("days") ?? 7), 1), 90);
    const end = Math.floor(Date.now() / 1000);
    const candles = await meteoraApi.ohlcvRange(pool, timeframe, end - days * 86400, end);
    return NextResponse.json({ candles });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
