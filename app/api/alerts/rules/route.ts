import { NextResponse } from "next/server";
import { z } from "zod";
import { createRule, listRules } from "@/lib/alerts";
import { telegramConfigured } from "@/lib/telegram";

export const dynamic = "force-dynamic";

const Params = z.record(z.string(), z.union([z.string(), z.number()]));

const Body = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("price_cross"),
    params: z.object({ price: z.number().positive(), direction: z.enum(["above", "below"]) }),
    wallet: z.string().optional(),
    pool: z.string(),
    position: z.string().optional(),
    cooldownSec: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal("out_of_range"),
    params: z.object({ minutes: z.number().min(0) }),
    wallet: z.string().optional(),
    pool: z.string(),
    position: z.string().optional(),
    cooldownSec: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal("fees_above"),
    params: z.object({ usd: z.number().positive() }),
    wallet: z.string().optional(),
    pool: z.string(),
    position: z.string().optional(),
    cooldownSec: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal("value_drop"),
    params: z.object({ pct: z.number().positive().max(100) }),
    wallet: z.string().optional(),
    pool: z.string(),
    position: z.string().optional(),
    cooldownSec: z.number().int().positive().optional(),
  }),
]);

export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    return NextResponse.json({
      rules: listRules(sp.get("wallet") ?? undefined),
      telegramConfigured: telegramConfigured(),
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}

export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    Params.parse(body.params);
    const rule = createRule(body);
    return NextResponse.json({ rule });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 400 },
    );
  }
}
