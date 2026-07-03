import { NextResponse } from "next/server";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, Transaction } from "@solana/web3.js";
import BN from "bn.js";
import { z } from "zod";
import {
  binIdToBinArrayIndex,
  buildLiquidityStrategyParameters,
  chunkDepositWithRebalanceEndpoint,
  ClockLayout,
  getLiquidityStrategyParameterBuilder,
  toAmountsBothSideByStrategy,
} from "@meteora-ag/dlmm";
import { getDlmm } from "@/lib/dlmm";
import { getConnection, getWallet } from "@/lib/solana";
import { previewTransactions, sendTransactions } from "@/lib/tx";
import { buildBlendedDistribution, presetStrategy, STRATEGY_TYPE } from "@/lib/strategies";
import { toRaw } from "@/lib/amount";
import { ProjectionBuilder } from "@/lib/projection";
import { binIdToPrice } from "@/lib/binmath";
import { MAX_POSITION_BINS } from "@/lib/constants";

export const dynamic = "force-dynamic";

const Body = z.object({
  positionPubKey: z.string().optional(), // omit -> create a new position
  minBinId: z.number().int(),
  maxBinId: z.number().int(),
  xAmount: z.string().default("0"), // human units (SOL)
  yAmount: z.string().default("0"), // human units (USDC)
  slippage: z.number().optional(),
  pool: z.string().optional(),
  wallet: z.string().optional(),
  dryRun: z.boolean().default(true),
  strategy: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("preset"),
      kind: z.enum(["Spot", "Curve", "BidAsk"]),
    }),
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
    if (body.minBinId > body.maxBinId) {
      return NextResponse.json({ error: "minBinId > maxBinId" }, { status: 400 });
    }
    const binCount = body.maxBinId - body.minBinId + 1;
    if (binCount > MAX_POSITION_BINS) {
      return NextResponse.json(
        { error: `Range ${binCount} bins exceeds the ${MAX_POSITION_BINS}-bin single-position cap.` },
        { status: 400 },
      );
    }
    const isExtended = binCount > 70;
    if (isExtended && body.strategy.type !== "preset") {
      return NextResponse.json(
        { error: "Custom blend is limited to 70 bins. Pick a preset (Spot/Curve/BidAsk) for wider ranges." },
        { status: 400 },
      );
    }

    const dlmm = await getDlmm(body.pool);
    const wallet = getWallet(body.wallet);
    const user = wallet.publicKey;
    const activeBinId = (await dlmm.getActiveBin()).binId;
    const dx = dlmm.tokenX.mint.decimals;
    const dy = dlmm.tokenY.mint.decimals;
    const totalXAmount = toRaw(body.xAmount, dx);
    const totalYAmount = toRaw(body.yAmount, dy);

    if (totalXAmount.isZero() && totalYAmount.isZero()) {
      return NextResponse.json({ error: "both amounts are zero" }, { status: 400 });
    }

    // new position needs a fresh keypair that co-signs the creation tx
    let positionKp: Keypair | null = null;
    let positionPubKey: PublicKey;
    if (body.positionPubKey) {
      positionPubKey = new PublicKey(body.positionPubKey);
    } else {
      positionKp = Keypair.generate();
      positionPubKey = positionKp.publicKey;
    }
    const isNew = positionKp !== null;

    // An EXISTING position whose bins span >2 bin arrays can't be deposited into
    // via the legacy add methods: they derive the (only) two bin-array accounts
    // from the position's full lower/upper bin, which are then non-adjacent and
    // fail on-chain with NonContinuousBinArrays (6028). Detect that here and route
    // such deposits through the coverage-aware methods below.
    let existingWide = false;
    if (!isNew) {
      const pos = await dlmm.getPosition(positionPubKey);
      const loArr = binIdToBinArrayIndex(new BN(pos.positionData.lowerBinId));
      const hiArr = binIdToBinArrayIndex(new BN(pos.positionData.upperBinId));
      existingWide = hiArr.sub(loArr).abs().gten(2);
    }

    // Use the chunked rebalance-deposit endpoint (per-chunk bin-array coverage)
    // for: a new >70-bin extended position, OR a deposit into an existing position
    // that spans >2 bin arrays. Both are preset-only.
    const useChunkedDeposit = isExtended || (existingWide && body.strategy.type === "preset");

    let txs: Transaction | Transaction[];
    if (useChunkedDeposit) {
      // createExtendedEmptyPosition (InitializePosition) + chunked
      // InitializeBinArray + RebalanceLiquidity deposits. Preset only (guarded above).
      // For an existing position, skip the create tx and only deposit.
      const kind = (body.strategy as { kind: "Spot" | "Curve" | "BidAsk" }).kind;
      const favorXInActiveId = !totalXAmount.isZero();
      const lsp = buildLiquidityStrategyParameters(
        totalXAmount,
        totalYAmount,
        new BN(body.minBinId - activeBinId),
        new BN(body.maxBinId - activeBinId),
        new BN(dlmm.lbPair.binStep),
        favorXInActiveId,
        new BN(activeBinId),
        getLiquidityStrategyParameterBuilder(STRATEGY_TYPE[kind]),
      );
      const ixGroups = await chunkDepositWithRebalanceEndpoint(
        dlmm,
        presetStrategy(kind, body.minBinId, body.maxBinId),
        body.slippage ?? 1, // slippagePercentage
        5, // maxActiveBinSlippage (bins)
        positionPubKey,
        body.minBinId,
        body.maxBinId,
        lsp,
        user,
        user, // payer
        false, // isParallel — keep sequential for the chunked sender
      );
      const depositTxs = ixGroups.map((g) => new Transaction().add(...g));
      txs = isNew
        ? [
            await dlmm.createExtendedEmptyPosition(
              body.minBinId,
              body.maxBinId,
              positionPubKey,
              user,
            ),
            ...depositTxs,
          ]
        : depositTxs;
    } else if (body.strategy.type === "preset") {
      const strategy = presetStrategy(body.strategy.kind, body.minBinId, body.maxBinId);
      txs = isNew
        ? await dlmm.initializePositionAndAddLiquidityByStrategy({
            positionPubKey,
            totalXAmount,
            totalYAmount,
            strategy,
            user,
            slippage: body.slippage,
          })
        : await dlmm.addLiquidityByStrategy({
            positionPubKey,
            totalXAmount,
            totalYAmount,
            strategy,
            user,
            slippage: body.slippage,
          });
    } else {
      // Blend shapes are evaluated from the on-chain strategy math, which needs
      // the current epoch clock (for transfer-fee accounting) + token mints.
      const clockInfo = await getConnection().getAccountInfo(SYSVAR_CLOCK_PUBKEY);
      if (!clockInfo) {
        return NextResponse.json({ error: "failed to fetch clock sysvar" }, { status: 502 });
      }
      const clock = ClockLayout.decode(clockInfo.data);
      const xYAmountDistribution = buildBlendedDistribution(
        {
          activeId: activeBinId,
          binStep: dlmm.lbPair.binStep,
          mintX: dlmm.tokenX.mint,
          mintY: dlmm.tokenY.mint,
          clock,
        },
        body.minBinId,
        body.maxBinId,
        body.strategy.weights,
      );
      txs = isNew
        ? await dlmm.initializePositionAndAddLiquidityByWeight({
            positionPubKey,
            totalXAmount,
            totalYAmount,
            xYAmountDistribution,
            user,
            slippage: body.slippage,
          })
        : existingWide
          ? // wide position: addLiquidityByWeight2 chunks the range and passes
            // per-chunk bin-array coverage (legacy addLiquidityByWeight would emit
            // non-adjacent bin arrays → NonContinuousBinArrays).
            await dlmm.addLiquidityByWeight2({
              positionPubKey,
              totalXAmount,
              totalYAmount,
              xYAmountDistribution,
              user,
              slippage: body.slippage,
            })
          : await dlmm.addLiquidityByWeight({
              positionPubKey,
              totalXAmount,
              totalYAmount,
              xYAmountDistribution,
              user,
              slippage: body.slippage,
            });
    }

    const extraSigners = positionKp ? [positionKp] : [];

    if (body.dryRun) {
      const preview = await previewTransactions(txs, wallet, extraSigners);
      // Projected state: existing holdings (deposit into an existing position) +
      // this deposit's per-bin split, using the same strategy math as the tx.
      const proj = new ProjectionBuilder();
      if (!isNew) {
        const { positionData } = await dlmm.getPosition(positionPubKey);
        for (const bin of positionData.positionBinData) {
          proj.add(
            bin.binId,
            bin.pricePerToken,
            new BN(bin.positionXAmount || "0"),
            new BN(bin.positionYAmount || "0"),
          );
        }
      }
      const clockInfo = await getConnection().getAccountInfo(SYSVAR_CLOCK_PUBKEY);
      const binStep = dlmm.lbPair.binStep;
      const activePrice = Number((await dlmm.getActiveBin()).pricePerToken);
      const priceOf = (binId: number) =>
        String(binIdToPrice(binId, activeBinId, activePrice, binStep));
      if (clockInfo) {
        const clock = ClockLayout.decode(clockInfo.data);
        if (body.strategy.type === "preset") {
          const amts = toAmountsBothSideByStrategy(
            activeBinId,
            binStep,
            body.minBinId,
            body.maxBinId,
            totalXAmount,
            totalYAmount,
            new BN(0),
            new BN(0),
            STRATEGY_TYPE[body.strategy.kind],
            dlmm.tokenX.mint,
            dlmm.tokenY.mint,
            clock,
          );
          for (const a of amts) proj.add(a.binId, priceOf(a.binId), a.amountX, a.amountY);
        } else {
          const dist = buildBlendedDistribution(
            { activeId: activeBinId, binStep, mintX: dlmm.tokenX.mint, mintY: dlmm.tokenY.mint, clock },
            body.minBinId,
            body.maxBinId,
            body.strategy.weights,
          );
          for (const d of dist) {
            const dx = totalXAmount.mul(d.xAmountBpsOfTotal).div(new BN(10000));
            const dy = totalYAmount.mul(d.yAmountBpsOfTotal).div(new BN(10000));
            proj.add(d.binId, priceOf(d.binId), dx, dy);
          }
        }
      }
      return NextResponse.json({
        dryRun: true,
        positionPubKey: positionPubKey.toBase58(),
        preview,
        projected: proj.build(),
      });
    }

    const results = await sendTransactions(txs, wallet, extraSigners, {
      action: "liquidity.add",
    });
    const ok = results.every((r) => r.ok) && results.length > 0;
    return NextResponse.json({ dryRun: false, ok, positionPubKey: positionPubKey.toBase58(), results });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
