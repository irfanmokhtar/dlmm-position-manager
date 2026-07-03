import { NextResponse } from "next/server";
import { z } from "zod";
import { runBacktest } from "@/lib/backtest";

export const dynamic = "force-dynamic";

const Body = z.object({
  pool: z.string(),
  days: z.number().int().min(1).max(90).default(30),
  widthBins: z.number().int().min(1).max(1400),
  strategy: z.enum(["Spot", "Curve", "BidAsk"]).default("Spot"),
  rebalance: z.enum(["none", "recenter"]).default("none"),
  capitalQuote: z.number().positive().default(1000),
});

// Pure computation on data-API history — no wallet, no RPC writes.
export async function POST(req: Request) {
  try {
    const config = Body.parse(await req.json());
    const result = await runBacktest(config);
    return NextResponse.json({ result });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 400 },
    );
  }
}
