import { NextResponse } from "next/server";
import { kvGet } from "@/lib/db";

export const dynamic = "force-dynamic";

// Worker liveness for the UI badge. "stale" = no heartbeat within 2 intervals.
export async function GET() {
  try {
    const raw = kvGet("worker.heartbeat");
    if (!raw) return NextResponse.json({ status: "off" });
    const hb = JSON.parse(raw) as { ts: number; tickCount: number; intervalMs: number };
    const age = Date.now() - hb.ts;
    const status = age <= hb.intervalMs * 2 ? "ok" : "stale";
    return NextResponse.json({ status, ...hb, ageMs: age });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
