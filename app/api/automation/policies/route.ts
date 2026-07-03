import { NextResponse } from "next/server";
import { z } from "zod";
import { createPolicy } from "@/lib/automation";
import { getWalletPublicKey } from "@/lib/solana";

export const dynamic = "force-dynamic";

const Strategy = z.enum(["Spot", "Curve", "BidAsk"]).optional();

const Body = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("auto_recenter"),
    params: z.object({ minutes: z.number().min(0), strategy: Strategy }),
    pool: z.string(),
    position: z.string(),
    wallet: z.string().optional(),
    maxActionsPerDay: z.number().int().positive().optional(),
    cooldownSec: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal("trailing_recenter"),
    params: z.object({ driftBins: z.number().int().positive(), strategy: Strategy }),
    pool: z.string(),
    position: z.string(),
    wallet: z.string().optional(),
    maxActionsPerDay: z.number().int().positive().optional(),
    cooldownSec: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal("auto_compound"),
    params: z.object({ usd: z.number().positive(), strategy: Strategy }),
    pool: z.string(),
    position: z.string(),
    wallet: z.string().optional(),
    maxActionsPerDay: z.number().int().positive().optional(),
    cooldownSec: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal("stop_loss"),
    params: z.object({
      price: z.number().positive(),
      direction: z.enum(["above", "below"]),
    }),
    pool: z.string(),
    position: z.string(),
    wallet: z.string().optional(),
    maxActionsPerDay: z.number().int().positive().optional(),
    cooldownSec: z.number().int().positive().optional(),
  }),
]);

export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    // Resolve + validate the wallet (throws on unknown; default when omitted).
    const wallet = getWalletPublicKey(body.wallet).toBase58();
    const policy = createPolicy({ ...body, wallet });
    return NextResponse.json({ policy });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 400 },
    );
  }
}
