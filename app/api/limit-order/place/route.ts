import { NextResponse } from "next/server";
import { Keypair } from "@solana/web3.js";
import BN from "bn.js";
import { z } from "zod";
import { isSupportLimitOrder } from "@meteora-ag/dlmm";
import { getDlmm } from "@/lib/dlmm";
import { getWallet } from "@/lib/solana";
import { previewTransactions, sendTransactions } from "@/lib/tx";
import { toRaw } from "@/lib/amount";

export const dynamic = "force-dynamic";

const MAX_BINS = 50; // MAX_BIN_PER_LIMIT_ORDER

const Body = z.object({
  // ask side deposits tokenX (e.g. SOL) and fills to tokenY when price rises;
  // bid side deposits tokenY (e.g. USDC) and fills to tokenX when price falls.
  isAskSide: z.boolean(),
  // one entry per target bin; `amount` is a human decimal string in the
  // deposited token (tokenX for ask, tokenY for bid).
  bins: z
    .array(z.object({ id: z.number().int(), amount: z.string() }))
    .min(1)
    .max(MAX_BINS),
  // when set, bin ids are treated as offsets from the active bin at submit time.
  relativeBin: z
    .object({ activeId: z.number().int(), maxActiveBinSlippage: z.number().int().min(0) })
    .optional(),
  pool: z.string().optional(),
  wallet: z.string().optional(),
  dryRun: z.boolean().default(true),
});

export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    const dlmm = await getDlmm(body.pool);

    if (!isSupportLimitOrder(dlmm.lbPair)) {
      return NextResponse.json(
        { error: "This pool does not support limit orders." },
        { status: 400 },
      );
    }

    const wallet = getWallet(body.wallet);
    const owner = wallet.publicKey;

    // deposited token decimals depend on side
    const decimals = body.isAskSide ? dlmm.tokenX.mint.decimals : dlmm.tokenY.mint.decimals;
    const bins = body.bins.map((b) => ({ id: b.id, amount: toRaw(b.amount, decimals) }));

    if (bins.some((b) => b.amount.lte(new BN(0)))) {
      return NextResponse.json({ error: "Each bin amount must be > 0." }, { status: 400 });
    }

    // The limit-order account is a fresh keypair (like a new position) and must
    // co-sign the creation tx — pass it as an extra signer to preview/send.
    const limitOrder = Keypair.generate();

    const tx = await dlmm.placeLimitOrder({
      owner,
      payer: owner,
      sender: owner,
      limitOrder: limitOrder.publicKey,
      params: {
        isAskSide: body.isAskSide,
        bins,
        // IDL `option` → `RelativeBin | null`; pass null when omitted.
        relativeBin: body.relativeBin ?? null,
      },
    });

    // best-effort rent estimate for display
    let summary: Record<string, number> = { bins: bins.length };
    try {
      const q = await dlmm.quoteCreateLimitOrder({
        bins: body.bins.map((b) => ({ id: b.id })),
        relativeBin: body.relativeBin ? { activeId: body.relativeBin.activeId } : undefined,
      });
      summary = {
        bins: bins.length,
        rentLamports: q.limitOrderCost + q.binArrayCost + q.bitmapExtensionCost,
      };
    } catch {
      // quote is non-essential; skip if it throws
    }

    const limitOrderKey = limitOrder.publicKey.toBase58();

    if (body.dryRun) {
      const preview = await previewTransactions(tx, wallet, [limitOrder]);
      return NextResponse.json({ dryRun: true, summary, preview, limitOrder: limitOrderKey });
    }

    const results = await sendTransactions(tx, wallet, [limitOrder], {
      action: "limit-order.place",
    });
    const ok = results.every((r) => r.ok) && results.length > 0;
    return NextResponse.json({ dryRun: false, ok, summary, results, limitOrder: limitOrderKey });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
