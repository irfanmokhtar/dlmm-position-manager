import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";
import { addWatchedPool, listWatchedPools } from "@/lib/pools";
import { getDlmm } from "@/lib/dlmm";

export const dynamic = "force-dynamic";

const Body = z.object({
  address: z.string(),
  name: z.string().optional(),
});

export async function GET() {
  try {
    return NextResponse.json({ pools: listWatchedPools() });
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
    new PublicKey(body.address); // validates base58 up front
    await getDlmm(body.address); // throws if not a real DLMM pool
    addWatchedPool(body.address, body.name);
    return NextResponse.json({ ok: true, pools: listWatchedPools() });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 400 },
    );
  }
}
