import { NextResponse } from "next/server";
import { removeWatchedPool } from "@/lib/pools";

export const dynamic = "force-dynamic";

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ address: string }> },
) {
  try {
    const { address } = await params;
    const ok = removeWatchedPool(address);
    if (!ok) return NextResponse.json({ error: "pool not in watchlist" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 400 },
    );
  }
}
