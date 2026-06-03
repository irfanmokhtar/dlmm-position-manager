// Server-side helpers that build the projected per-bin position state returned
// by the dry-run action routes (so the UI can render a "what it'll look like
// after this tx" ghost overlay on the bin chart). Imports BN — never import
// from a "use client" component.
import BN from "bn.js";
import type { ProjectedBin } from "./types";

if (typeof window !== "undefined") {
  throw new Error("lib/projection.ts must never be imported on the client");
}

// Subset of the SDK's PositionBinData we read (all raw base-unit strings).
export interface RawPositionBin {
  binId: number;
  pricePerToken: string;
  positionXAmount: string;
  positionYAmount: string;
}

// Accumulates per-bin amounts (raw) across one or more contributions, then emits
// a sorted ProjectedBin[]. Bins that net to zero on both sides are kept so the
// chart can show a bin emptied by the action.
export class ProjectionBuilder {
  private map = new Map<number, { price: string; x: BN; y: BN }>();

  // Add raw x/y to a bin. `price` only sets the bin's price if not seen yet.
  add(binId: number, price: string, x: BN, y: BN): void {
    const cur = this.map.get(binId);
    if (cur) {
      cur.x = cur.x.add(x);
      cur.y = cur.y.add(y);
      if (cur.price === "0" && price !== "0") cur.price = price;
    } else {
      this.map.set(binId, { price, x: new BN(x), y: new BN(y) });
    }
  }

  // Ensure a bin exists in the output (e.g. a newly-added empty bin on resize).
  ensure(binId: number, price: string): void {
    if (!this.map.has(binId)) this.map.set(binId, { price, x: new BN(0), y: new BN(0) });
  }

  build(): ProjectedBin[] {
    return [...this.map.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([binId, v]) => ({
        binId,
        pricePerToken: v.price,
        xAmount: v.x.toString(),
        yAmount: v.y.toString(),
      }));
  }
}

// Convenience: project an existing position's bins, scaling the holdings in
// [fromBinId, toBinId] by (1 - bps/10000). Used by the remove route.
export function projectWithdraw(
  bins: RawPositionBin[],
  fromBinId: number,
  toBinId: number,
  bps: number,
): ProjectedBin[] {
  const keepNum = new BN(10000 - bps);
  const b = new ProjectionBuilder();
  for (const bin of bins) {
    const inRange = bin.binId >= fromBinId && bin.binId <= toBinId;
    const x = new BN(bin.positionXAmount || "0");
    const y = new BN(bin.positionYAmount || "0");
    b.add(
      bin.binId,
      bin.pricePerToken,
      inRange ? x.mul(keepNum).div(new BN(10000)) : x,
      inRange ? y.mul(keepNum).div(new BN(10000)) : y,
    );
  }
  return b.build();
}
