import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";
import { getDlmm } from "@/lib/dlmm";
import { getWallet } from "@/lib/solana";
import { previewTransactions, sendTransactions } from "@/lib/tx";

export const dynamic = "force-dynamic";

const Body = z.object({
  limitOrder: z.string(),
  pool: z.string().optional(),
  wallet: z.string().optional(),
  dryRun: z.boolean().default(true),
});

// Closes a limit-order account once it has no remaining open bins, reclaiming
// rent to the owner. Cancel any non-empty bins first.
export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    const dlmm = await getDlmm(body.pool);
    const wallet = getWallet(body.wallet);
    const owner = wallet.publicKey;

    const tx = await dlmm.closeLimitOrderIfEmpty({
      limitOrder: new PublicKey(body.limitOrder),
      owner,
      rentReceiver: owner,
    });

    if (body.dryRun) {
      const preview = await previewTransactions(tx, wallet);
      return NextResponse.json({ dryRun: true, preview });
    }

    const results = await sendTransactions(tx, wallet, [], {
      action: "limit-order.close",
    });
    const ok = results.every((r) => r.ok) && results.length > 0;
    return NextResponse.json({ dryRun: false, ok, results });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
