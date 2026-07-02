import { NextResponse } from "next/server";
import { getDlmm } from "@/lib/dlmm";
import { getWalletPublicKey } from "@/lib/solana";
import type { LimitOrderInfo } from "@/lib/types";

export const dynamic = "force-dynamic";

// GET ?pool=&wallet= — the active wallet's open limit orders for the pool.
// A limit order is a standalone account (per user + pool), so it's listed here
// rather than under /api/positions. All amount fields are already strings from
// the SDK's parsed view; status is the LimitOrderStatus enum (number).
export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const pool = sp.get("pool") ?? undefined;
    const dlmm = await getDlmm(pool);
    const wallet = sp.get("wallet") ?? undefined;
    const owner = getWalletPublicKey(wallet);

    const raw = await dlmm.getLimitOrderByUserAndLbPair(owner);
    const orders: LimitOrderInfo[] = raw.map((o) => {
      const d = o.limitOrderData;
      return {
        publicKey: o.publicKey.toBase58(),
        totalDepositAmountX: d.totalDepositAmountX,
        totalDepositAmountY: d.totalDepositAmountY,
        totalUnfilledAmountX: d.totalUnfilledAmountX,
        totalUnfilledAmountY: d.totalUnfilledAmountY,
        totalFilledAmountX: d.totalFilledAmountX,
        totalFilledAmountY: d.totalFilledAmountY,
        totalFeeAmountX: d.totalFeeAmountX,
        totalFeeAmountY: d.totalFeeAmountY,
        bins: d.limitOrderBinData.map((b) => ({
          binId: b.binId,
          empty: b.empty,
          isAskSide: b.isAskSide,
          depositAmountX: b.depositAmountX,
          depositAmountY: b.depositAmountY,
          unfilledAmountX: b.unfilledAmountX,
          unfilledAmountY: b.unfilledAmountY,
          filledAmountX: b.filledAmountX,
          filledAmountY: b.filledAmountY,
          feeAmountX: b.feeAmountX,
          feeAmountY: b.feeAmountY,
          status: b.status,
        })),
      };
    });

    return NextResponse.json({ owner: owner.toBase58(), orders });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
