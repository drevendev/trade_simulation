import { describe, expect, it } from "vitest";
import type { CohortId, CurrencyId, GoodId, ProductionUnitId, StateId } from "../domain/id";
import { exactFromNumber, exactAdd, exactSubtract, EXACT_ZERO } from "../domain/exactStockAmount";
import { stageExactPaidSalePostings, type ExactPaidSalePostingInput } from "./exactPaidSalePostings";

const state = "s:1" as StateId;
const other = "s:2" as StateId;
const unit = "pu:1" as ProductionUnitId;

function fixture(gross = 1e15, tax = 0.0625): ExactPaidSalePostingInput {
  const g = exactFromNumber(gross);
  const t = exactFromNumber(tax);
  return {
    buyer: { type: "STATE", stateId: state },
    seller: { type: "PRODUCTION_UNIT", productionUnitId: unit },
    buyerBucket: "GENERAL", sellerBucket: "OUTPUT",
    currencyId: "cur:1" as CurrencyId, goodId: "good:1" as GoodId,
    taxBeneficiaryStateId: state, resolvedDestinationStateId: state,
    amounts: { gross: g, collectedTax: t, sellerNet: exactSubtract(g, t),
      quantity: exactFromNumber(0.1) },
  };
}

describe("exact paid-sale posting proposal", () => {
  it("preserves sub-ULP tax, signed quantity and separately attributed treasury alias", () => {
    const input = fixture();
    const legs = stageExactPaidSalePostings(input);
    expect(legs.map(l => [l.kind, l.owner, l.bucket])).toEqual([
      ["MONEY", input.buyer, "TREASURY"], ["MONEY", input.seller, "WALLET"],
      ["MONEY", input.buyer, "TREASURY"], ["GOOD", input.seller, "OUTPUT"],
      ["GOOD", input.buyer, "GENERAL"],
    ]);
    expect(legs.map(l => l.delta)).toEqual([
      exactFromNumber(-1e15), { coefficient: 15999999999999999n, exponent: -4 },
      exactFromNumber(0.0625), exactFromNumber(-0.1), exactFromNumber(0.1),
    ]);
    for (const kind of ["MONEY", "GOOD"] as const) {
      expect(legs.filter(l => l.kind === kind).reduce((a, l) => exactAdd(a, l.delta), EXACT_ZERO))
        .toEqual(EXACT_ZERO);
    }
    expect(legs.filter(l => l.kind === "MONEY").map(l => l.currencyId))
      .toEqual([input.currencyId, input.currencyId, input.currencyId]);
    expect(legs.filter(l => l.kind === "GOOD").map(l => l.goodId))
      .toEqual([input.goodId, input.goodId]);
  });

  it("supports zero tax without a treasury leg and full tax with zero seller net", () => {
    const zero = stageExactPaidSalePostings({ ...fixture(1, 0), taxBeneficiaryStateId: null,
      resolvedDestinationStateId: null });
    expect(zero).toHaveLength(4);
    const full = stageExactPaidSalePostings(fixture(1, 1));
    expect(full).toHaveLength(5);
    const sellerLeg = full[1];
    if (!sellerLeg) throw new Error("Missing full-tax seller leg");
    expect(sellerLeg.delta).toEqual(EXACT_ZERO);
  });

  it("refuses forged rounded net, mismatched beneficiary, missing beneficiary and wrong bucket", () => {
    const input = fixture();
    expect(() => stageExactPaidSalePostings({ ...input,
      amounts: { ...input.amounts, sellerNet: exactFromNumber(1e15) } })).toThrow(/split/);
    expect(() => stageExactPaidSalePostings({ ...input, taxBeneficiaryStateId: other }))
      .toThrow(/beneficiary/);
    expect(() => stageExactPaidSalePostings({ ...input, taxBeneficiaryStateId: null }))
      .toThrow(/beneficiary/);
    expect(() => stageExactPaidSalePostings({ ...input, buyerBucket: "INPUT" }))
      .toThrow(/bucket/);
    expect(() => stageExactPaidSalePostings({ ...input, sellerBucket: "GENERAL" }))
      .toThrow(/bucket/);
    expect(() => stageExactPaidSalePostings({ ...input,
      amounts: { ...input.amounts, quantity: { coefficient: 2n, exponent: 0 } } }))
      .toThrow();
  });

  it("copies caller-owned amounts and actors, freezes all legs and preserves self-transfer buckets", () => {
    const actor = { type: "PRODUCTION_UNIT" as const, productionUnitId: unit };
    const quantity = { coefficient: 1n, exponent: 0 };
    const input = fixture(1, 0);
    const legs = stageExactPaidSalePostings({ ...input, buyer: actor, seller: actor,
      buyerBucket: "INPUT", sellerBucket: "OUTPUT", amounts: { ...input.amounts, quantity } });
    actor.productionUnitId = "pu:2" as ProductionUnitId;
    quantity.coefficient = 3n;
    expect(legs).toHaveLength(4);
    const sold = legs[2];
    const received = legs[3];
    if (!sold || !received) throw new Error("Missing self-transfer goods legs");
    expect(sold.owner).toEqual({ type: "PRODUCTION_UNIT", productionUnitId: unit });
    expect(sold.bucket).toBe("OUTPUT");
    expect(received.bucket).toBe("INPUT");
    expect(received.delta).toEqual(exactFromNumber(1));
    expect(Object.isFrozen(legs)).toBe(true);
    for (const leg of legs) {
      expect(Object.isFrozen(leg)).toBe(true);
      expect(Object.isFrozen(leg.owner)).toBe(true);
      expect(Object.isFrozen(leg.delta)).toBe(true);
    }
  });

  it("rejects unsupported actors and blank actor identities at runtime", () => {
    const input = fixture(1, 0);
    const unsupported = { type: "UNSUPPORTED" } as unknown as ExactPaidSalePostingInput["buyer"];
    expect(() => stageExactPaidSalePostings({ ...input, buyer: unsupported }))
      .toThrow(/Unsupported paid-sale actor/);
    expect(() => stageExactPaidSalePostings({ ...input,
      seller: { type: "PRODUCTION_UNIT", productionUnitId: " " as ProductionUnitId } }))
      .toThrow(/Missing posting identity/);
  });

  it("rejects negative split components even when the exact sum is conserved", () => {
    expect(() => stageExactPaidSalePostings(fixture(1, -1))).toThrow(/cannot be negative/);
    expect(() => stageExactPaidSalePostings(fixture(1, 2))).toThrow(/cannot be negative/);
  });

  it("rejects zero gross and zero quantity independently", () => {
    expect(() => stageExactPaidSalePostings(fixture(0, 0))).toThrow(/amount split/);
    const input = fixture(1, 0);
    expect(() => stageExactPaidSalePostings({ ...input,
      amounts: { ...input.amounts, quantity: EXACT_ZERO } })).toThrow(/amount split/);
  });

  it("stages a cohort GENERAL purchase with a wallet debit and exact goods credit", () => {
    const input = fixture(1, 0);
    const buyer = { type: "COHORT" as const, cohortId: "pc:1" as CohortId };
    const legs = stageExactPaidSalePostings({ ...input, buyer,
      taxBeneficiaryStateId: null, resolvedDestinationStateId: null });
    expect(legs).toEqual([
      { kind: "MONEY", owner: buyer, bucket: "WALLET", currencyId: input.currencyId,
        delta: exactFromNumber(-1) },
      { kind: "MONEY", owner: input.seller, bucket: "WALLET", currencyId: input.currencyId,
        delta: exactFromNumber(1) },
      { kind: "GOOD", owner: input.seller, bucket: "OUTPUT", goodId: input.goodId,
        delta: exactFromNumber(-0.1) },
      { kind: "GOOD", owner: buyer, bucket: "GENERAL", goodId: input.goodId,
        delta: exactFromNumber(0.1) },
    ]);
  });
});
