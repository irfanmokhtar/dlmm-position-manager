import { NextResponse } from "next/server";
import { z } from "zod";
import { deletePolicy, updatePolicy } from "@/lib/automation";

export const dynamic = "force-dynamic";

const PatchBody = z.object({
  mode: z.enum(["paper", "live", "paused", "disabled"]).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = PatchBody.parse(await req.json());
    const ok = updatePolicy(Number(id), body);
    if (!ok) return NextResponse.json({ error: "policy not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 400 },
    );
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const ok = deletePolicy(Number(id));
    if (!ok) return NextResponse.json({ error: "policy not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 400 },
    );
  }
}
