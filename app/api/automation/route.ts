import { NextResponse } from "next/server";
import { killSwitchOn, listActions, listPolicies } from "@/lib/automation";
import { kvGet } from "@/lib/db";

export const dynamic = "force-dynamic";

// Automation dashboard state: policies, recent actions, kill switch, worker
// heartbeat — one call for the whole panel.
export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const wallet = sp.get("wallet") ?? undefined;
    const position = sp.get("position") ?? undefined;
    const heartbeatRaw = kvGet("worker.heartbeat");
    return NextResponse.json({
      killSwitch: killSwitchOn(),
      heartbeat: heartbeatRaw ? JSON.parse(heartbeatRaw) : null,
      policies: listPolicies({ wallet, position }),
      actions: listActions({ limit: 50 }),
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
