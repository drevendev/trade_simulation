/**
 * Numeric preflight for one atomic, already-resolved posting set.
 * HANDOFF-REPAIR-M4-009 §§1–5. No WorldState mutation or owner resolution.
 */
import {
  EXACT_ZERO, exactAdd, exactSubtract, assertFiniteExactMagnitude,
  assertPhysicalExactStock, type ExactStockAmount,
} from "../domain/exactStockAmount";

export interface ResolvedExactPosting {
  /** Collision-free physical owner + bucket + unit key from the live resolver. */
  readonly endpointKey: string;
  readonly delta: ExactStockAmount;
}

export interface ExactEndpointChange {
  readonly endpointKey: string;
  readonly opening: ExactStockAmount;
  readonly closing: ExactStockAmount;
  readonly netDelta: ExactStockAmount;
}

/**
 * Read only touched openings, net all legs per endpoint, then validate the
 * complete final stock set. Atomic alias bundles may temporarily cross zero
 * or MAX_VALUE; only the final balance is a persistent stock. Authorization
 * of gross debits, units, ownership and conserving receipt legs is upstream.
 * A missing opening must not be interpreted as an authorized zero balance.
 */
export function preflightExactEndpointChanges(
  openings: ReadonlyMap<string, ExactStockAmount>,
  postings: readonly ResolvedExactPosting[],
): readonly ExactEndpointChange[] {
  const staged = new Map<string, { opening: ExactStockAmount; balance: ExactStockAmount }>();
  for (const { endpointKey, delta } of postings) {
    if (typeof endpointKey !== "string" || endpointKey.trim() === "") {
      throw new Error("Missing resolved posting endpoint key");
    }
    assertFiniteExactMagnitude(delta);
    let entry = staged.get(endpointKey);
    if (entry === undefined) {
      const opening = openings.get(endpointKey);
      if (opening === undefined) throw new Error("Unknown exact posting endpoint: " + endpointKey);
      assertPhysicalExactStock(opening);
      const copy = exactAdd(opening, EXACT_ZERO);
      entry = { opening: copy, balance: copy };
      staged.set(endpointKey, entry);
    }
    entry.balance = exactAdd(entry.balance, delta);
  }
  const changes: ExactEndpointChange[] = [];
  for (const [endpointKey, { opening, balance }] of staged) {
    assertPhysicalExactStock(balance);
    changes.push(Object.freeze({
      endpointKey, opening, closing: balance, netDelta: exactSubtract(balance, opening),
    }));
  }
  return Object.freeze(changes);
}
