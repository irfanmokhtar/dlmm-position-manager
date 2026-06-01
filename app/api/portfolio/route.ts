import { NextResponse } from "next/server";
import DLMM from "@meteora-ag/dlmm";
import { getConnection, getWalletPublicKey } from "@/lib/solana";
import { meteoraApi, type PoolOpenPortfolioItem } from "@/lib/meteora-api";
import { serialize } from "@/lib/serialize";

export const dynamic = "force-dynamic";

// Aggregate view powering the home dashboard: every pool the wallet holds an
// open position in, grouped by pool. On-chain positions are the spine; the
// Meteora data API is left-joined (by pool address) for token symbols + price,
// which the on-chain accounts don't carry.
export async function GET(req: Request) {
  try {
    const wallet = new URL(req.url).searchParams.get("wallet") ?? undefined;
    const owner = getWalletPublicKey(wallet);

    const byUser = await DLMM.getAllLbPairPositionsByUser(getConnection(), owner);

    // Best-effort enrichment — never block the dashboard on the data API.
    const meta = new Map<string, PoolOpenPortfolioItem>();
    try {
      const portfolio = await meteoraApi.portfolioOpen(owner.toBase58());
      for (const p of portfolio.pools ?? []) meta.set(p.poolAddress, p);
    } catch {
      // symbols fall back to mint prefixes, price to a binStep/activeId estimate
    }

    const pools = [...byUser.entries()].map(([poolAddress, info]) => {
      const m = meta.get(poolAddress);
      const binStep = info.lbPair.binStep;
      const activeId = info.lbPair.activeId;
      const decX = info.tokenX.mint.decimals;
      const decY = info.tokenY.mint.decimals;
      const xMint = info.lbPair.tokenXMint.toBase58();
      const yMint = info.lbPair.tokenYMint.toBase58();

      // pricePerToken (Y per X, human units). Prefer the data API's live price;
      // fall back to the geometric bin price adjusted for token decimals.
      const fallbackPrice =
        Math.pow(1 + binStep / 10000, activeId) * 10 ** (decX - decY);
      const pricePerToken =
        m?.poolPrice != null ? String(m.poolPrice) : String(fallbackPrice);

      return {
        pool: {
          address: poolAddress,
          binStep,
          tokenX: { mint: xMint, decimals: decX, symbol: m?.tokenX ?? xMint.slice(0, 4) },
          tokenY: { mint: yMint, decimals: decY, symbol: m?.tokenY ?? yMint.slice(0, 4) },
        },
        activeBinId: activeId,
        activeBin: { binId: activeId, price: pricePerToken, pricePerToken },
        positions: serialize(
          info.lbPairPositionsData.map((p) => ({
            publicKey: p.publicKey,
            lowerBinId: p.positionData.lowerBinId,
            upperBinId: p.positionData.upperBinId,
            totalXAmount: p.positionData.totalXAmount,
            totalYAmount: p.positionData.totalYAmount,
            feeX: p.positionData.feeX,
            feeY: p.positionData.feeY,
            rewardOne: p.positionData.rewardOne,
            rewardTwo: p.positionData.rewardTwo,
            binData: p.positionData.positionBinData,
          })),
        ),
      };
    });

    return NextResponse.json({ owner: owner.toBase58(), pools });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
