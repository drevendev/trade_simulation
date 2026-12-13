import { describe, expect, it } from "vitest";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import { exactAdd, exactCompare, exactFromNumber, exactSubtract } from "../domain/exactStockAmount";
import type { GoodId } from "../domain/id";
import { buildInitialWorld } from "./worldState";
import type { MarketAllocation } from "./marketClearing";
import { createExactLocalSaleCandidate } from "./exactLocalSaleCandidate";
import { captureLegacyLocalEndpointSnapshot } from "./captureLegacyLocalEndpointSnapshot";
import { assertExactJournalLegMultiset } from "./exactJournalLegMultiset";

function fixture(buyerCash = 16, sellerCash = 1, goods = 4) {
  const base = buildInitialWorld(baselineScenario, baselineDefinitionPack,
    createDefaultSimulationConfig(), 42);
  const region = [...base.regions.values()].find(r => r.controllerStateId !== null &&
    [...base.markets.values()].some(m => m.seed.regionKey === r.seed.key))!;
  const market = [...base.markets.values()].find(m => m.seed.regionKey === region.seed.key)!;
  const stateId = region.controllerStateId!;
  const state = base.states.get(stateId)!;
  const [productionUnitId, unit] = [...base.productionUnits][0]!;
  const currency = region.settlementCurrencyId;
  const good = Object.keys(base.definitionRegistry.goods)[0]! as GoodId;
  const states = new Map(base.states);
  states.set(stateId, { ...state, treasury: new Map(state.treasury).set(currency, buyerCash),
    publicInventory: new Map(state.publicInventory).set(good, 0) });
  const productionUnits = new Map(base.productionUnits);
  productionUnits.set(productionUnitId, { ...unit, wallet: new Map(unit.wallet).set(currency, sellerCash),
    outputInventory: new Map(unit.outputInventory).set(good, goods) });
  const world = { ...base, states, productionUnits };
  const allocation: MarketAllocation = {
    id: "candidate-sale" as MarketAllocation["id"],
    marketId: market.marketId, regionId: region.regionId, goodId: good,
    pass: "MAIN", sellerIntentId: "candidate-seller" as MarketAllocation["sellerIntentId"],
    buyerIntentId: "candidate-buyer" as MarketAllocation["buyerIntentId"],
    seller: { type: "PRODUCTION_UNIT", productionUnitId },
    buyer: { type: "STATE", stateId },
    quantity: 2, sellerNetUnitPrice: 3.5, buyerGrossUnitPrice: 5,
    marketCurrencyId: currency, consumptionTaxAmount: 3, destinationStateId: stateId,
    sellerInventoryBucket: "OUTPUT", buyerInventoryBucket: "GENERAL",
  };
  const key = (kind: string, owner: string, bucket: string, asset: string) =>
    JSON.stringify([kind, owner, bucket, asset]);
  return { world, allocation,
    buyerMoney: key("MONEY", "STATE:"+stateId, "TREASURY", currency),
    sellerMoney: key("MONEY", "PU:"+productionUnitId, "WALLET", currency),
    buyerGoods: key("GOOD", "STATE:"+stateId, "GENERAL", good),
    sellerGoods: key("GOOD", "PU:"+productionUnitId, "OUTPUT", good),
  };
}

describe("isolated exact local paid-sale candidate (#798)", () => {
  it("publishes actual exact stock, attributed journal, receipts and ordinals together", () => {
    const f = fixture();
    const before = captureLegacyLocalEndpointSnapshot(f.world);
    const original = createExactLocalSaleCandidate(f.world, 1, 8);
    const next = original.settle(f.allocation);
    const after = next.snapshot();
    expect(after.get(f.buyerMoney)).toEqual(exactFromNumber(9));
    expect(after.get(f.sellerMoney)).toEqual(exactFromNumber(8));
    expect(after.get(f.buyerGoods)).toEqual(exactFromNumber(2));
    expect(after.get(f.sellerGoods)).toEqual(exactFromNumber(2));
    expect(next.nextOrdinal).toBe(2);
    expect(next.receipts.map(r => [r.type, r.moneyAmount])).toEqual([["MARKET_SALE", 7], ["CONSUMPTION_TAX", 3]]);
    const [sale, tax] = next.receipts;
    expect(tax?.originatingTransactionId).toBe(sale?.transactionId);
    expect(sale?.bundleId).toBe(tax?.bundleId);
    const expected = [
      [f.buyerMoney, -10], [f.sellerMoney, 7], [f.buyerMoney, 3],
      [f.sellerGoods, -2], [f.buyerGoods, 2],
    ] as const;
    assertExactJournalLegMultiset(expected.map(([endpointKey, amount], index) => ({
      endpointKey, delta: exactFromNumber(amount), tick: 1, phase: 8,
      bundleId: sale!.bundleId!, transactionId: index === 2 ? tax!.transactionId : sale!.transactionId,
      reason: index === 2 ? "CONSUMPTION_TAX" : "MARKET_SALE",
    })), next.journal);
    for (const [key, amount] of before) {
      if (![f.buyerMoney, f.sellerMoney, f.buyerGoods, f.sellerGoods].includes(key)) {
        expect(after.get(key)).toEqual(amount);
      }
    }
    expect(original.snapshot()).toEqual(before);
    expect(original.receipts).toHaveLength(0);
    expect(original.journal).toHaveLength(0);
    expect(original.nextOrdinal).toBe(0);
    expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(before);
    // Detached observations cannot mutate the successor.
    (after as Map<string, unknown>).clear();
    expect(next.snapshot().get(f.buyerMoney)).toEqual(exactFromNumber(9));
  });

  it("refuses gross debit even when a same-bundle tax credit would fund the net", () => {
    const f = fixture(8);
    const original = createExactLocalSaleCandidate(f.world, 1, 8);
    const before = original.snapshot();
    expect(() => original.settle(f.allocation)).toThrow(/Insufficient exact gross opening stock/);
    expect(original.snapshot()).toEqual(before);
    expect(original.nextOrdinal).toBe(0);
    expect(original.receipts).toHaveLength(0);
    expect(original.journal).toHaveLength(0);
    const success = original.settle({ ...f.allocation, quantity: 1, consumptionTaxAmount: 1.5 });
    expect(success.nextOrdinal).toBe(2);
    expect(success.snapshot().get(f.buyerMoney)).toEqual(exactFromNumber(4.5));
  });

  it("carries nonrepresentable exact balances between transactions without a Number round-trip", () => {
    const f = fixture(1e7, 0);
    const original = createExactLocalSaleCandidate(f.world, 1, 8);
    const amount = exactFromNumber(1e-9);
    const a = { ...f.allocation, quantity: 1, buyerGrossUnitPrice: 1e-9,
      sellerNetUnitPrice: 1e-9, consumptionTaxAmount: 0 };
    const first = original.settle(a);
    const second = first.settle({ ...a, id: "candidate-sale-2" as MarketAllocation["id"] });
    const paid = exactAdd(amount, amount);
    expect(second.snapshot().get(f.buyerMoney)).toEqual(exactSubtract(exactFromNumber(1e7), paid));
    expect(second.snapshot().get(f.sellerMoney)).toEqual(paid);
    expect(exactCompare(second.snapshot().get(f.buyerMoney)!, exactFromNumber(1e7 - 2e-9))).not.toBe(0);
    expect(exactAdd(second.snapshot().get(f.buyerMoney)!, second.snapshot().get(f.sellerMoney)!))
      .toEqual(exactFromNumber(1e7));
    expect(second.nextOrdinal).toBe(2);
    expect(second.journal).toHaveLength(8);
    expect(first.journal).toHaveLength(4);
  });

  it("refuses duplicate identities, bad jurisdiction and exhausted ordinals atomically", () => {
    const f = fixture();
    const first = createExactLocalSaleCandidate(f.world, 1, 8).settle(f.allocation);
    const before = first.snapshot();
    // Enough residual stock for an otherwise valid second transaction.
    const smaller = { ...f.allocation, quantity: 1, consumptionTaxAmount: 1.5 };
    expect(() => first.settle(smaller)).toThrow(/Reused paid-sale bundle ID/);
    expect(() => first.settle({ ...smaller, destinationStateId: null })).toThrow(/topology or phase/);
    expect(first.snapshot()).toEqual(before);
    expect(first.receipts).toHaveLength(2);
    expect(first.journal).toHaveLength(5);
    expect(first.nextOrdinal).toBe(2);
    const exhausted = createExactLocalSaleCandidate(f.world, 1, 8, Number.MAX_SAFE_INTEGER);
    expect(() => exhausted.settle(f.allocation)).toThrow(/counter cannot reserve/);
    expect(exhausted.snapshot()).toEqual(captureLegacyLocalEndpointSnapshot(f.world));
    expect(exhausted.nextOrdinal).toBe(Number.MAX_SAFE_INTEGER);
    expect(exhausted.journal).toHaveLength(0);
  });
});
