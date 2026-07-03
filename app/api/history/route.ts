import { NextResponse } from "next/server";
import { listTxLog } from "@/lib/txlog";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const limitRaw = Number(sp.get("limit") ?? 100);
    const entries = listTxLog({
      wallet: sp.get("wallet") ?? undefined,
      pool: sp.get("pool") ?? undefined,
      limit: Number.isFinite(limitRaw) ? limitRaw : 100,
    });
    return NextResponse.json({ entries });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
