import { NextResponse } from "next/server";
import { z } from "zod";
import { killSwitchOn, setKillSwitch } from "@/lib/automation";

export const dynamic = "force-dynamic";

const Body = z.object({ on: z.boolean() });

export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    setKillSwitch(body.on);
    return NextResponse.json({ killSwitch: killSwitchOn() });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 400 },
    );
  }
}
