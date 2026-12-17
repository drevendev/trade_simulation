/**
 * Exact journal multiset preflight (HANDOFF-REPAIR-M4-009 §§3,5,7).
 * Inputs are independently derived, normalized legs with resolved physical
 * endpoint keys. This is not a persisted schema or a WorldState delta audit.
 */
import { encodeExactStockAmount, type ExactStockAmount } from "../domain/exactStockAmount";

export interface ExactJournalLegIdentity {
  readonly endpointKey: string;
  readonly transactionId: string;
  readonly bundleId: string;
  readonly tick: number;
  readonly phase: number;
  readonly reason: string;
  readonly delta: ExactStockAmount;
}

function requireNonblank(value: string): void {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("Missing exact journal leg identity");
  }
}

function legKey(leg: ExactJournalLegIdentity): string {
  requireNonblank(leg.endpointKey);
  requireNonblank(leg.transactionId);
  requireNonblank(leg.bundleId);
  requireNonblank(leg.reason);
  if (!Number.isSafeInteger(leg.tick) || leg.tick < 0 ||
      !Number.isSafeInteger(leg.phase) || leg.phase < 0 || leg.phase > 15) {
    throw new Error("Invalid exact journal leg causality");
  }
  const amount = encodeExactStockAmount(leg.delta);
  // Tuple encoding avoids delimiter collisions and preserves signed dyads.
  return JSON.stringify([leg.endpointKey, leg.transactionId, leg.bundleId,
    leg.tick, leg.phase, leg.reason, amount.coefficient, amount.exponent]);
}

/**
 * Require equality of every attributed leg and its multiplicity, independent
 * of order. Do not aggregate deltas: a forged compensating pair, or an omitted
 * zero-net seller leg, must still be detected. No input is changed.
 */
export function assertExactJournalLegMultiset(
  expected: readonly ExactJournalLegIdentity[],
  actual: readonly ExactJournalLegIdentity[],
): void {
  const remaining = new Map<string, number>();
  for (const leg of expected) {
    const key = legKey(leg);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const leg of actual) {
    const key = legKey(leg);
    const count = remaining.get(key);
    if (count === undefined) throw new Error("Unexpected exact journal leg");
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
  }
  if (remaining.size !== 0) throw new Error("Missing exact journal leg");
}
