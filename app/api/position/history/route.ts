import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

// Snapshot series for one position (written by the worker's snapshots job).
export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const position = sp.get("position");
    if (!position) {
      return NextResponse.json({ error: "position is required" }, { status: 400 });
    }
    const limitRaw = Number(sp.get("limit") ?? 2000);
    const rows = getDb()
      .prepare(
        `SELECT created_at, active_bin, lower_bin, upper_bin, price, value_quote,
                amount_x, amount_y, fee_value_quote
         FROM snapshots WHERE position = ? ORDER BY id ASC LIMIT ?`,
      )
      .all(position, Number.isFinite(limitRaw) ? Math.min(limitRaw, 10000) : 2000) as {
      created_at: number;
      active_bin: number | null;
      lower_bin: number | null;
      upper_bin: number | null;
      price: number | null;
      value_quote: number | null;
      amount_x: string | null;
      amount_y: string | null;
      fee_value_quote: number | null;
    }[];
    return NextResponse.json({
      snapshots: rows.map((r) => ({
        at: r.created_at,
        activeBin: r.active_bin,
        lowerBin: r.lower_bin,
        upperBin: r.upper_bin,
        price: r.price,
        valueQuote: r.value_quote,
        amountX: r.amount_x,
        amountY: r.amount_y,
        feeValueQuote: r.fee_value_quote,
      })),
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
