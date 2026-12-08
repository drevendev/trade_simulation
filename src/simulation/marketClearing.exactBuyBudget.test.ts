import { describe, expect, it } from "vitest";
import type { ClanId, CurrencyId, GoodId, MarketId, RegionId, StateId } from "../domain/id";
import { computeEffectiveDemand, computeLocalClearing, type LocalClearingInput } from "./marketClearing";
import { createMarketIntentId, type MarketIntent } from "./marketIntent";

const regionId = "r:buy-cap" as RegionId;
const marketId = "m:buy-cap" as MarketId;
const goodId = "good:buy-cap" as GoodId;
const currencyId = "cur:buy-cap" as CurrencyId;
const treasury = "s:buy-cap" as StateId;
const cap = 1 - 2 ** -50;
const witness = [0.058593749999999944, 0.2747395833333331];

// Independent oracle: each finite nonnegative float is a multiple of 2^-1074.
function units(value: number): bigint {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  const high = view.getUint32(0);
  const exponent = (high >>> 20) & 0x7ff;
  const fraction = (BigInt(high & 0xfffff) << 32n) | BigInt(view.getUint32(4));
  return exponent === 0 ? fraction : ((1n << 52n) + fraction) << BigInt(exponent - 1);
}

function clear(quantities: number[], budget: number, net: number, tax: number,
  reverseIds: boolean, shuffle: boolean, pass: LocalClearingInput["pass"]) {
  const buyer: MarketIntent = {
    id: createMarketIntentId("mi:buyer"), actor: { type: "CLAN", clanId: "c:buyer" as ClanId },
    regionId, goodId, side: "BUY", purpose: "CONSUMPTION",
    desiredQuantity: 2, maxSpend: budget, sourcePlanId: "plan:buyer",
  };
  const sellers: MarketIntent[] = quantities.map((quantity, index) => {
    const key = reverseIds ? quantities.length - 1 - index : index;
    return {
      id: createMarketIntentId("mi:seller-" + key),
      actor: { type: "CLAN", clanId: ("c:seller-" + key) as ClanId },
      regionId, goodId, side: "SELL", purpose: "INVENTORY_REBALANCE",
      desiredQuantity: quantity, sourcePlanId: "plan:seller-" + key,
    };
  });
  const input: LocalClearingInput = {
    marketId, regionId, goodId, marketCurrencyId: currencyId, pass,
    buyerIntents: [buyer], sellerIntents: shuffle ? [...sellers].reverse() : sellers,
    computeEffectiveDemand, computeSellableQuantity: intent => intent.desiredQuantity,
    computeGrossUnitPrice: (_, price) => price + price * tax,
    getTaxationInfo: () => ({ destinationStateId: treasury, assessedTaxRate: tax, collectionEfficiency: 1 }),
  };
  const counter = { value: 17 };
  const before = JSON.stringify([buyer, sellers]);
  const lots = computeLocalClearing(input, new Map(), net, 1e-8, counter);
  expect(counter.value).toBe(17 + lots.length);
  expect(JSON.stringify([buyer, sellers])).toBe(before);
  for (const seller of sellers) {
    expect(lots.filter(lot => lot.sellerIntentId === seller.id)
      .reduce((sum, lot) => sum + units(lot.quantity), 0n)).toBeLessThanOrEqual(units(seller.desiredQuantity));
  }
  return lots;
}

describe("REQ-MARKET-003 exact local BUY authorization (#1318)", () => {
  for (const pass of ["MAIN", "PRE_PRODUCTION"] as const) {
    for (const [net, tax] of [[3, 0], [2, 0.5]] as const) {
      it(`never spends a rounded-away debit in ${pass}, net=${net}, tax=${tax}`, () => {
        expect(witness.reduce((sum, q) => sum + q * 3, 0)).toBe(cap);
        expect(witness.reduce((sum, q) => sum + units(q * 3), 0n)).toBe(units(cap) + units(2 ** -54));
        for (const reverseIds of [false, true]) {
          const lots = clear(witness, cap, net, tax, reverseIds, false, pass);
          expect(lots).toHaveLength(2);
          expect(lots.every(lot => lot.buyerGrossUnitPrice === 3)).toBe(true);
          expect(lots.reduce((sum, lot) => sum + units(lot.quantity * lot.buyerGrossUnitPrice), 0n))
            .toBeLessThanOrEqual(units(cap));
          expect(clear(witness, cap, net, tax, reverseIds, true, pass)).toEqual(lots);
        }
      });
    }
    it(`preserves exact saturation and under-cap positive lots in ${pass}`, () => {
      for (const budget of [1, 2]) {
        const lots = clear([0.25, 0.75], budget, 1, 0, false, false, pass);
        expect(lots.map(lot => lot.quantity)).toEqual([0.25, 0.75]);
        expect(lots.reduce((sum, lot) => sum + units(lot.quantity * lot.buyerGrossUnitPrice), 0n))
          .toBe(units(1));
      }
    });
  }
});
