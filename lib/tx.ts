// Server-side transaction processing: simulate, sign with the local keypair
// (only the signers each tx actually requires), and send sequentially.
import {
  ComputeBudgetProgram,
  Keypair,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { getConnection } from "./solana";
import { logTx, type TxLogMeta } from "./txlog";

if (typeof window !== "undefined") {
  throw new Error("lib/tx.ts must never be imported on the client");
}

export interface TxStepResult {
  index: number;
  ok: boolean;
  signature?: string;
  logs?: string[];
  unitsConsumed?: number;
  error?: string;
}

export interface PreviewResult {
  txCount: number;
  ok: boolean;
  logs?: string[];
  unitsConsumed?: number;
  error?: string;
}

function asArray(t: Transaction | Transaction[]): Transaction[] {
  return Array.isArray(t) ? t : [t];
}

/**
 * Pack ordered instruction groups into transactions, chunking each group by
 * `perTx`. Order is preserved across groups (e.g. bin-array init before
 * rebalance). Used for methods that return raw instructions (rebalancePosition).
 */
export function instructionsToTxs(
  groups: { ixs: TransactionInstruction[]; perTx: number }[],
): Transaction[] {
  const txs: Transaction[] = [];
  for (const g of groups) {
    for (let i = 0; i < g.ixs.length; i += g.perTx) {
      const tx = new Transaction();
      tx.add(...g.ixs.slice(i, i + g.perTx));
      txs.push(tx);
    }
  }
  return txs;
}

// A tx must be signed only by the signers it declares as required; partialSign
// with an unrelated keypair throws "unknown signer". The required-signer set is
// read from the COMPILED message — `tx.signatures` is empty until compile, so
// reading it directly would sign nothing. Requires feePayer + recentBlockhash
// to already be set (see prepare()).
function signRequired(tx: Transaction, signers: Keypair[]) {
  const msg = tx.compileMessage();
  const required = new Set<string>();
  for (let i = 0; i < msg.accountKeys.length; i++) {
    if (msg.isAccountSigner(i)) required.add(msg.accountKeys[i].toBase58());
  }
  const use = signers.filter((s) => required.has(s.publicKey.toBase58()));
  if (use.length) tx.partialSign(...use);
}

export interface SendOptions {
  // Priority fee per CU. Defaults to env PRIORITY_FEE_MICROLAMPORTS (10_000);
  // 0 disables the compute-budget instructions entirely.
  cuPriceMicroLamports?: number;
}

function hasComputeBudgetIx(tx: Transaction): boolean {
  return tx.instructions.some((ix) =>
    ix.programId.equals(ComputeBudgetProgram.programId),
  );
}

// Prepend compute-budget instructions BEFORE signing (mutating a signed tx
// would invalidate its signatures). CU limit comes from a pre-send simulation
// when it yields a unit count; otherwise only the price ix is added and the
// runtime default limit applies.
async function addPriorityFee(
  tx: Transaction,
  feePayer: Keypair,
  cuPrice: number,
) {
  if (cuPrice <= 0 || hasComputeBudgetIx(tx)) return;
  const connection = getConnection();
  let units: number | undefined;
  try {
    if (!tx.feePayer) tx.feePayer = feePayer.publicKey;
    if (!tx.recentBlockhash) {
      tx.recentBlockhash = (
        await connection.getLatestBlockhash("confirmed")
      ).blockhash;
    }
    const sim = await connection.simulateTransaction(tx);
    if (!sim.value.err) units = sim.value.unitsConsumed ?? undefined;
  } catch {
    // estimation is best-effort; fall through to price-only
  }
  const ixs = [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cuPrice })];
  if (units) {
    ixs.push(
      ComputeBudgetProgram.setComputeUnitLimit({
        // 30% headroom + the budget ixs' own cost, capped at the runtime max.
        units: Math.min(Math.ceil(units * 1.3) + 600, 1_400_000),
      }),
    );
  }
  tx.instructions.unshift(...ixs);
}

async function prepare(tx: Transaction, signers: Keypair[]) {
  const connection = getConnection();
  const { blockhash, lastValidBlockHeight } =
    await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.lastValidBlockHeight = lastValidBlockHeight;
  if (!tx.feePayer) tx.feePayer = signers[0].publicKey;
  signRequired(tx, signers);
  return { blockhash, lastValidBlockHeight };
}

/**
 * Simulate only the first transaction (later chunks depend on earlier ones
 * landing on-chain, so simulating them pre-send would falsely fail).
 */
export async function previewTransactions(
  input: Transaction | Transaction[],
  wallet: Keypair,
  extraSigners: Keypair[] = [],
): Promise<PreviewResult> {
  const connection = getConnection();
  const signers = [wallet, ...extraSigners];
  const txs = asArray(input);
  if (txs.length === 0) return { txCount: 0, ok: false, error: "no transactions" };

  try {
    await prepare(txs[0], signers);
    const sim = await connection.simulateTransaction(txs[0]);
    return {
      txCount: txs.length,
      ok: !sim.value.err,
      logs: sim.value.logs ?? undefined,
      unitsConsumed: sim.value.unitsConsumed ?? undefined,
      error: sim.value.err ? JSON.stringify(sim.value.err) : undefined,
    };
  } catch (e) {
    return {
      txCount: txs.length,
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

async function fetchLogs(signature: string): Promise<string[] | undefined> {
  try {
    const connection = getConnection();
    const tx = await connection.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    return tx?.meta?.logMessages ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Sign + send all transactions in order, confirming each before the next.
 * Stops at the first failure and returns results collected so far.
 * On-chain logs are fetched after each confirmation for debugging.
 */
function isBlockhashExpiry(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return (
    msg.includes("block height exceeded") ||
    msg.includes("TransactionExpiredBlockheightExceeded") ||
    msg.includes("Blockhash not found")
  );
}

export async function sendTransactions(
  input: Transaction | Transaction[],
  wallet: Keypair,
  extraSigners: Keypair[] = [],
  meta?: TxLogMeta,
  opts?: SendOptions,
): Promise<TxStepResult[]> {
  const connection = getConnection();
  const signers = [wallet, ...extraSigners];
  const txs = asArray(input);
  const results: TxStepResult[] = [];
  const cuPrice =
    opts?.cuPriceMicroLamports ??
    Number(process.env.PRIORITY_FEE_MICROLAMPORTS || 10_000);

  // History logging must never break the send flow.
  const record = (
    step: number,
    status: "confirmed" | "failed",
    signature?: string,
    error?: string,
  ) => {
    if (!meta) return;
    try {
      logTx({ wallet: wallet.publicKey.toBase58(), meta, step, status, signature, error });
    } catch (e) {
      console.error("tx_log write failed:", e);
    }
  };

  // Send one tx: prepare (fresh blockhash + signatures), send, confirm.
  const sendOne = async (tx: Transaction) => {
    const { blockhash, lastValidBlockHeight } = await prepare(tx, signers);
    const raw = tx.serialize();
    const signature = await connection.sendRawTransaction(raw, {
      skipPreflight: false,
      maxRetries: 3,
    });
    const conf = await connection.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight },
      "confirmed",
    );
    return { signature, err: conf.value.err };
  };

  for (let i = 0; i < txs.length; i++) {
    try {
      await addPriorityFee(txs[i], wallet, cuPrice);
      let sent;
      try {
        sent = await sendOne(txs[i]);
      } catch (e) {
        // An expired blockhash means the original tx can never land — safe to
        // re-prepare (fresh blockhash re-signs) and retry exactly once.
        if (!isBlockhashExpiry(e)) throw e;
        sent = await sendOne(txs[i]);
      }
      const { signature, err } = sent;
      const logs = await fetchLogs(signature);
      if (err) {
        const error = JSON.stringify(err);
        record(i, "failed", signature, error);
        results.push({
          index: i,
          ok: false,
          signature,
          logs,
          error,
        });
        break;
      }
      record(i, "confirmed", signature);
      results.push({ index: i, ok: true, signature, logs });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      record(i, "failed", undefined, error);
      results.push({
        index: i,
        ok: false,
        error,
      });
      break;
    }
  }
  return results;
}
