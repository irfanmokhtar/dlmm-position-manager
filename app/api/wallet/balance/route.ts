import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { getConnection, getWalletPublicKey } from "@/lib/solana";
import { getDlmm } from "@/lib/dlmm";
import { TOKENS } from "@/lib/constants";
import type { WalletBalanceResponse } from "@/lib/types";

export const dynamic = "force-dynamic";

const WSOL = TOKENS.SOL.mint; // native mint — balance comes from lamports, not an ATA

// Active wallet's available (uninvested) balances for the given pool's tokenX/tokenY.
// Native SOL (wSOL mint) reads from the system balance; SPL tokens from their ATA.
export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const wallet = sp.get("wallet") ?? undefined;
    const pool = sp.get("pool") ?? undefined;
    const owner = getWalletPublicKey(wallet);
    const conn = getConnection();
    const dlmm = await getDlmm(pool);

    const mintX = dlmm.lbPair.tokenXMint.toBase58();
    const mintY = dlmm.lbPair.tokenYMint.toBase58();

    async function balanceOf(mint: string): Promise<string> {
      if (mint === WSOL) return String(await conn.getBalance(owner));
      try {
        const ata = getAssociatedTokenAddressSync(new PublicKey(mint), owner, true);
        const bal = await conn.getTokenAccountBalance(ata);
        return bal.value.amount;
      } catch {
        return "0"; // no ATA yet
      }
    }

    const [x, y] = await Promise.all([balanceOf(mintX), balanceOf(mintY)]);
    const body: WalletBalanceResponse = { x, y };
    return NextResponse.json(body);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
