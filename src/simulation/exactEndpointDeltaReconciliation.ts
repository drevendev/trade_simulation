/**
 * Exact stock delta audit for HANDOFF-REPAIR-M4-009 §§3,5,7.
 * The caller must independently capture complete physical endpoint snapshots
 * (including explicit zero stocks) of the same closed local-sale universe.
 * This is not endpoint discovery, authorization or attributed-leg comparison.
 */
import {
  EXACT_ZERO, exactAdd, exactCompare, exactSubtract,
  assertPhysicalExactStock, assertFiniteExactMagnitude, type ExactStockAmount,
} from "../domain/exactStockAmount";

export interface ExactEndpointAuditLeg {
  readonly endpointKey: string;
  readonly delta: ExactStockAmount;
}

function assertKey(key: string): void {
  if (typeof key !== "string" || key.trim() === "") {
    throw new Error("Missing exact audit endpoint key");
  }
}

/** Audit actual closing stocks, never proposed closings computed from the legs. */
export function assertExactEndpointDeltaReconciliation(
  opening: ReadonlyMap<string, ExactStockAmount>,
  closing: ReadonlyMap<string, ExactStockAmount>,
  legs: readonly ExactEndpointAuditLeg[],
): void {
  if (opening.size !== closing.size) {
    throw new Error("Exact audit endpoint universe changed");
  }
  const net = new Map<string, ExactStockAmount>();
  for (const { endpointKey, delta } of legs) {
    assertKey(endpointKey);
    if (!opening.has(endpointKey)) {
      throw new Error("Unknown exact audit leg endpoint: " + endpointKey);
    }
    assertFiniteExactMagnitude(delta);
    net.set(endpointKey, exactAdd(net.get(endpointKey) ?? EXACT_ZERO, delta));
  }
  // Inspect ALL independently observed endpoints, not just posted ones.
  for (const [key, before] of opening) {
    assertKey(key);
    const after = closing.get(key);
    if (after === undefined) {
      throw new Error("Missing exact closing endpoint: " + key);
    }
    assertPhysicalExactStock(before);
    assertPhysicalExactStock(after);
    const observed = exactSubtract(after, before);
    if (exactCompare(observed, net.get(key) ?? EXACT_ZERO) !== 0) {
      throw new Error("Exact endpoint delta mismatch: " + key);
    }
  }
}
