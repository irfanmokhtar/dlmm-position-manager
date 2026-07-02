import { NextResponse } from "next/server";
import { isSupportLimitOrder } from "@meteora-ag/dlmm";
import { getDlmm } from "@/lib/dlmm";
import { meteoraApi } from "@/lib/meteora-api";
import { serialize } from "@/lib/serialize";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

const BINS_EACH_SIDE = 34; // ~ one bin array window for the chart

export async function GET(req: Request) {
  try {
    const poolParam = new URL(req.url).searchParams.get("pool")?.trim() || env.POOL_ADDRESS;
    const dlmm = await getDlmm(poolParam);
    const [activeBin, feeInfo, around] = await Promise.all([
      dlmm.getActiveBin(),
      Promise.resolve(dlmm.getFeeInfo()),
      dlmm.getBinsAroundActiveBin(BINS_EACH_SIDE, BINS_EACH_SIDE),
    ]);

    let dynamicFee = "0";
    try {
      dynamicFee = dlmm.getDynamicFee().toString();
    } catch {
      // dynamic fee depends on oracle state; ignore if unavailable
    }

    // best-effort TVL/price from the data API
    let datapi: { name?: string; [k: string]: unknown } | null = null;
    try {
      datapi = await meteoraApi.pool(poolParam);
    } catch {
      datapi = null;
    }

    // Token symbols aren't on-chain; derive from the data API pool name
    // ("SOL-USDC" / "SOL-USDC 0.2%"), falling back to the mint prefix.
    const xMint = dlmm.lbPair.tokenXMint.toBase58();
    const yMint = dlmm.lbPair.tokenYMint.toBase58();
    const nameParts = (datapi?.name ?? "").split(/\s+/)[0]?.split(/[-/]/) ?? [];
    const symX = nameParts[0] || xMint.slice(0, 4);
    const symY = nameParts[1] || yMint.slice(0, 4);

    return NextResponse.json({
      pool: {
        address: poolParam,
        binStep: dlmm.lbPair.binStep,
        tokenX: {
          mint: xMint,
          decimals: dlmm.tokenX.mint.decimals,
          symbol: symX,
        },
        tokenY: {
          mint: yMint,
          decimals: dlmm.tokenY.mint.decimals,
          symbol: symY,
        },
        supportsLimitOrder: isSupportLimitOrder(dlmm.lbPair),
      },
      activeBin: {
        binId: activeBin.binId,
        price: activeBin.price,
        pricePerToken: activeBin.pricePerToken,
      },
      fees: {
        base: feeInfo.baseFeeRatePercentage.toString(),
        max: feeInfo.maxFeeRatePercentage.toString(),
        protocol: feeInfo.protocolFeePercentage.toString(),
        dynamic: dynamicFee,
      },
      bins: serialize(around.bins),
      datapi,
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
