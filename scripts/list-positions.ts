// Dev helper: list every position for the default wallet across pools.
//   node --env-file=.env.local --import tsx scripts/list-positions.ts
import DLMM from "@meteora-ag/dlmm";
import { PublicKey } from "@solana/web3.js";
import { getConnection, getDefaultWalletPubkey } from "../lib/solana";

async function main() {
  const owner = getDefaultWalletPubkey();
  const byUser = await DLMM.getAllLbPairPositionsByUser(
    getConnection(),
    new PublicKey(owner),
  );
  for (const [pool, info] of byUser) {
    for (const p of info.lbPairPositionsData) {
      console.log(
        pool,
        p.publicKey.toBase58(),
        "range",
        p.positionData.lowerBinId,
        p.positionData.upperBinId,
        "active",
        info.lbPair.activeId,
      );
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
