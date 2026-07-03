import { NextResponse } from "next/server";
import { z } from "zod";
import { deleteRule, setRuleEnabled } from "@/lib/alerts";

export const dynamic = "force-dynamic";

const PatchBody = z.object({ enabled: z.boolean() });

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = PatchBody.parse(await req.json());
    const ok = setRuleEnabled(Number(id), body.enabled);
    if (!ok) return NextResponse.json({ error: "rule not found" }, { status: 404 });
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
    const ok = deleteRule(Number(id));
    if (!ok) return NextResponse.json({ error: "rule not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 400 },
    );
  }
}
