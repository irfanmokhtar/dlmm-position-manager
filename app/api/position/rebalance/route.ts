import { NextResponse } from "next/server";
import { PublicKey, SYSVAR_CLOCK_PUBKEY, Transaction } from "@solana/web3.js";
import BN from "bn.js";
import { z } from "zod";
import {
  binIdToBinArrayIndex,
  buildLiquidityStrategyParameters,
  ClockLayout,
  getLiquidityStrategyParameterBuilder,
  type RebalanceWithDeposit,
  type RebalanceWithWithdraw,
} from "@meteora-ag/dlmm";
import { getDlmm } from "@/lib/dlmm";
import { getConnection, getWallet } from "@/lib/solana";
import { instructionsToTxs, previewTransactions, sendTransactions } from "@/lib/tx";
import { buildBlendedDistribution, STRATEGY_TYPE } from "@/lib/strategies";
import { toRaw } from "@/lib/amount";
import { ProjectionBuilder } from "@/lib/projection";
import { binIdToPrice } from "@/lib/binmath";
import type { ProjectedBin } from "@/lib/types";

export const dynamic = "force-dynamic";

// New "rebalance" = pick a bin range, reshape the liquidity sitting in those bins
// into a new distribution. Distinct from /api/position/recenter (which always
// recenters on the active bin via the SDK's balanced-strategy helper).
//
// Two engines:
//  - preset (Spot/Curve/BidAsk): one atomic RebalanceLiquidity ix via the generic
//    simulateRebalancePosition(deposits[], withdraws[]) — no token round-trip.
//  - blend: arbitrary per-bin weights can't be expressed as one parametric
//    LiquidityStrategyParameters, so fall back to removeLiquidity + addLiquidityByWeight
//    (≤70 bins, mirroring the add panel's blend rule).
const Body = z.object({
  positionPubKey: z.string(),
  fromBinId: z.number().int(),
  toBinId: z.number().int(),
  // single bps over the selected range (10000 = withdraw 100% of liquidity there)
  withdrawBps: z.number().int().min(1).max(10000).default(10000),
  topUpX: z.string().default("0"), // extra token X to fold into the reshape (human)
  topUpY: z.string().default("0"), // extra token Y (human)
  maxActiveBinSlippage: z.number().int().min(0).default(5),
  slippage: z.number().optional(),
  pool: z.string().optional(),
  wallet: z.string().optional(),
  dryRun: z.boolean().default(true),
  shape: z.discriminatedUnion("type", [
    z.object({ type: z.literal("preset"), kind: z.enum(["Spot", "Curve", "BidAsk"]) }),
    z.object({
      type: z.literal("blend"),
      weights: z.object({
        spot: z.number().min(0).default(0),
        curve: z.number().min(0).default(0),
        bidask: z.number().min(0).default(0),
      }),
    }),
  ]),
});

export async function POST(req: Request) {
  try {
    const body = Body.parse(await req.json());
    if (body.fromBinId > body.toBinId) {
      return NextResponse.json({ error: "fromBinId > toBinId" }, { status: 400 });
    }

    const dlmm = await getDlmm(body.pool);
    const wallet = getWallet(body.wallet);
    const owner = wallet.publicKey;
    const position = new PublicKey(body.positionPubKey);
    const dx = dlmm.tokenX.mint.decimals;
    const dy = dlmm.tokenY.mint.decimals;
    const activeId = (await dlmm.getActiveBin()).binId;
    const binStep = dlmm.lbPair.binStep;

    const { positionData } = await dlmm.getPosition(position);

    // Estimated tokens freed by withdrawing `withdrawBps` over the selected range,
    // summed from the position's current per-bin holdings (+ optional wallet top-up).
    let sumX = new BN(0);
    let sumY = new BN(0);
    for (const b of positionData.positionBinData) {
      if (b.binId < body.fromBinId || b.binId > body.toBinId) continue;
      sumX = sumX.add(new BN(b.positionXAmount));
      sumY = sumY.add(new BN(b.positionYAmount));
    }
    const wBps = new BN(body.withdrawBps);
    const amountX = sumX.mul(wBps).div(new BN(10000)).add(toRaw(body.topUpX, dx));
    const amountY = sumY.mul(wBps).div(new BN(10000)).add(toRaw(body.topUpY, dy));

    const withdraws: RebalanceWithWithdraw[] = [
      { minBinId: new BN(body.fromBinId), maxBinId: new BN(body.toBinId), bps: wBps },
    ];

    let txs: Transaction[];
    let summary: Record<string, number>;
    let projected: ProjectedBin[] | undefined;

    if (body.shape.type === "preset") {
      // ── Efficient single-instruction path ──
      const favorXInActiveBin = !amountX.isZero();
      const minDeltaId = body.fromBinId - activeId;
      const maxDeltaId = body.toBinId - activeId;
      const lsp = buildLiquidityStrategyParameters(
        amountX,
        amountY,
        new BN(minDeltaId),
        new BN(maxDeltaId),
        new BN(binStep),
        favorXInActiveBin,
        new BN(activeId),
        getLiquidityStrategyParameterBuilder(STRATEGY_TYPE[body.shape.kind]),
      );
      const deposits: RebalanceWithDeposit[] = [
        {
          minDeltaId: new BN(minDeltaId),
          maxDeltaId: new BN(maxDeltaId),
          x0: lsp.x0,
          y0: lsp.y0,
          deltaX: lsp.deltaX,
          deltaY: lsp.deltaY,
          favorXInActiveBin,
        },
      ];

      const sim = await dlmm.simulateRebalancePosition(
        position,
        positionData,
        false, // shouldClaimFee
        false, // shouldClaimReward
        deposits,
        withdraws,
      );
      const { initBinArrayInstructions, rebalancePositionInstruction } =
        await dlmm.rebalancePosition(sim, new BN(body.maxActiveBinSlippage), owner, body.slippage);

      // rebalancePositionInstruction is one atomic tx's worth:
      // [setCU, createATA…, wrapSOL…, rebalanceLiquidity, unwrapSOL] with exactly
      // one rebalanceLiquidity ix. Must NOT be chunked — splitting separates the
      // create-ATA / wrap-SOL prefix from the rebalance ix (3012) and the unwrap.
      txs = instructionsToTxs([
        { ixs: initBinArrayInstructions, perTx: 8 },
        { ixs: rebalancePositionInstruction, perTx: Math.max(rebalancePositionInstruction.length, 1) },
      ]);
      summary = {
        initBinArrayIxs: initBinArrayInstructions.length,
        rebalanceIxs: rebalancePositionInstruction.length,
        txCount: txs.length,
      };
      // Post-reshape per-bin state is exactly the rebalance sim's result.
      if (body.dryRun) {
        projected = sim.rebalancePosition.rebalancePositionBinData.map((b) => ({
          binId: b.binId,
          pricePerToken: b.pricePerToken,
          xAmount: b.amountX.toString(),
          yAmount: b.amountY.toString(),
        }));
      }
    } else {
      // ── Blend fallback: remove + add-by-weight (≤70 bins) ──
      const binCount = body.toBinId - body.fromBinId + 1;
      if (binCount > 70) {
        return NextResponse.json(
          { error: "Custom blend is limited to 70 bins. Pick a preset (Spot/Curve/BidAsk) for wider ranges." },
          { status: 400 },
        );
      }

      const removeTxsRaw = await dlmm.removeLiquidity({
        user: owner,
        position,
        fromBinId: body.fromBinId,
        toBinId: body.toBinId,
        bps: wBps,
        shouldClaimAndClose: false,
      });
      const removeTxs = Array.isArray(removeTxsRaw) ? removeTxsRaw : [removeTxsRaw];

      // Blend shapes are evaluated from the on-chain strategy math (needs the
      // epoch clock for transfer-fee accounting + token mints).
      const clockInfo = await getConnection().getAccountInfo(SYSVAR_CLOCK_PUBKEY);
      if (!clockInfo) {
        return NextResponse.json({ error: "failed to fetch clock sysvar" }, { status: 502 });
      }
      const clock = ClockLayout.decode(clockInfo.data);
      const xYAmountDistribution = buildBlendedDistribution(
        { activeId, binStep, mintX: dlmm.tokenX.mint, mintY: dlmm.tokenY.mint, clock },
        body.fromBinId,
        body.toBinId,
        body.shape.weights,
      );

      // A range spanning >2 bin arrays must use addLiquidityByWeight2 (the legacy
      // method derives only two bin-array accounts → NonContinuousBinArrays).
      const loArr = binIdToBinArrayIndex(new BN(body.fromBinId));
      const hiArr = binIdToBinArrayIndex(new BN(body.toBinId));
      const wide = hiArr.sub(loArr).abs().gten(2);
      const addArgs = {
        positionPubKey: position,
        totalXAmount: amountX,
        totalYAmount: amountY,
        xYAmountDistribution,
        user: owner,
        slippage: body.slippage,
      };
      const addTxsRaw = wide
        ? await dlmm.addLiquidityByWeight2(addArgs)
        : await dlmm.addLiquidityByWeight(addArgs);
      const addTxs = Array.isArray(addTxsRaw) ? addTxsRaw : [addTxsRaw];

      txs = [...removeTxs, ...addTxs];
      summary = { removeTxs: removeTxs.length, addTxs: addTxs.length, txCount: txs.length };
      // Projected = existing holdings scaled down by the withdraw bps over the
      // range, then the re-added blend deposit folded back in per bin.
      if (body.dryRun) {
        const keep = new BN(10000).sub(wBps);
        const proj = new ProjectionBuilder();
        for (const bin of positionData.positionBinData) {
          const inRange = bin.binId >= body.fromBinId && bin.binId <= body.toBinId;
          const x = new BN(bin.positionXAmount || "0");
          const y = new BN(bin.positionYAmount || "0");
          proj.add(
            bin.binId,
            bin.pricePerToken,
            inRange ? x.mul(keep).div(new BN(10000)) : x,
            inRange ? y.mul(keep).div(new BN(10000)) : y,
          );
        }
        const activePrice = Number((await dlmm.getActiveBin()).pricePerToken);
        for (const d of xYAmountDistribution) {
          const dxAmt = amountX.mul(d.xAmountBpsOfTotal).div(new BN(10000));
          const dyAmt = amountY.mul(d.yAmountBpsOfTotal).div(new BN(10000));
          proj.add(d.binId, String(binIdToPrice(d.binId, activeId, activePrice, binStep)), dxAmt, dyAmt);
        }
        projected = proj.build();
      }
    }

    if (txs.length === 0) {
      return NextResponse.json({ dryRun: body.dryRun, ok: true, note: "Nothing to rebalance." });
    }

    if (body.dryRun) {
      const preview = await previewTransactions(txs, wallet);
      return NextResponse.json({ dryRun: true, summary, preview, projected });
    }

    const results = await sendTransactions(txs, wallet, [], {
      action: "position.rebalance",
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
