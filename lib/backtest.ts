// Deterministic DLMM strategy backtester over Meteora OHLCV history.
//
// Model (documented estimate, not ground truth):
// - The position is simulated per-bin with geometric bin prices (r = 1 +
//   binStep/1e4): bins below the price hold quote, bins above hold base, and
//   crossing a bin converts it at that bin's price — the actual DLMM exchange
//   rule. IL and vs-HODL therefore come from real bin math.
// - Fees are the estimated part: per candle, fee = volume × feeRate ×
//   ourShare × inRangeFraction, where ourShare compares our active-bin deposit
//   to the pool's average per-bin liquidity (TVL spread over ~70 bins — one
//   bin-array each side of active). Good for comparing configs; not a promise.
import { meteoraApi } from "./meteora-api";

if (typeof window !== "undefined") {
  throw new Error("lib/backtest.ts must never be imported on the client");
}

export interface BacktestConfig {
  pool: string;
  days: number; // lookback window (OHLCV 1h)
  widthBins: number;
  strategy: "Spot" | "Curve" | "BidAsk";
  rebalance: "none" | "recenter"; // recenter when price exits the range
  capitalQuote: number; // starting capital in quote token units
}

export interface BacktestResult {
  config: BacktestConfig;
  candles: number;
  startPrice: number;
  endPrice: number;
  endValueQuote: number;
  hodlValueQuote: number;
  vsHodlPct: number;
  feesQuote: number;
  feeAprPct: number;
  ilQuote: number; // endValue (ex fees) - hodl
  timeInRangePct: number;
  rebalances: number;
  disclaimer: string;
}

interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const POOL_LIQUIDITY_SPREAD_BINS = 70;

function weights(strategy: BacktestConfig["strategy"], width: number): number[] {
  const w: number[] = [];
  const mid = (width - 1) / 2;
  for (let i = 0; i < width; i++) {
    const d = Math.abs(i - mid);
    if (strategy === "Spot") w.push(1);
    else if (strategy === "Curve") w.push(mid + 1 - d);
    else w.push(d + 1); // BidAsk: heaviest at the edges
  }
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / sum);
}

// Same config within the same hour → identical inputs → identical output.
// (The window end is quantized to the hour and pool metadata is cached on
// that same key, so live TVL drift can't wiggle repeat runs.)
const metaCache = new Map<string, Awaited<ReturnType<typeof meteoraApi.pool>>>();

export async function runBacktest(config: BacktestConfig): Promise<BacktestResult> {
  const endHour = Math.floor(Date.now() / 3_600_000) * 3600;
  const metaKey = `${config.pool}:${endHour}`;
  let poolMeta = metaCache.get(metaKey);
  if (!poolMeta) {
    poolMeta = await meteoraApi.pool(config.pool);
    for (const k of metaCache.keys()) {
      if (!k.endsWith(`:${endHour}`)) metaCache.delete(k); // drop stale hours only
    }
    metaCache.set(metaKey, poolMeta);
  }
  const binStep = Number(
    (poolMeta as { pool_config?: { bin_step?: number } }).pool_config?.bin_step ??
      poolMeta.bin_step,
  );
  const feeRate =
    Number(
      (poolMeta as { pool_config?: { base_fee_pct?: number } }).pool_config
        ?.base_fee_pct ?? poolMeta.base_fee_percentage ?? 0,
    ) / 100;
  const tvl = Number(poolMeta.liquidity ?? (poolMeta as { tvl?: number }).tvl ?? 0);
  if (!Number.isFinite(binStep) || binStep <= 0) {
    throw new Error("pool metadata missing bin_step");
  }

  // The data API caps each OHLCV request (~100 candles), so fetch 1h history
  // in ≤3-day chunks and concatenate.
  const end = endHour;
  const start = end - config.days * 86400;
  const CHUNK = 3 * 86400;
  const raw: Candle[] = [];
  for (let from = start; from < end; from += CHUNK) {
    const to = Math.min(from + CHUNK, end);
    const ohlcv = (await meteoraApi.ohlcv(config.pool, "1h", from, to)) as {
      data?: Candle[];
    };
    raw.push(...(ohlcv.data ?? []));
  }
  const seen = new Set<number>();
  const candles = raw
    .filter((c) => c.close > 0 && Number.isFinite(c.volume))
    .filter((c) => (seen.has(c.timestamp) ? false : (seen.add(c.timestamp), true)))
    .sort((a, b) => a.timestamp - b.timestamp);
  if (candles.length < 8) throw new Error("not enough OHLCV history for this window");

  const r = 1 + binStep / 10000;
  const lnR = Math.log(r);
  const binOf = (p: number) => Math.floor(Math.log(p) / lnR);
  const priceOf = (bin: number) => Math.pow(r, bin);

  const width = Math.max(1, Math.floor(config.widthBins));
  const half = Math.floor(width / 2);
  const w = weights(config.strategy, width);

  // Per-bin holdings: side 'y' (quote) below price, 'x' (base) above.
  interface Bin {
    id: number;
    side: "x" | "y";
    amount: number; // y: quote units · x: base units
  }
  let bins: Bin[] = [];
  let lowerBin = 0;

  const p0 = candles[0].open;
  const openPosition = (valueQuote: number, price: number) => {
    const center = binOf(price);
    lowerBin = center - half;
    bins = [];
    for (let i = 0; i < width; i++) {
      const id = lowerBin + i;
      const v = valueQuote * w[i];
      if (id < center) bins.push({ id, side: "y", amount: v });
      else if (id > center) bins.push({ id, side: "x", amount: v / priceOf(id) });
      else {
        // active bin: half and half
        bins.push({ id, side: "y", amount: v / 2 });
        bins.push({ id, side: "x", amount: v / 2 / priceOf(id) });
      }
    }
  };

  const positionValue = (price: number) =>
    bins.reduce(
      (a, b) => a + (b.side === "y" ? b.amount : b.amount * price),
      0,
    );

  // Convert bins the price has crossed (the DLMM exchange rule).
  const applyPrice = (price: number) => {
    const active = binOf(price);
    for (const b of bins) {
      if (b.side === "x" && b.id < active) {
        b.side = "y";
        b.amount = b.amount * priceOf(b.id);
      } else if (b.side === "y" && b.id > active) {
        b.side = "x";
        b.amount = b.amount / priceOf(b.id);
      }
    }
  };

  openPosition(config.capitalQuote, p0);

  // HODL baseline: the tokens we started with, held untouched.
  const x0 = bins.filter((b) => b.side === "x").reduce((a, b) => a + b.amount, 0);
  const y0 = bins.filter((b) => b.side === "y").reduce((a, b) => a + b.amount, 0);

  let fees = 0;
  let rebalances = 0;
  let inRangeCandles = 0;
  let valueSum = 0;

  for (const c of candles) {
    applyPrice(c.close);
    const active = binOf(c.close);
    const upperBin = lowerBin + width - 1;

    // in-range fraction of the candle's price span
    const lo = priceOf(lowerBin);
    const hi = priceOf(upperBin + 1);
    const span = Math.max(c.high - c.low, 1e-12);
    const overlap = Math.max(0, Math.min(c.high, hi) - Math.max(c.low, lo));
    const frac = Math.min(1, overlap / span);
    if (active >= lowerBin && active <= upperBin) inRangeCandles++;

    if (frac > 0 && tvl > 0) {
      const value = positionValue(c.close);
      const ourActiveBinValue = value * w[Math.min(Math.max(active - lowerBin, 0), width - 1)];
      const poolPerBin = tvl / POOL_LIQUIDITY_SPREAD_BINS;
      const share = Math.min(0.5, ourActiveBinValue / (ourActiveBinValue + poolPerBin));
      fees += c.volume * feeRate * share * frac;
    }

    if (config.rebalance === "recenter" && (active < lowerBin || active > upperBin)) {
      const value = positionValue(c.close);
      openPosition(value, c.close);
      rebalances++;
    }

    valueSum += positionValue(c.close);
  }

  const endPrice = candles[candles.length - 1].close;
  const endValueQuote = positionValue(endPrice);
  const hodlValueQuote = x0 * endPrice + y0;
  const avgValue = valueSum / candles.length;
  const spanDays = (candles[candles.length - 1].timestamp - candles[0].timestamp) / 86400;

  return {
    config,
    candles: candles.length,
    startPrice: p0,
    endPrice,
    endValueQuote: endValueQuote + fees,
    hodlValueQuote,
    vsHodlPct:
      hodlValueQuote > 0
        ? ((endValueQuote + fees - hodlValueQuote) / hodlValueQuote) * 100
        : 0,
    feesQuote: fees,
    feeAprPct: avgValue > 0 && spanDays > 0 ? (fees / avgValue) * (365 / spanDays) * 100 : 0,
    ilQuote: endValueQuote - hodlValueQuote,
    timeInRangePct: (inRangeCandles / candles.length) * 100,
    rebalances,
    disclaimer:
      "Estimate. Bin conversion/IL uses real DLMM bin math on hourly closes; fee attribution assumes pool TVL spread over ~70 bins and uses your active-bin share — compare configs relatively, don't treat fees as a forecast.",
  };
}
