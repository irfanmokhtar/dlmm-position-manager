import { NextResponse } from "next/server";
import { listAlerts } from "@/lib/alerts";

export const dynamic = "force-dynamic";

// Alert firing history (rules live under /api/alerts/rules).
export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const limitRaw = Number(sp.get("limit") ?? 100);
    const alerts = listAlerts({
      wallet: sp.get("wallet") ?? undefined,
      limit: Number.isFinite(limitRaw) ? limitRaw : 100,
    });
    return NextResponse.json({ alerts });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
