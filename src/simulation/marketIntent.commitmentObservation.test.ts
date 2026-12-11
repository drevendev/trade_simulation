import { describe, expect, it } from "vitest";
import type { CurrencyId, ProductionUnitId } from "../domain/id";
import {
  commitBudget,
  createEmptyBudgetCommitmentLedger,
  getEnvelopeCommitment,
  releaseCommitment,
  type BudgetCommitmentLedger,
} from "./marketIntent";

const actor = {
  type: "PRODUCTION_UNIT" as const,
  productionUnitId: "pu:rounding" as ProductionUnitId,
};
const currency = "cur:gold" as CurrencyId;
const envelope = "plan:input";

function accept(ledger: BudgetCommitmentLedger, amount: number, cap: number) {
  const next = commitBudget(ledger, actor, currency, envelope, amount, cap);
  if (typeof next === "string") throw new Error(next);
  return next;
}

function observe(ledger: BudgetCommitmentLedger) {
  return getEnvelopeCommitment(ledger, actor, currency, envelope);
}

describe("Exact budget commitment observation across binary64 binades", () => {
  // At 2^e, adjacent normal numbers above it are separated by 2^(e-52).
  // Starting at e=-1021 keeps the half-ULP positive and representable.
  // Expected values follow from parity of the adjacent significands, not
  // from the production dyadic conversion or the rounded getter itself.
  it("rounds midpoint ties down to an even lower significand", () => {
    const opening = createEmptyBudgetCommitmentLedger();
    for (let e = -1021; e <= 1023; e++) {
      const base = 2 ** e;
      const ulp = 2 ** (e - 52);
      const half = ulp / 2;
      const cap = base + 2 * ulp;
      const prefix = accept(opening, base, cap);
      const midpoint = accept(prefix, half, cap);
      expect(observe(midpoint), `even midpoint at exponent ${e}`).toBe(base);
      expect(observe(prefix)).toBe(base);
      // The display may equal base; that is not permission to spend the half.
      expect(commitBudget(prefix, actor, currency, envelope, half, base))
        .toMatch(/would exceed limit/);
    }
    expect(opening.commitmentsByEnvelope.size).toBe(0);
  });

  it("rounds midpoint ties up to an even upper significand", () => {
    const opening = createEmptyBudgetCommitmentLedger();
    for (let e = -1021; e <= 1023; e++) {
      const base = 2 ** e;
      const ulp = 2 ** (e - 52);
      const half = ulp / 2;
      const cap = base + 2 * ulp;
      const prefix = accept(opening, base + ulp, cap);
      const midpoint = accept(prefix, half, cap);
      expect(observe(midpoint), `odd midpoint at exponent ${e}`).toBe(cap);
      const restored = releaseCommitment(midpoint, actor, currency, envelope, half, true);
      expect(observe(restored)).toBe(base + ulp);
      expect(observe(prefix)).toBe(base + ulp);
    }
    expect(opening.commitmentsByEnvelope.size).toBe(0);
  });

  it("carries a rounded significand into the next binade without freeing cash", () => {
    const opening = createEmptyBudgetCommitmentLedger();
    // Below 2^e the spacing is half the spacing above it. At e=-1020
    // and higher, the midpoint between the predecessor and 2^e is
    // expressible as a sum of two positive binary64 inputs.
    for (let e = -1020; e <= 1023; e++) {
      const base = 2 ** e;
      const ulp = 2 ** (e - 52);
      const prefix = accept(opening, base - ulp / 2, base);
      const midpoint = accept(prefix, ulp / 4, base);
      expect(observe(midpoint), `carry midpoint at exponent ${e}`).toBe(base);
      expect(commitBudget(midpoint, actor, currency, envelope, ulp / 2, base))
        .toMatch(/would exceed limit/);
    }
    expect(opening.commitmentsByEnvelope.size).toBe(0);
  });

  it("keeps a subnormal release exact at the maximum finite envelope", () => {
    const opening = createEmptyBudgetCommitmentLedger();
    const full = accept(opening, Number.MAX_VALUE, Number.MAX_VALUE);
    const released = releaseCommitment(full, actor, currency, envelope, Number.MIN_VALUE, true);
    expect(observe(released)).toBe(Number.MAX_VALUE);
    expect(commitBudget(full, actor, currency, envelope, Number.MIN_VALUE, Number.MAX_VALUE))
      .toMatch(/would exceed limit/);
    const restored = accept(released, Number.MIN_VALUE, Number.MAX_VALUE);
    expect(restored).toEqual(full);
    expect(observe(restored)).toBe(Number.MAX_VALUE);
    expect(opening.commitmentsByEnvelope.size).toBe(0);
  });
});
