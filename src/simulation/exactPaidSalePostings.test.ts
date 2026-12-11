import { describe, expect, it } from "vitest";
import type { CurrencyId, GoodId, ProductionUnitId, StateId } from "../domain/id";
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
    expect(full[1].delta).toEqual(EXACT_ZERO);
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
    expect(legs[2].owner).toEqual({ type: "PRODUCTION_UNIT", productionUnitId: unit });
    expect(legs[2].bucket).toBe("OUTPUT");
    expect(legs[3].bucket).toBe("INPUT");
    expect(legs[3].delta).toEqual(exactFromNumber(1));
    expect(Object.isFrozen(legs)).toBe(true);
    for (const leg of legs) {
      expect(Object.isFrozen(leg)).toBe(true);
      expect(Object.isFrozen(leg.owner)).toBe(true);
      expect(Object.isFrozen(leg.delta)).toBe(true);
    }
  });
});
