import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";
import { getDlmm } from "@/lib/dlmm";
import { getWallet } from "@/lib/solana";
import { previewTransactions, sendTransactions } from "@/lib/tx";

export const dynamic = "force-dynamic";

const Body = z.object({
  limitOrderPubkey: z.string(),
  // bin ids to cancel from the order; filled proceeds are withdrawn to the owner.
  binIds: z.array(z.number().int()).min(1),
  pool: z.string().optional(),
  wallet: z.string().optional(),
  dryRun: z.boolean().default(true),
});

export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    const dlmm = await getDlmm(body.pool);
    const wallet = getWallet(body.wallet);
    const owner = wallet.publicKey;

    const tx = await dlmm.cancelLimitOrder({
      limitOrderPubkey: new PublicKey(body.limitOrderPubkey),
      owner,
      rentReceiver: owner,
      binIds: body.binIds,
    });

    const summary = { bins: body.binIds.length };

    if (body.dryRun) {
      const preview = await previewTransactions(tx, wallet);
      return NextResponse.json({ dryRun: true, summary, preview });
    }

    const results = await sendTransactions(tx, wallet, [], {
      action: "limit-order.cancel",
    });
    const ok = results.every((r) => r.ok) && results.length > 0;
    return NextResponse.json({ dryRun: false, ok, summary, results });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
