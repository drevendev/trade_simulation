import { describe, expect, it, vi } from "vitest";
import * as receiptProjection from "./exactPaidSaleReceiptProjection";
import * as postingStage from "./exactPaidSalePostings";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import { exactAdd, exactCompare, exactFromNumber, exactNegate, exactSubtract } from "../domain/exactStockAmount";
import type { GoodId } from "../domain/id";
import { buildInitialWorld } from "./worldState";
import { computeLocalClearing, computeEffectiveDemand, computeSellableQuantity, type MarketAllocation } from "./marketClearing";
import { createMarketIntentId } from "./marketIntent";
import { createExactLocalSaleCandidate } from "./exactLocalSaleCandidate";
import { reserveMarketSettlementIdentity } from "./marketSettlement";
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
  const [productionUnitId, unit] = [...base.productionUnits].find(([, u]) =>
    u.seed.regionKey === region.seed.key)!;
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


function distinctBuyerFixture(buyerCash: number) {
  const f = fixture(7, 0);
  const a = f.allocation;
  const region = f.world.regions.get(a.regionId)!;
  const [cohortId, cohort] = [...f.world.cohorts].find(([, c]) =>
    c.seed.regionKey === region.seed.key)!;
  const cohorts = new Map(f.world.cohorts);
  cohorts.set(cohortId, { ...cohort,
    wallet: new Map(cohort.wallet).set(a.marketCurrencyId, buyerCash),
    householdInventory: new Map(cohort.householdInventory).set(a.goodId, 0) });
  return { ...f, world: { ...f.world, cohorts },
    allocation: { ...a, buyer: { type: "COHORT" as const, cohortId } },
    treasuryMoney: f.buyerMoney,
    buyerMoney: JSON.stringify(["MONEY", "COHORT:"+cohortId, "WALLET", a.marketCurrencyId]),
    buyerGoods: JSON.stringify(["GOOD", "COHORT:"+cohortId, "GENERAL", a.goodId]),
  };
}

function clearedSale(f: ReturnType<typeof fixture>, price: number, rate: number): MarketAllocation {
  const a = f.allocation;
  const gross = price + price * rate;
  const common = { regionId: a.regionId, goodId: a.goodId, desiredQuantity: 1, sourcePlanId: "precision" };
  const counter = { value: 0 };
  const allocations = computeLocalClearing({
    marketId: a.marketId, regionId: a.regionId, goodId: a.goodId, pass: a.pass,
    marketCurrencyId: a.marketCurrencyId,
    buyerIntents: [{ ...common, id: createMarketIntentId("mi:precision-buy"), actor: a.buyer,
      side: "BUY", purpose: a.buyer.type === "COHORT" ? "CONSUMPTION" : "PUBLIC_PROCUREMENT",
      maxSpend: gross, inventoryBucket: "GENERAL" }],
    sellerIntents: [{ ...common, id: createMarketIntentId("mi:precision-sell"), actor: a.seller,
      side: "SELL", purpose: "INVENTORY_REBALANCE", inventoryBucket: "OUTPUT" }],
    computeEffectiveDemand: (intent, grossPrice) => computeEffectiveDemand(intent, grossPrice),
    computeSellableQuantity: intent => computeSellableQuantity(intent, 4),
    computeGrossUnitPrice: (_intent, net) => net + net * rate,
    getTaxationInfo: () => ({ destinationStateId: a.destinationStateId, assessedTaxRate: rate,
      collectionEfficiency: 1 }),
  }, new Map(), price, 1e-8, counter);
  expect(allocations).toHaveLength(1);
  expect(counter.value).toBe(1);
  expect(allocations[0]!.quantity).toBe(1);
  return allocations[0]!;
}

describe("isolated exact local paid-sale candidate (#798)", () => {
  it.each([
    [1e15, 6.25e-17, 1e15, 0.0625],
    [1e15, 1.25e-16, 1e15 + 0.125, 0.125],
    [1e12, 6.25e-14, 1e12 + 0.0625, 0.0625],
    [0.2, 0.5, 0.2 + 0.1, 0.1],
  ])("conserves a real clearing allocation at price %s and rate %s", (price, rate, gross, tax) => {
    const f = fixture(gross, 0);
    const allocation = clearedSale(f, price, rate);
    expect(allocation.buyerGrossUnitPrice).toBe(gross);
    expect(allocation.consumptionTaxAmount).toBe(tax);
    const original = createExactLocalSaleCandidate(f.world, 1, 8);
    const before = original.snapshot();
    const next = original.settle(allocation);
    const net = exactSubtract(exactFromNumber(gross), exactFromNumber(tax));
    expect(next.snapshot().get(f.buyerMoney)).toEqual(exactFromNumber(tax));
    expect(next.snapshot().get(f.sellerMoney)).toEqual(net);
    expect(next.snapshot().get(f.buyerGoods)).toEqual(exactFromNumber(1));
    expect(next.snapshot().get(f.sellerGoods)).toEqual(exactFromNumber(3));
    expect(next.nextOrdinal).toBe(2);
    expect(next.receipts.map(r => [r.type, r.moneyAmount]))
      .toEqual([["MARKET_SALE", price === 0.2 ? gross - tax : price], ["CONSUMPTION_TAX", tax]]);
    const [sale, taxReceipt] = next.receipts;
    expect(taxReceipt!.originatingTransactionId).toBe(sale!.transactionId);
    expect(taxReceipt!.bundleId).toBe(sale!.bundleId);
    const expected = [
      { endpointKey: f.buyerMoney, delta: exactNegate(exactFromNumber(gross)) },
      { endpointKey: f.sellerMoney, delta: net },
      { endpointKey: f.buyerMoney, delta: exactFromNumber(tax) },
      { endpointKey: f.sellerGoods, delta: exactFromNumber(-1) },
      { endpointKey: f.buyerGoods, delta: exactFromNumber(1) },
    ];
    assertExactJournalLegMultiset(expected.map((leg, index) => ({
      ...leg, tick: 1, phase: 8, bundleId: sale!.bundleId!,
      transactionId: index === 2 ? taxReceipt!.transactionId : sale!.transactionId,
      reason: index === 2 ? "CONSUMPTION_TAX" : "MARKET_SALE",
    })), next.journal);
    expect(original.snapshot()).toEqual(before);
    expect(original.receipts).toHaveLength(0);
    expect(original.journal).toHaveLength(0);
    expect(original.nextOrdinal).toBe(0);
    expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(before);
  });

  it("settles a half-ULP tax between three distinct owners without losing the tax", () => {
    const f = distinctBuyerFixture(1e15);
    const a = clearedSale(f, 1e15, 6.25e-17);
    expect(a.buyerGrossUnitPrice).toBe(1e15);
    expect(a.consumptionTaxAmount).toBe(0.0625);
    expect(new Set([f.buyerMoney, f.sellerMoney, f.treasuryMoney]).size).toBe(3);
    const original = createExactLocalSaleCandidate(f.world, 1, 8);
    const before = captureLegacyLocalEndpointSnapshot(f.world);
    expect(before.get(f.buyerMoney)).toEqual(exactFromNumber(1e15));
    expect(before.get(f.sellerMoney)).toEqual(exactFromNumber(0));
    expect(before.get(f.treasuryMoney)).toEqual(exactFromNumber(7));
    expect(before.get(f.buyerGoods)).toEqual(exactFromNumber(0));
    expect(before.get(f.sellerGoods)).toEqual(exactFromNumber(4));
    const next = original.settle(a);
    const gross = exactFromNumber(1e15);
    const tax = exactFromNumber(0.0625);
    const net = exactSubtract(gross, tax);
    const expected = new Map(before);
    expected.set(f.buyerMoney, exactFromNumber(0));
    expected.set(f.sellerMoney, net);
    expected.set(f.treasuryMoney, exactAdd(exactFromNumber(7), tax));
    expected.set(f.buyerGoods, exactFromNumber(1));
    expected.set(f.sellerGoods, exactFromNumber(3));
    expect(next.snapshot()).toEqual(expected);
    expect(next.nextOrdinal).toBe(2);
    expect(next.receipts).toHaveLength(2);
    const [sale, taxReceipt] = next.receipts;
    expect(sale).toMatchObject({ type: "MARKET_SALE", source: a.buyer,
      destination: a.seller, moneyAmount: 1e15, quantity: 1 });
    expect(taxReceipt).toMatchObject({ type: "CONSUMPTION_TAX", source: a.buyer,
      destination: { type: "STATE", stateId: a.destinationStateId },
      moneyAmount: 0.0625, originatingTransactionId: sale!.transactionId, bundleId: sale!.bundleId });
    expect(taxReceipt!.transactionId).not.toBe(sale!.transactionId);
    const legs = [
      { endpointKey: f.buyerMoney, delta: exactNegate(gross) },
      { endpointKey: f.sellerMoney, delta: net },
      { endpointKey: f.treasuryMoney, delta: tax },
      { endpointKey: f.sellerGoods, delta: exactFromNumber(-1) },
      { endpointKey: f.buyerGoods, delta: exactFromNumber(1) },
    ];
    expect(next.journal).toHaveLength(5);
    assertExactJournalLegMultiset(legs.map((leg, index) => ({
      ...leg, tick: 1, phase: 8, bundleId: sale!.bundleId!,
      transactionId: index === 2 ? taxReceipt!.transactionId : sale!.transactionId,
      reason: index === 2 ? "CONSUMPTION_TAX" : "MARKET_SALE",
    })), next.journal);
    expect(original.snapshot()).toEqual(before);
    expect(original.nextOrdinal).toBe(0);
    expect(original.receipts).toHaveLength(0);
    expect(original.journal).toHaveLength(0);
    expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(before);
  });

  it("rejects a distinct buyer's insufficient gross and preserves the candidate for retry", () => {
    const f = distinctBuyerFixture(1e15 - 0.125);
    const a = clearedSale(f, 1e15, 6.25e-17);
    const original = createExactLocalSaleCandidate(f.world, 1, 8);
    const before = original.snapshot();
    expect(() => original.settle(a)).toThrow(/Insufficient exact gross opening stock/);
    expect(original.snapshot()).toEqual(before);
    expect(original.nextOrdinal).toBe(0);
    expect(original.receipts).toHaveLength(0);
    expect(original.journal).toHaveLength(0);
    expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(before);
    // Retry the same allocation identity with an affordable, actually cleared sale.
    const retry = clearedSale(f, 1e12, 6.25e-14);
    expect(retry.id).toBe(a.id);
    const next = original.settle(retry);
    expect(next.nextOrdinal).toBe(2);
    expect(next.snapshot().get(f.buyerMoney)).toEqual(exactSubtract(
      before.get(f.buyerMoney)!, exactFromNumber(1e12 + 0.0625)));
    expect(next.snapshot().get(f.sellerMoney)).toEqual(exactFromNumber(1e12));
    expect(next.snapshot().get(f.treasuryMoney)).toEqual(exactAdd(
      before.get(f.treasuryMoney)!, exactFromNumber(0.0625)));
    expect(original.snapshot()).toEqual(before);
  });

  it("does not mistake an incompatible nominal net or unfunded gross for display rounding", () => {
    const f = fixture(1e15, 0);
    const a = clearedSale(f, 1e15, 6.25e-17);
    const original = createExactLocalSaleCandidate(f.world, 1, 8);
    const before = original.snapshot();
    expect(() => original.settle({ ...a, sellerNetUnitPrice: 1e15 - 0.25 }))
      .toThrow(/Nominal seller receipt incompatible/);
    expect(() => original.settle({ ...a, consumptionTaxAmount: -1 })).toThrow();
    expect(() => original.settle({ ...a, consumptionTaxAmount: 2e15 })).toThrow();
    const poor = fixture(1e15 - 0.125, 0);
    const unfunded = createExactLocalSaleCandidate(poor.world, 1, 8);
    const poorBefore = unfunded.snapshot();
    expect(() => unfunded.settle(a)).toThrow(/Insufficient exact gross opening stock/);
    for (const [candidate, snapshot] of [[original, before], [unfunded, poorBefore]] as const) {
      expect(candidate.snapshot()).toEqual(snapshot);
      expect(candidate.nextOrdinal).toBe(0);
      expect(candidate.journal).toHaveLength(0);
      expect(candidate.receipts).toHaveLength(0);
    }
    expect(original.settle(a).nextOrdinal).toBe(2);
  });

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

  it("conserves the required 1000 micro-payments with actual candidate stocks and receipts", () => {
    const count = 1000;
    const f = fixture(1e7, 0, count);
    const original = createExactLocalSaleCandidate(f.world, 1, 8);
    const opening = original.snapshot();
    let candidate = original;
    let legacyBuyer = 1e7;
    let legacySeller = 0;
    for (let i = 0; i < count; i++) {
      candidate = candidate.settle({
        ...f.allocation, id: `micro-sale-${i}` as MarketAllocation["id"],
        quantity: 1, buyerGrossUnitPrice: 1e-9,
        sellerNetUnitPrice: 1e-9, consumptionTaxAmount: 0,
      });
      legacyBuyer -= 1e-9;
      legacySeller += 1e-9;
    }
    // Independent integer oracle: binary64(1e-9) = 4835703278458517 * 2^-82.
    // Normalize 1000 such transfers without using the production arithmetic.
    const expected = new Map(opening);
    expected.set(f.buyerMoney, { coefficient: 6044629098072541410621072685375n, exponent: -79 });
    expected.set(f.sellerMoney, { coefficient: 604462909807314625n, exponent: -79 });
    expected.set(f.buyerGoods, exactFromNumber(count));
    expected.set(f.sellerGoods, exactFromNumber(0));
    expect(candidate.snapshot()).toEqual(expected);
    expect(exactAdd(candidate.snapshot().get(f.buyerMoney)!,
      candidate.snapshot().get(f.sellerMoney)!)).toEqual(exactFromNumber(1e7));
    // Decode the legacy results separately so Number addition cannot hide drift.
    const legacyResidual = exactSubtract(exactAdd(exactFromNumber(legacyBuyer),
      exactFromNumber(legacySeller)), exactFromNumber(1e7));
    expect(legacyResidual.coefficient).not.toBe(0n);
    expect(candidate.nextOrdinal).toBe(count);
    expect(candidate.receipts).toHaveLength(count);
    expect(new Set(candidate.receipts.map(r => r.transactionId)).size).toBe(count);
    expect(new Set(candidate.receipts.map(r => r.bundleId)).size).toBe(count);
    const expectedLegs = candidate.receipts.flatMap(receipt => [
      { endpointKey: f.buyerMoney, delta: exactFromNumber(-1e-9) },
      { endpointKey: f.sellerMoney, delta: exactFromNumber(1e-9) },
      { endpointKey: f.sellerGoods, delta: exactFromNumber(-1) },
      { endpointKey: f.buyerGoods, delta: exactFromNumber(1) },
    ].map(leg => ({
      ...leg, transactionId: receipt.transactionId, bundleId: receipt.bundleId!,
      tick: 1, phase: 8, reason: "MARKET_SALE" as const,
    })));
    expect(candidate.journal).toHaveLength(count * 4);
    assertExactJournalLegMultiset(expectedLegs, candidate.journal);
    expect(original.snapshot()).toEqual(opening);
    expect(original.nextOrdinal).toBe(0);
    expect(original.receipts).toHaveLength(0);
    expect(original.journal).toHaveLength(0);
    expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(opening);
  }, 30_000);

  it("preserves the smallest positive binary64 payment and rejects positive product underflow", () => {
    const f = fixture(Number.MIN_VALUE, 0);
    const original = createExactLocalSaleCandidate(f.world, 1, 8, 7);
    const opening = original.snapshot();
    const a = { ...f.allocation, quantity: 1, buyerGrossUnitPrice: Number.MIN_VALUE,
      sellerNetUnitPrice: Number.MIN_VALUE, consumptionTaxAmount: 0 };
    // A positive nominal product below the representable range must not become
    // a free goods transfer, even though its rounded Number result is zero.
    expect(() => original.settle({ ...a, quantity: 0.5 })).toThrow();
    expect(original.snapshot()).toEqual(opening);
    expect(original.receipts).toHaveLength(0);
    expect(original.journal).toHaveLength(0);
    expect(original.nextOrdinal).toBe(7);

    const next = original.settle(a);
    const expected = new Map(opening);
    expected.set(f.buyerMoney, { coefficient: 0n, exponent: 0 });
    expected.set(f.sellerMoney, { coefficient: 1n, exponent: -1074 });
    expected.set(f.buyerGoods, exactFromNumber(1));
    expected.set(f.sellerGoods, exactFromNumber(3));
    expect(next.snapshot()).toEqual(expected);
    expect(next.nextOrdinal).toBe(8);
    expect(next.receipts).toHaveLength(1);
    expect(next.receipts[0]).toMatchObject({
      transactionId: "tx:1:8:market-sale:7", moneyAmount: Number.MIN_VALUE, quantity: 1,
    });
    expect(next.journal.map(leg => [leg.endpointKey, leg.delta])).toEqual([
      [f.buyerMoney, { coefficient: -1n, exponent: -1074 }],
      [f.sellerMoney, { coefficient: 1n, exponent: -1074 }],
      [f.sellerGoods, exactFromNumber(-1)],
      [f.buyerGoods, exactFromNumber(1)],
    ]);
    expect(original.snapshot()).toEqual(opening);
    expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(opening);
  });

  it("rejects nominal product overflow and exact closing overflow without consuming identities", () => {
    const f = fixture(2, Number.MAX_VALUE);
    const original = createExactLocalSaleCandidate(f.world, 1, 8, 11);
    const opening = original.snapshot();
    // Finite operands can still produce a nonfinite nominal transfer.
    expect(() => original.settle({ ...f.allocation, quantity: 2,
      buyerGrossUnitPrice: Number.MAX_VALUE, sellerNetUnitPrice: Number.MAX_VALUE,
      consumptionTaxAmount: 0 })).toThrow();
    const a = { ...f.allocation, quantity: 1, buyerGrossUnitPrice: 1,
      sellerNetUnitPrice: 1, consumptionTaxAmount: 0 };
    // The rounded Number view would hide this strictly out-of-range closing.
    expect(Number.MAX_VALUE + 1).toBe(Number.MAX_VALUE);
    expect(() => original.settle(a)).toThrow(/outside the finite binary64 storage range/);
    expect(original.snapshot()).toEqual(opening);
    expect(original.receipts).toHaveLength(0);
    expect(original.journal).toHaveLength(0);
    expect(original.nextOrdinal).toBe(11);
    expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(opening);

    // Reuse the same allocation identity with a valid seller closing at the
    // exact maximum: full tax credits the distinct treasury endpoint instead.
    const next = original.settle({ ...a, sellerNetUnitPrice: 0, consumptionTaxAmount: 1 });
    const expected = new Map(opening);
    expected.set(f.buyerGoods, exactFromNumber(1));
    expected.set(f.sellerGoods, exactFromNumber(3));
    expect(next.snapshot()).toEqual(expected);
    expect(next.nextOrdinal).toBe(13);
    expect(next.receipts.map(r => [r.transactionId, r.moneyAmount])).toEqual([
      ["tx:1:8:market-sale:11", 0], ["tx:1:8:consumption-tax:12", 1],
    ]);
    expect(next.journal).toHaveLength(5);
    expect(original.snapshot()).toEqual(opening);
    expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(opening);
  });

  it("conserves a half-ULP payment at 1e12 and preserves ordering across shuffled registries", () => {
    const f = distinctBuyerFixture(1e12);
    const reverse = <K, V>(map: ReadonlyMap<K, V>) => new Map([...map].reverse());
    const shuffled = { ...f.world, regions: reverse(f.world.regions),
      markets: reverse(f.world.markets), currencies: reverse(f.world.currencies),
      cohorts: reverse(f.world.cohorts), clans: reverse(f.world.clans),
      states: reverse(f.world.states), productionUnits: reverse(f.world.productionUnits) };
    // Negative control: verify that this is a genuinely different insertion order.
    expect([...shuffled.cohorts.keys()]).not.toEqual([...f.world.cohorts.keys()]);
    const payment = 2 ** -14;
    expect(1e12 - payment).toBe(1e12);
    const a = { ...f.allocation, quantity: 1, buyerGrossUnitPrice: payment,
      sellerNetUnitPrice: payment, consumptionTaxAmount: 0 };
    const b = { ...a, id: "half-ulp-second-sale" as MarketAllocation["id"] };
    const original = createExactLocalSaleCandidate(f.world, 1, 8, 17);
    const reordered = createExactLocalSaleCandidate(shuffled, 1, 8, 17);
    const opening = original.snapshot();
    expect([...reordered.snapshot()]).toEqual([...opening]);
    const first = original.settle(a);
    const expected = new Map(opening);
    // Independent integer oracle: 10^12 * 2^14 - 1, no Number debit.
    expected.set(f.buyerMoney, { coefficient: 16383999999999999n, exponent: -14 });
    expected.set(f.sellerMoney, { coefficient: 1n, exponent: -14 });
    expected.set(f.buyerGoods, exactFromNumber(1));
    expected.set(f.sellerGoods, exactFromNumber(3));
    expect(first.snapshot()).toEqual(expected);
    expect(first.nextOrdinal).toBe(18);
    const second = first.settle(b);
    expected.set(f.buyerMoney, { coefficient: 8191999999999999n, exponent: -13 });
    expected.set(f.sellerMoney, { coefficient: 1n, exponent: -13 });
    expected.set(f.buyerGoods, exactFromNumber(2));
    expected.set(f.sellerGoods, exactFromNumber(2));
    expect(second.snapshot()).toEqual(expected);
    const replay = reordered.settle(a).settle(b);
    expect([...replay.snapshot()]).toEqual([...second.snapshot()]);
    expect(replay.journal).toEqual(second.journal);
    expect(replay.receipts).toEqual(second.receipts);
    expect(second.receipts.map(r => r.transactionId)).toEqual([
      "tx:1:8:market-sale:17", "tx:1:8:market-sale:18",
    ]);
    expect(second.nextOrdinal).toBe(19);
    expect(second.journal).toHaveLength(8);
    expect(original.snapshot()).toEqual(opening);
    expect(reordered.snapshot()).toEqual(opening);
    expect(original.nextOrdinal).toBe(17);
    expect(reordered.nextOrdinal).toBe(17);
    expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(opening);
    expect(captureLegacyLocalEndpointSnapshot(shuffled)).toEqual(opening);
  });

  it("rejects gross-only product underflow and overflow before publishing any effect", () => {
    const f = distinctBuyerFixture(2);
    const original = createExactLocalSaleCandidate(f.world, 1, 8, 23);
    const opening = original.snapshot();
    // Net is exactly zero in both cases; the seller-net guard cannot mask
    // either gross validation failure (SLOPSTER boundary sensitivity).
    const a = { ...f.allocation, sellerNetUnitPrice: 0, consumptionTaxAmount: 0 };
    const assertUnchanged = () => {
      expect(original.snapshot()).toEqual(opening);
      expect(original.journal).toHaveLength(0);
      expect(original.receipts).toHaveLength(0);
      expect(original.nextOrdinal).toBe(23);
      expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(opening);
    };
    expect(() => original.settle({ ...a, quantity: 0.5,
      buyerGrossUnitPrice: Number.MIN_VALUE })).toThrow(/requires positive gross and quantity/);
    assertUnchanged();
    expect(() => original.settle({ ...a, quantity: 2,
      buyerGrossUnitPrice: Number.MAX_VALUE })).toThrow(/input must be a finite number/);
    assertUnchanged();
    const next = original.settle({ ...a, quantity: 1,
      buyerGrossUnitPrice: 1, consumptionTaxAmount: 1 });
    const expected = new Map(opening);
    expected.set(f.buyerMoney, exactFromNumber(1));
    expected.set(f.treasuryMoney, exactFromNumber(8));
    expected.set(f.buyerGoods, exactFromNumber(1));
    expected.set(f.sellerGoods, exactFromNumber(3));
    expect(next.snapshot()).toEqual(expected);
    expect(next.receipts.map(r => [r.transactionId, r.moneyAmount])).toEqual([
      ["tx:1:8:market-sale:23", 0], ["tx:1:8:consumption-tax:24", 1],
    ]);
    expect(next.nextOrdinal).toBe(25);
    expect(next.journal).toHaveLength(5);
    assertUnchanged();
  });

  it("nets a same-owner same-bucket goods alias only after gross funding and stock authorization", () => {
    const f = fixture(16, 10, 4);
    const a: MarketAllocation = { ...f.allocation, buyer: f.allocation.seller,
      buyerInventoryBucket: "OUTPUT" };
    const original = createExactLocalSaleCandidate(f.world, 1, 8, 31);
    const opening = original.snapshot();
    expect(opening.get(f.sellerMoney)).toEqual(exactFromNumber(10));
    expect(opening.get(f.sellerGoods)).toEqual(exactFromNumber(4));
    expect(opening.get(f.buyerMoney)).toEqual(exactFromNumber(16));
    const unchanged = () => {
      expect(original.snapshot()).toEqual(opening);
      expect(original.receipts).toHaveLength(0);
      expect(original.journal).toHaveLength(0);
      expect(original.nextOrdinal).toBe(31);
      expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(opening);
    };
    // Net-zero wallet movement does not authorize an unfunded gross debit.
    expect(() => original.settle({ ...a, buyerGrossUnitPrice: 6,
      sellerNetUnitPrice: 6, consumptionTaxAmount: 0 }))
      .toThrow(/Insufficient exact gross opening stock/);
    unchanged();
    // Likewise net-zero inventory movement does not authorize five units
    // when the same physical endpoint contains only four.
    expect(() => original.settle({ ...a, quantity: 5, buyerGrossUnitPrice: 1,
      sellerNetUnitPrice: 1, consumptionTaxAmount: 0 }))
      .toThrow(/Insufficient exact gross opening stock/);
    unchanged();

    // Retry the same allocation identity with funded gross and goods.
    const next = original.settle(a);
    const expected = new Map(opening);
    expected.set(f.sellerMoney, exactFromNumber(7));
    expected.set(f.buyerMoney, exactFromNumber(19));
    expect(next.snapshot()).toEqual(expected);
    expect(next.nextOrdinal).toBe(33);
    expect(next.receipts.map(r => [r.transactionId, r.moneyAmount])).toEqual([
      ["tx:1:8:market-sale:31", 7], ["tx:1:8:consumption-tax:32", 3],
    ]);
    // Do not collapse the alias legs even when their net is zero.
    expect(next.journal.map(l => [l.endpointKey, l.delta, l.transactionId])).toEqual([
      [f.sellerMoney, exactFromNumber(-10), "tx:1:8:market-sale:31"],
      [f.sellerMoney, exactFromNumber(7), "tx:1:8:market-sale:31"],
      [f.buyerMoney, exactFromNumber(3), "tx:1:8:consumption-tax:32"],
      [f.sellerGoods, exactFromNumber(-2), "tx:1:8:market-sale:31"],
      [f.sellerGoods, exactFromNumber(2), "tx:1:8:market-sale:31"],
    ]);
    unchanged();
  });

  it("refuses unknown physical owners and invalid buckets before reserving IDs", () => {
    const f = distinctBuyerFixture(16);
    const a = f.allocation;
    const original = createExactLocalSaleCandidate(f.world, 1, 8, 41);
    const opening = captureLegacyLocalEndpointSnapshot(f.world);
    const missingBuyer = { type: "COHORT",
      cohortId: "cohort:missing-candidate-owner" } as MarketAllocation["buyer"];
    const missingSeller = { type: "PRODUCTION_UNIT",
      productionUnitId: "pu:missing-candidate-owner" } as MarketAllocation["seller"];
    const unchanged = () => {
      expect(original.snapshot()).toEqual(opening);
      expect(original.journal).toHaveLength(0);
      expect(original.receipts).toHaveLength(0);
      expect(original.nextOrdinal).toBe(41);
      expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(opening);
    };
    // Valid amounts and topology, but a debit from an absent physical owner.
    expect(() => original.settle({ ...a, buyer: missingBuyer }))
      .toThrow(/Insufficient exact gross opening stock/);
    unchanged();
    // Independently validate owner/bucket compatibility, not just funds.
    expect(() => original.settle({ ...a, buyerInventoryBucket: "OUTPUT" }))
      .toThrow(/Invalid paid-sale inventory bucket/);
    unchanged();
    expect(() => original.settle({ ...a, sellerInventoryBucket: "GENERAL" }))
      .toThrow(/Invalid paid-sale inventory bucket/);
    unchanged();
    expect(() => original.settle({ ...a, seller: missingSeller }))
      .toThrow(/Insufficient exact gross opening stock/);
    unchanged();

    // All rejected proposals reuse a.id. The valid retry still gets IDs 41–42.
    const next = original.settle(a);
    const expected = new Map(opening);
    expected.set(f.buyerMoney, exactFromNumber(6));
    expected.set(f.sellerMoney, exactFromNumber(7));
    expected.set(f.treasuryMoney, exactFromNumber(10));
    expected.set(f.buyerGoods, exactFromNumber(2));
    expected.set(f.sellerGoods, exactFromNumber(2));
    expect(next.snapshot()).toEqual(expected);
    expect(next.receipts.map(r => [r.transactionId, r.moneyAmount])).toEqual([
      ["tx:1:8:market-sale:41", 7], ["tx:1:8:consumption-tax:42", 3],
    ]);
    expect(next.journal).toHaveLength(5);
    expect(next.nextOrdinal).toBe(43);
    unchanged();
  });

  it("refuses funded nonlocal cohort and production-unit owners on both sides", () => {
    const f = distinctBuyerFixture(16);
    const a = f.allocation;
    const region = f.world.regions.get(a.regionId)!;
    const [remoteUnitId, remoteUnit] = [...f.world.productionUnits].find(([, u]) =>
      u.seed.regionKey !== region.seed.key)!;
    const [remoteCohortId, remoteCohort] = [...f.world.cohorts].find(([, c]) =>
      c.seed.regionKey !== region.seed.key)!;
    const productionUnits = new Map(f.world.productionUnits);
    productionUnits.set(remoteUnitId, { ...remoteUnit,
      wallet: new Map(remoteUnit.wallet).set(a.marketCurrencyId, 16),
      outputInventory: new Map(remoteUnit.outputInventory).set(a.goodId, 4) });
    const cohorts = new Map(f.world.cohorts);
    cohorts.set(remoteCohortId, { ...remoteCohort,
      wallet: new Map(remoteCohort.wallet).set(a.marketCurrencyId, 16),
      householdInventory: new Map(remoteCohort.householdInventory).set(a.goodId, 4) });
    const world = { ...f.world, productionUnits, cohorts };
    const remoteProducer = { type: "PRODUCTION_UNIT" as const, productionUnitId: remoteUnitId };
    const remoteHousehold = { type: "COHORT" as const, cohortId: remoteCohortId };
    const opening = captureLegacyLocalEndpointSnapshot(world);
    for (const [owner, bucket] of [
      ["PU:" + remoteUnitId, "OUTPUT"], ["COHORT:" + remoteCohortId, "GENERAL"],
    ] as const) {
      expect(opening.get(JSON.stringify(["MONEY", owner, "WALLET", a.marketCurrencyId])))
        .toEqual(exactFromNumber(16));
      expect(opening.get(JSON.stringify(["GOOD", owner, bucket, a.goodId])))
        .toEqual(exactFromNumber(4));
    }
    const original = createExactLocalSaleCandidate(world, 1, 8, 91);
    const proposals: MarketAllocation[] = [
      { ...a, buyer: remoteProducer, buyerInventoryBucket: "INPUT" },
      { ...a, seller: remoteProducer, sellerInventoryBucket: "OUTPUT" },
      { ...a, buyer: remoteHousehold, buyerInventoryBucket: "GENERAL" },
      { ...a, seller: remoteHousehold, sellerInventoryBucket: "GENERAL" },
    ];
    const unchanged = () => {
      expect(original.snapshot()).toEqual(opening);
      expect(original.nextOrdinal).toBe(91);
      expect(original.receipts).toHaveLength(0);
      expect(original.journal).toHaveLength(0);
      expect(captureLegacyLocalEndpointSnapshot(world)).toEqual(opening);
    };
    for (const proposal of proposals) {
      expect(() => original.settle(proposal)).toThrow(/Exact local sale owner\/Region mismatch/);
      unchanged();
    }
    // A real local cohort and production unit still settle the same allocation
    // using the same ordinal; no new restriction is imposed on State stock.
    const next = original.settle(a);
    const expected = new Map(opening);
    expected.set(f.buyerMoney, exactFromNumber(6));
    expected.set(f.sellerMoney, exactFromNumber(7));
    expected.set(f.treasuryMoney, exactFromNumber(10));
    expected.set(f.buyerGoods, exactFromNumber(2));
    expected.set(f.sellerGoods, exactFromNumber(2));
    expect(next.snapshot()).toEqual(expected);
    expect(next.receipts.map(r => [r.transactionId, r.moneyAmount])).toEqual([
      ["tx:1:8:market-sale:91", 7], ["tx:1:8:consumption-tax:92", 3],
    ]);
    expect(next.nextOrdinal).toBe(93);
    unchanged();
  });

  it("refuses a tax credit to an absent treasury despite matching frozen jurisdiction", () => {
    const f = distinctBuyerFixture(16);
    const a = f.allocation;
    const states = new Map(f.world.states);
    expect(states.delete(a.destinationStateId!)).toBe(true);
    const world = { ...f.world, states };
    // The Region still names the beneficiary, but no physical treasury exists.
    expect(world.regions.get(a.regionId)!.controllerStateId).toBe(a.destinationStateId);
    const opening = captureLegacyLocalEndpointSnapshot(world);
    expect(opening.has(f.treasuryMoney)).toBe(false);
    expect(opening.get(f.buyerMoney)).toEqual(exactFromNumber(16));
    expect(opening.get(f.sellerGoods)).toEqual(exactFromNumber(4));
    const original = createExactLocalSaleCandidate(world, 1, 8, 51);
    // Buyer and seller endpoints are funded; only the positive tax credit
    // targets an absent physical endpoint. Gross-debit checks cannot catch it.
    expect(() => original.settle(a)).toThrow("Unknown exact posting endpoint: " + f.treasuryMoney);
    expect(original.snapshot()).toEqual(opening);
    expect(original.journal).toHaveLength(0);
    expect(original.receipts).toHaveLength(0);
    expect(original.nextOrdinal).toBe(51);
    expect(captureLegacyLocalEndpointSnapshot(world)).toEqual(opening);
  });

  it("refuses missing, duplicate and altered projected receipts before publishing a successor", () => {
    const f = distinctBuyerFixture(16);
    const original = createExactLocalSaleCandidate(f.world, 1, 8, 61);
    const opening = captureLegacyLocalEndpointSnapshot(f.world);
    const valid = original.settle(f.allocation);
    const [sale, tax] = valid.receipts;
    expect(sale).toBeDefined();
    expect(tax).toBeDefined();
    const { amount: _missingAmount, ...missingAmount } = sale!;
    const corruptions = [
      { records: [tax!, sale!], error: /receipt (owner|field) mismatch/ },
      { records: [{ ...sale!, transactionId: tax!.transactionId }, tax!], error: /receipt field mismatch/ },
      { records: [sale!, { ...tax!, bundleId: String(tax!.bundleId) + ":forged" } as NonNullable<typeof tax>], error: /receipt field mismatch/ },
      { records: [missingAmount as NonNullable<typeof sale>, tax!], error: /receipt field mismatch/ },
      { records: [{ ...sale!, unexpectedScalar: 1 }, tax!], error: /receipt field mismatch/ },
      { records: [sale!], error: /receipt count mismatch/ },
      { records: [sale!, tax!, tax!], error: /receipt count mismatch/ },
      { records: [sale!, sale!], error: /receipt (owner|field) mismatch/ },
      { records: [sale!, { ...tax!, destination: f.allocation.seller }], error: /receipt owner mismatch/ },
      { records: [sale!, { ...tax!, originatingTransactionId: tax!.transactionId }], error: /receipt field mismatch/ },
      { records: [{ ...sale!, moneyAmount: 8, amount: 8 }, tax!], error: /receipt field mismatch/ },
      { records: [{ ...sale!, quantity: 3 }, tax!], error: /receipt field mismatch/ },
      { records: [sale!, { ...tax!, taxAmount: 2 }], error: /receipt field mismatch/ },
      { records: [{ ...sale!, phase: 4 }, tax!], error: /receipt field mismatch/ },
    ];
    const projector = vi.spyOn(receiptProjection, "projectExactPaidSaleReceipts");
    try {
      for (const { records, error } of corruptions) {
        projector.mockReturnValueOnce(records);
        expect(() => original.settle(f.allocation)).toThrow(error);
        expect(original.snapshot()).toEqual(opening);
        expect(original.journal).toHaveLength(0);
        expect(original.receipts).toHaveLength(0);
        expect(original.nextOrdinal).toBe(61);
        expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(opening);
      }
      expect(projector).toHaveBeenCalledTimes(corruptions.length);
    } finally {
      projector.mockRestore();
    }
    const retry = original.settle(f.allocation);
    expect(retry.snapshot()).toEqual(valid.snapshot());
    expect(retry.journal).toEqual(valid.journal);
    expect(retry.receipts).toEqual(valid.receipts);
    expect(retry.receipts.map(r => [r.transactionId, r.moneyAmount])).toEqual([
      ["tx:1:8:market-sale:61", 7], ["tx:1:8:consumption-tax:62", 3],
    ]);
    expect(retry.nextOrdinal).toBe(63);
    expect(original.snapshot()).toEqual(opening);
    expect(original.nextOrdinal).toBe(61);
  });

  it("refuses missing or extra receipts for an untaxed sale without consuming its identity", () => {
    const f = distinctBuyerFixture(16);
    const allocation = { ...f.allocation, sellerNetUnitPrice: 5, consumptionTaxAmount: 0 };
    const original = createExactLocalSaleCandidate(f.world, 1, 8, 67);
    const opening = captureLegacyLocalEndpointSnapshot(f.world);
    const valid = original.settle(allocation);
    expect(valid.receipts).toHaveLength(1);
    expect(valid.receipts[0]!.type).toBe("MARKET_SALE");
    const taxed = original.settle(f.allocation);
    expect(taxed.receipts).toHaveLength(2);
    const projector = vi.spyOn(receiptProjection, "projectExactPaidSaleReceipts");
    try {
      for (const records of [[], [valid.receipts[0]!, taxed.receipts[1]!]]) {
        projector.mockReturnValueOnce(records);
        expect(() => original.settle(allocation)).toThrow(/receipt count mismatch/);
        expect(original.snapshot()).toEqual(opening);
        expect(original.journal).toHaveLength(0);
        expect(original.receipts).toHaveLength(0);
        expect(original.nextOrdinal).toBe(67);
        expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(opening);
      }
      expect(projector).toHaveBeenCalledTimes(2);
    } finally {
      projector.mockRestore();
    }
    const retry = original.settle(allocation);
    const expected = new Map(opening);
    expected.set(f.buyerMoney, exactFromNumber(6));
    expected.set(f.sellerMoney, exactFromNumber(10));
    expected.set(f.buyerGoods, exactFromNumber(2));
    expected.set(f.sellerGoods, exactFromNumber(2));
    expect(retry.snapshot()).toEqual(expected);
    expect(retry.journal).toEqual(valid.journal);
    expect(retry.journal).toHaveLength(4);
    expect(retry.receipts).toEqual(valid.receipts);
    expect(retry.receipts.map(r => [r.transactionId, r.moneyAmount])).toEqual([
      ["tx:1:8:market-sale:67", 10],
    ]);
    expect(retry.nextOrdinal).toBe(68);
    expect(original.snapshot()).toEqual(opening);
    expect(original.nextOrdinal).toBe(67);
  });

  it("refuses balanced sub-ULP journal forgeries invisible in Number receipts", () => {
    const f = distinctBuyerFixture(16);
    const original = createExactLocalSaleCandidate(f.world, 1, 8, 71);
    const opening = captureLegacyLocalEndpointSnapshot(f.world);
    const valid = original.settle(f.allocation);
    const tiny = exactFromNumber(2 ** -60);
    const stage = postingStage.stageExactPaidSalePostings;
    const stager = vi.spyOn(postingStage, "stageExactPaidSalePostings");
    try {
      // Preserve exact net conservation, ownership, order and all Number
      // receipt fields, but forge the admitted money or goods transfer size.
      for (const [debit, credit] of [[0, 1], [3, 4]] as const) {
        stager.mockImplementationOnce(input => {
          const legs = stage(input);
          expect(legs).toHaveLength(5);
          return legs.map((leg, index) => index === debit
            ? { ...leg, delta: exactSubtract(leg.delta, tiny) }
            : index === credit ? { ...leg, delta: exactAdd(leg.delta, tiny) } : leg);
        });
        expect(() => original.settle(f.allocation)).toThrow(/Unexpected exact journal leg/);
        expect(original.snapshot()).toEqual(opening);
        expect(original.journal).toHaveLength(0);
        expect(original.receipts).toHaveLength(0);
        expect(original.nextOrdinal).toBe(71);
        expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(opening);
      }
      expect(stager).toHaveBeenCalledTimes(2);
    } finally {
      stager.mockRestore();
    }
    const retry = original.settle(f.allocation);
    expect(retry.snapshot()).toEqual(valid.snapshot());
    expect(retry.journal).toEqual(valid.journal);
    expect(retry.receipts).toEqual(valid.receipts);
    expect(retry.receipts.map(r => [r.transactionId, r.moneyAmount])).toEqual([
      ["tx:1:8:market-sale:71", 7], ["tx:1:8:consumption-tax:72", 3],
    ]);
    expect(retry.nextOrdinal).toBe(73);
    expect(original.snapshot()).toEqual(opening);
    expect(original.nextOrdinal).toBe(71);
  });

  it("rejects forged offsetting alias legs even when the real receipt projection is unchanged", () => {
    const f = fixture(16, 20, 4);
    const allocation: MarketAllocation = { ...f.allocation,
      buyer: f.allocation.seller, buyerInventoryBucket: "OUTPUT",
      sellerNetUnitPrice: 5, consumptionTaxAmount: 0 };
    const original = createExactLocalSaleCandidate(f.world, 1, 8, 81);
    const opening = captureLegacyLocalEndpointSnapshot(f.world);
    const valid = original.settle(allocation);
    const ids = reserveMarketSettlementIdentity(allocation, 1, 8, 81, false);
    const tiny = exactFromNumber(2 ** -60);
    expect(opening.get(f.sellerMoney)).toEqual(exactFromNumber(20));
    expect(opening.get(f.sellerGoods)).toEqual(exactFromNumber(4));
    expect(valid.snapshot()).toEqual(opening);
    expect(valid.journal).toHaveLength(4);
    expect(valid.receipts).toHaveLength(1);
    const stage = postingStage.stageExactPaidSalePostings;
    const project = receiptProjection.projectExactPaidSaleReceipts;
    const stager = vi.spyOn(postingStage, "stageExactPaidSalePostings");
    try {
      for (const [debit, credit] of [[0, 1], [2, 3]] as const) {
        stager.mockImplementationOnce(input => {
          const clean = stage(input);
          const forged = clean.map((leg, index) => index === debit
            ? { ...leg, delta: exactSubtract(leg.delta, tiny) }
            : index === credit ? { ...leg, delta: exactAdd(leg.delta, tiny) } : leg);
          expect(forged[debit]!.delta).not.toEqual(clean[debit]!.delta);
          expect(forged[credit]!.delta).not.toEqual(clean[credit]!.delta);
          expect(exactAdd(forged[debit]!.delta, forged[credit]!.delta)).toEqual(exactFromNumber(0));
          expect(project(forged, allocation, ids, 1, 8)).toEqual(valid.receipts);
          return forged;
        });
        expect(() => original.settle(allocation)).toThrow(/Unexpected exact journal leg/);
        expect(original.snapshot()).toEqual(opening);
        expect(original.journal).toHaveLength(0);
        expect(original.receipts).toHaveLength(0);
        expect(original.nextOrdinal).toBe(81);
        expect(captureLegacyLocalEndpointSnapshot(f.world)).toEqual(opening);
      }
      expect(stager).toHaveBeenCalledTimes(2);
    } finally {
      stager.mockRestore();
    }
    const retry = original.settle(allocation);
    expect(retry.snapshot()).toEqual(opening);
    expect(retry.journal).toEqual(valid.journal);
    expect(retry.receipts).toEqual(valid.receipts);
    expect(retry.receipts.map(r => [r.transactionId, r.moneyAmount])).toEqual([
      ["tx:1:8:market-sale:81", 10],
    ]);
    expect(retry.nextOrdinal).toBe(82);
    expect(original.nextOrdinal).toBe(81);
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
