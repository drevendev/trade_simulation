import { describe, expect, it } from "vitest";
import { exactFromNumber, exactSubtract } from "../domain/exactStockAmount";
import { assertExactJournalLegMultiset, type ExactJournalLegIdentity } from "./exactJournalLegMultiset";

const leg = (endpointKey: string, value: number): ExactJournalLegIdentity =>
  Object.freeze({ endpointKey, transactionId: "tx:sale", bundleId: "bundle:sale",
    tick: 7, phase: 8, reason: "SALE", delta: exactFromNumber(value) });

describe("exact journal leg multiset", () => {
  const debit = leg('["STATE:s:1","TREASURY","CUR:c:1"]', -10);
  const credit = leg('["PU:pu:1","WALLET","CUR:c:1"]', 10);
  const zero = leg(credit.endpointKey, 0);
  const expected = Object.freeze([debit, credit, zero, zero]);

  it("accepts reordered legs and preserves genuine duplicate multiplicity", () => {
    const actual = Object.freeze([zero, credit, zero, debit]);
    expect(() => assertExactJournalLegMultiset(expected, actual)).not.toThrow();
    expect(expected).toEqual([debit, credit, zero, zero]);
    expect(actual).toEqual([zero, credit, zero, debit]);
  });

  it("rejects omitted zero legs, extra duplicates and same-length duplicate substitution", () => {
    for (const actual of [[debit, credit, zero], [...expected, zero],
      [debit, debit, zero, zero]]) {
      expect(() => assertExactJournalLegMultiset(expected, actual)).toThrow(/journal leg/);
      expect(() => assertExactJournalLegMultiset(expected, expected)).not.toThrow();
    }
  });

  it("rejects compensating invented legs even with unchanged endpoint net", () => {
    const forged = [leg(debit.endpointKey, -1), leg(debit.endpointKey, 1)];
    expect(() => assertExactJournalLegMultiset(expected, [...expected, ...forged])).toThrow(/Unexpected/);
    const alias = Object.freeze([leg(debit.endpointKey, -1), leg(debit.endpointKey, 1)]);
    expect(() => assertExactJournalLegMultiset(alias, [])).toThrow(/Missing/);
    expect(() => assertExactJournalLegMultiset(alias, [...alias].reverse())).not.toThrow();
  });

  it("rejects each independent causal or physical identity substitution", () => {
    const alternatives: Partial<ExactJournalLegIdentity>[] = [
      { endpointKey: credit.endpointKey }, { transactionId: "tx:tax" },
      { bundleId: "bundle:other" }, { tick: 8 }, { phase: 4 }, { reason: "TAX" },
    ];
    for (const change of alternatives) {
      expect(() => assertExactJournalLegMultiset(expected, [{ ...debit, ...change },
        credit, zero, zero])).toThrow(/Unexpected/);
    }
    const a = { ...debit, endpointKey: "a|b", transactionId: "c" };
    const b = { ...debit, endpointKey: "a", transactionId: "b|c" };
    expect(() => assertExactJournalLegMultiset([a], [b])).toThrow(/Unexpected/);
  });

  it("distinguishes sub-ULP amounts without Number projection", () => {
    const gross = leg(credit.endpointKey, 1e15);
    const net = { ...gross, delta: exactSubtract(gross.delta, exactFromNumber(0.0625)) };
    expect(() => assertExactJournalLegMultiset([net], [gross])).toThrow(/Unexpected/);
    expect(() => assertExactJournalLegMultiset([net], [net])).not.toThrow();
  });

  it("fails closed on malformed identity or dyad on either side", () => {
    const invalid: ExactJournalLegIdentity[] = [
      { ...debit, endpointKey: " " }, { ...debit, transactionId: "" },
      { ...debit, bundleId: "" }, { ...debit, reason: "" },
      { ...debit, tick: -1 }, { ...debit, phase: 16 },
      { ...debit, phase: 1.5 }, { ...debit, delta: { coefficient: 2n, exponent: 0 } },
      { ...debit, delta: { coefficient: 0n, exponent: 1 } },
    ];
    for (const bad of invalid) {
      expect(() => assertExactJournalLegMultiset([bad], [bad])).toThrow();
      expect(() => assertExactJournalLegMultiset([debit], [bad])).toThrow();
    }
  });
});
