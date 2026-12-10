import { describe, expect, it } from "vitest";

import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { GoodId, ProductionUnitId, RegionId } from "../domain/id";
import { createMarketAllocationId } from "./marketClearing";
import { createMarketIntentId, type MarketIntent } from "./marketIntent";
import { mainMarketIntents, phase4ProcurementHandler, type M4ClosedEconomyOptions } from "./m4ClosedEconomyOrchestrator";
import { createPhase8Handler } from "./phase8MainMarketClearing";
import { executeMarketSettlement } from "./marketSettlement";
import { initializeTickContext } from "./tickOrchestrator";
import { executeAllocation } from "./marketSettlementTransition";
import { buildInitialWorld, type WorldState } from "./worldState";

const GOOD = "good:food" as GoodId;

interface Phase4Fixture {
  readonly world: WorldState;
  readonly regionId: RegionId;
  readonly sellerId: ProductionUnitId;
  readonly buyerId: ProductionUnitId;
}

function fixture(price = 1, sellerOutput = 10, sellerInput = 0): Phase4Fixture {
  const base = buildInitialWorld(
    baselineScenario,
    baselineDefinitionPack,
    createDefaultSimulationConfig(),
    42,
  );
  const region = [...base.regions.values()].find((candidate) =>
    [...base.markets.values()].some((market) => market.seed.regionKey === candidate.seed.key),
  );
  expect(region).toBeDefined();
  const market = [...base.markets.values()].find((candidate) => candidate.seed.regionKey === region!.seed.key);
  const units = [...base.productionUnits.values()];
  expect(market).toBeDefined();
  expect(units.length).toBeGreaterThanOrEqual(2);
  const seller = units[0]!;
  const buyer = units.find((unit) => unit.productionUnitId !== seller.productionUnitId)!;
  const sellerUnit = {
    ...seller,
    seed: { ...seller.seed, regionKey: region!.seed.key },
    inputInventory: new Map(seller.inputInventory).set(GOOD, sellerInput),
    outputInventory: new Map(seller.outputInventory).set(GOOD, sellerOutput),
  };
  const buyerUnit = {
    ...buyer,
    seed: { ...buyer.seed, regionKey: region!.seed.key },
  };
  const priceByGood = new Map(market!.priceByGood).set(GOOD, price);
  return {
    world: {
      ...base,
      regions: new Map([[region!.regionId, region!]]),
      markets: new Map([[market!.marketId, { ...market!, priceByGood }]]),
      productionUnits: new Map([
        [sellerUnit.productionUnitId, sellerUnit],
        [buyerUnit.productionUnitId, buyerUnit],
      ]),
    },
    regionId: region!.regionId,
    sellerId: sellerUnit.productionUnitId,
    buyerId: buyerUnit.productionUnitId,
  };
}

function options(world: WorldState): M4ClosedEconomyOptions {
  const config = world.simulationConfig.markets;
  return {
    taxPolicy: { getConsumptionTaxRate: () => 0, getCollectionEfficiency: () => 1 },
    wageTaxPolicy: { assessWageIncomeTax: () => 0, getCollectionEfficiency: () => 1 },
    priceConfig: {
      shortageSignalWeight: config.shortageSignalWeight!,
      inventorySignalWeight: config.inventorySignalWeight!,
      basePriceAdjustmentSpeed: config.basePriceAdjustmentSpeed!,
      maxAbsoluteLogPriceMovePerTick: config.maxAbsoluteLogPriceMovePerTick!,
      targetInventoryCoverageTicks: config.targetInventoryCoverageTicks!,
      minimumPrice: 0.01,
      maximumPrice: 1_000_000,
    },
  };
}

function buy(f: Phase4Fixture, desired = 20, maxSpend = 100): MarketIntent {
  return {
    id: createMarketIntentId("mi:phase4-buyer"),
    actor: { type: "PRODUCTION_UNIT", productionUnitId: f.buyerId },
    regionId: f.regionId,
    goodId: GOOD,
    side: "BUY",
    purpose: "INPUT",
    desiredQuantity: desired,
    maxSpend,
    sourcePlanId: "plan:phase4-test-buyer",
    inventoryBucket: "INPUT",
  };
}

function sell(
  f: Phase4Fixture,
  suffix: string,
  bucket: "INPUT" | "OUTPUT" = "OUTPUT",
  reserve = 0,
  desired = 10,
): MarketIntent {
  return {
    id: createMarketIntentId(`mi:phase4-seller-${suffix}`),
    actor: { type: "PRODUCTION_UNIT", productionUnitId: f.sellerId },
    regionId: f.regionId,
    goodId: GOOD,
    side: "SELL",
    purpose: "INVENTORY_REBALANCE",
    desiredQuantity: desired,
    minimumReserveQuantity: reserve,
    sourcePlanId: "plan:phase4-test-seller",
    inventoryBucket: bucket,
  };
}

function run(f: Phase4Fixture, intents: readonly MarketIntent[]) {
  const context = {
    ...initializeTickContext(1, 42),
    phase: 4,
    productionMarketIntents: intents,
  };
  const result = phase4ProcurementHandler(options(f.world))(f.world, context, f.world.pendingTransitions);
  return result.phase4MarketAllocations ?? [];
}

function total(allocations: ReturnType<typeof run>): number {
  return allocations.reduce((sum, allocation) => sum + allocation.quantity, 0);
}

describe("M4 Phase-4 physical reservations and affordability", () => {
  it("honors moneyEpsilon (not quantityEpsilon) when the two tolerances diverge", () => {
    const f = fixture(0.01);
    const world = {
      ...f.world,
      simulationConfig: {
        ...f.world.simulationConfig,
        numeric: { ...f.world.simulationConfig.numeric, moneyEpsilon: 1, quantityEpsilon: 1e-9 },
      },
    };
    const divergent = { ...f, world };
    expect(total(run(divergent, [buy(divergent, 10, 0.5), sell(divergent, "a")]))).toBe(0.5);
  });

  it("keeps default-equal-epsilon affordable trades unchanged", () => {
    const f = fixture(0.01);
    expect(total(run(f, [buy(f, 10, 0.5), sell(f, "a")]))).toBe(10);
  });

  it("does not double-offer ten owned OUTPUT units through two distinct seller intents", () => {
    const f = fixture(1, 10);
    const openingOutput = f.world.productionUnits.get(f.sellerId)!.outputInventory.get(GOOD);
    const allocations = run(f, [buy(f), sell(f, "b"), sell(f, "a")]);
    expect(total(allocations)).toBe(10);
    expect(allocations.map((allocation) => allocation.sellerIntentId)).toEqual([
      createMarketIntentId("mi:phase4-seller-a"),
    ]);
    expect(f.world.productionUnits.get(f.sellerId)!.outputInventory.get(GOOD)).toBe(openingOutput);
  });

  it("preserves the same physical reserve across multiple offers", () => {
    const f = fixture(1, 10);
    const allocations = run(f, [buy(f), sell(f, "b", "OUTPUT", 5), sell(f, "a", "OUTPUT", 5)]);
    expect(total(allocations)).toBe(5);
    expect(allocations[0]!.sellerIntentId).toBe(createMarketIntentId("mi:phase4-seller-a"));
  });

  it("produces the same reservations and allocations after reversing input insertion order", () => {
    const f = fixture(1, 10);
    const a = sell(f, "a"), b = sell(f, "b"), buyer = buy(f);
    const normalize = (intents: MarketIntent[]) => run(f, intents)
      .map((allocation) => [allocation.sellerIntentId, allocation.buyerIntentId, allocation.quantity]);
    expect(normalize([buyer, a, b])).toEqual(normalize([b, a, buyer]));
  });

  it("does not conflate distinct INPUT and OUTPUT warehouses of the same seller", () => {
    const f = fixture(1, 10, 10);
    const allocations = run(f, [buy(f), sell(f, "input", "INPUT"), sell(f, "output", "OUTPUT")]);
    expect(total(allocations)).toBe(20);
    expect(new Set(allocations.map((allocation) => allocation.sellerInventoryBucket))).toEqual(
      new Set(["INPUT", "OUTPUT"]),
    );
  });
});


// Independent binary64 oracle in units of 2^-1074.
function exactCashUnits(value: number): bigint {
  expect(Number.isFinite(value) && value >= 0).toBe(true);
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  const high = view.getUint32(0);
  const exponent = (high >>> 20) & 0x7ff;
  const fraction = (BigInt(high & 0xfffff) << 32n) | BigInt(view.getUint32(4));
  return exponent === 0 ? fraction : ((1n << 52n) + fraction) << BigInt(exponent - 1);
}

describe("Phase-4 shared-wallet precision characterization (#1318)", () => {
  // Intentionally supplied intents, not a Phase-2-generated budget. Handoff/04
  // section 6 assigns envelope funding to the planner. These tests establish
  // the actual handler/settlement boundary, not autonomous reachability or
  // a new partial-fill policy for an invalid upstream commitment.
  const OTHER = "good:iron" as GoodId;
  const cap = 1 - 2 ** -50;
  const small = 0.058593749999999944;
  const large = 0.2747395833333331;
  it.each([
    { name: "rounded-away excess", first: small, second: large, over: true, refuses: false },
    { name: "reverse group excess", first: large, second: small, over: true, refuses: true },
    { name: "under-cap control", first: small, second: large - 2 ** -53, over: false, refuses: false },
    { name: "exact saturation", first: 0.125, second: 0.25, over: false, refuses: false },
  ])("$name", ({ name, first, second, over, refuses }) => {
    const f = fixture(3, first);
    const openingCash = name === "exact saturation" ? 1.125 : cap;
    const region = f.world.regions.get(f.regionId)!;
    const currency = region.settlementCurrencyId;
    const market = [...f.world.markets.values()][0]!;
    const seller = f.world.productionUnits.get(f.sellerId)!;
    const buyer = f.world.productionUnits.get(f.buyerId)!;
    const opening: WorldState = {
      ...f.world,
      markets: new Map(f.world.markets).set(market.marketId, {
        ...market, priceByGood: new Map(market.priceByGood).set(OTHER, 3),
      }),
      productionUnits: new Map(f.world.productionUnits)
        .set(f.sellerId, {
          ...seller, wallet: new Map(seller.wallet).set(currency, 0),
          outputInventory: new Map(seller.outputInventory).set(OTHER, second),
        })
        .set(f.buyerId, {
          ...buyer, wallet: new Map(buyer.wallet).set(currency, openingCash),
          inputInventory: new Map(buyer.inputInventory).set(GOOD, 0).set(OTHER, 0),
        }),
    };
    const firstBuy = buy(f, first, first * 3);
    const secondBuy: MarketIntent = {
      ...firstBuy, id: createMarketIntentId("mi:phase4-buyer-other"),
      goodId: OTHER, desiredQuantity: second, maxSpend: second * 3,
    };
    const intents = [
      firstBuy, secondBuy,
      sell(f, "a", "OUTPUT", 0, first),
      { ...sell(f, "b", "OUTPUT", 0, second), goodId: OTHER },
    ];
    const initial = { ...initializeTickContext(1, 42), phase: 4 };
    const clear = (input: MarketIntent[]) => phase4ProcurementHandler(options(opening))(
      opening, { ...initial, productionMarketIntents: input }, opening.pendingTransitions,
    );
    const context = clear(intents);
    const replay = clear([...intents].reverse());
    const lots = context.phase4MarketAllocations ?? [];
    expect(lots.map(lot => lot.goodId)).toEqual([GOOD, OTHER]);
    expect(lots.map(lot => lot.quantity)).toEqual([first, second]);
    expect(replay.phase4MarketAllocations).toEqual(lots);
    expect(replay.transactions).toEqual(context.transactions);
    const sales = context.transactions.filter(tx => tx.phase === 4 && tx.type === "MARKET_SALE");
    expect(sales).toHaveLength(2);
    expect(sales.map(tx => tx.moneyAmount)).toEqual([first * 3, second * 3]);
    const exactDebit = sales.reduce((sum, tx) => sum + exactCashUnits(tx.moneyAmount!), 0n);
    expect(exactDebit > exactCashUnits(openingCash)).toBe(over);
    if (over) {
      expect(first * 3 + second * 3).toBe(openingCash);
      expect(exactDebit - exactCashUnits(openingCash)).toBe(exactCashUnits(2 ** -54));
    }
    const settle = (ctx: typeof context) => (ctx.phase4MarketAllocations ?? [])
      .reduce((world, allocation) => executeAllocation(world, ctx, allocation), opening);
    if (refuses) {
      expect(() => settle(context)).toThrow(/never drives a wallet negative/);
      expect(() => settle(replay)).toThrow(/never drives a wallet negative/);
    } else {
      const after = settle(context);
      expect(settle(replay).productionUnits).toEqual(after.productionUnits);
      expect(after.productionUnits.get(f.buyerId)!.wallet.get(currency))
        .toBe(openingCash - first * 3 - second * 3);
      expect(after.productionUnits.get(f.buyerId)!.inputInventory.get(GOOD)).toBe(first);
      expect(after.productionUnits.get(f.buyerId)!.inputInventory.get(OTHER)).toBe(second);
      expect(after.productionUnits.get(f.sellerId)!.outputInventory.get(GOOD)).toBe(0);
      expect(after.productionUnits.get(f.sellerId)!.outputInventory.get(OTHER)).toBe(0);
    }
    expect(opening.productionUnits.get(f.buyerId)!.wallet.get(currency)).toBe(openingCash);
    expect(opening.productionUnits.get(f.buyerId)!.inputInventory.get(GOOD)).toBe(0);
    expect(opening.productionUnits.get(f.buyerId)!.inputInventory.get(OTHER)).toBe(0);
    expect(opening.productionUnits.get(f.sellerId)!.wallet.get(currency)).toBe(0);
    expect(opening.productionUnits.get(f.sellerId)!.outputInventory.get(GOOD)).toBe(first);
    expect(opening.productionUnits.get(f.sellerId)!.outputInventory.get(OTHER)).toBe(second);
    expect(initial.transactions).toHaveLength(0);
  });
});

describe("M4 funded single-intent cross-pass BUY authorization (SLP-1319-02)", () => {
  it.each([
    [0.1, 0.8999999999999999],
    [0.2, 0.7999999999999999],
    [0.125, 0.875],
    [0.25, 0.75],
    [0.3, 0.7],
  ])("carries Phase-4 debit %s with conservative MAIN cap %s", (first, expected) => {
    const f = fixture(1, 2);
    const currency = f.world.regions.get(f.regionId)!.settlementCurrencyId;
    const buyer = f.world.productionUnits.get(f.buyerId)!;
    const seller = f.world.productionUnits.get(f.sellerId)!;
    const opening: WorldState = {
      ...f.world,
      productionUnits: new Map(f.world.productionUnits)
        .set(f.buyerId, {
          ...buyer, wallet: new Map(buyer.wallet).set(currency, 2),
          inputInventory: new Map(buyer.inputInventory).set(GOOD, 0),
        })
        .set(f.sellerId, { ...seller, wallet: new Map(seller.wallet).set(currency, 0) }),
    };
    const original = buy(f, 2, 1);
    const preSeller = sell(f, "pre", "OUTPUT", 0, first);
    // New Phase-5 output offer; the remaining physical stock already covers it.
    const mainSeller = sell(f, "main", "OUTPUT", 0, 1);
    const initial = { ...initializeTickContext(1, 42), phase: 4 };
    const run = (reverse: boolean) => {
      const preIntents = [original, preSeller];
      const pre = phase4ProcurementHandler(options(opening))(
        opening, { ...initial, productionMarketIntents: reverse ? [...preIntents].reverse() : preIntents },
        opening.pendingTransitions,
      );
      const preLots = pre.phase4MarketAllocations ?? [];
      expect(preLots.map(lot => lot.quantity)).toEqual([first]);
      const afterPre = preLots.reduce((w, lot) => executeAllocation(w, pre, lot), opening);
      const all = [...preIntents, mainSeller];
      const main = { ...pre, phase: 8, productionMarketIntents: reverse ? [...all].reverse() : all };
      const carried = mainMarketIntents(afterPre, main);
      expect(carried.find(intent => intent.id === original.id)?.maxSpend).toBe(expected);
      const result = createPhase8Handler({
        getFixtureIntents: () => carried,
        enforceLiveWalletBudgets: true,
        taxPolicy: options(opening).taxPolicy,
      })(afterPre, main, afterPre.pendingTransitions);
      expect(result.marketAllocations.map(lot => lot.quantity)).toEqual([expected]);
      const after = result.marketAllocations.reduce((w, lot) => executeAllocation(w, result, lot), afterPre);
      const counter = { value: pre.transactions.length };
      const mainSales = result.marketAllocations.map(lot =>
        executeMarketSettlement(lot, 1, 8, counter).marketSaleTransaction);
      const preSales = pre.transactions.filter(tx => tx.phase === 4 && tx.type === "MARKET_SALE");
      expect(preSales.map(tx => tx.moneyAmount)).toEqual([first]);
      expect(mainSales.map(tx => tx.moneyAmount)).toEqual([expected]);
      const debits = [...preSales, ...mainSales].reduce((sum, tx) => sum + exactCashUnits(tx.moneyAmount!), 0n);
      expect(debits).toBeLessThanOrEqual(exactCashUnits(original.maxSpend!));
      if (first === 0.125 || first === 0.25) expect(debits).toBe(exactCashUnits(1));
      else expect(debits).toBeLessThan(exactCashUnits(1));
      expect(counter.value).toBe(pre.transactions.length + 1);
      expect(new Set([...preSales, ...mainSales].map(tx => tx.transactionId)).size).toBe(2);
      expect(after.productionUnits.get(f.buyerId)!.wallet.get(currency)).toBe(2 - first - expected);
      expect(after.productionUnits.get(f.sellerId)!.wallet.get(currency)).toBe(first + expected);
      expect(after.productionUnits.get(f.buyerId)!.inputInventory.get(GOOD)).toBe(first + expected);
      expect(after.productionUnits.get(f.sellerId)!.outputInventory.get(GOOD)).toBe(2 - first - expected);
      return { preLots, mainLots: result.marketAllocations, preSales, mainSales, units: after.productionUnits };
    };
    expect(run(true)).toEqual(run(false));
    expect(original.maxSpend).toBe(1);
    expect(opening.productionUnits.get(f.buyerId)!.wallet.get(currency)).toBe(2);
    expect(opening.productionUnits.get(f.sellerId)!.outputInventory.get(GOOD)).toBe(2);
    expect(initial.transactions).toHaveLength(0);
  });
});

describe("M4 exhausted BUY authorization evidence", () => {
  it.each([[0.1, 0.9, true], [0.2, 0.8, true], [0.125, 0.875, false], [0.3, 0.7, false]] as const)(
    "checks a fully filled BUY even when rounded debit %s + %s equals its cap",
    (first, second, exceeds) => {
      const f = fixture(1, 2);
      const currency = f.world.regions.get(f.regionId)!.settlementCurrencyId;
      const unit = f.world.productionUnits.get(f.buyerId)!;
      const world: WorldState = {
        ...f.world, productionUnits: new Map(f.world.productionUnits).set(f.buyerId, {
          ...unit, wallet: new Map(unit.wallet).set(currency, 2),
        }),
      };
      const original = buy(f, 2, 1);
      const seller = sell(f, "exhausted", "OUTPUT", 0, 2);
      // Obtain the native allocation shape, then supply contradictory receipts
      // directly at the carry boundary; this is not a settlement execution.
      const funded = { ...original, maxSpend: 2 };
      const pre = phase4ProcurementHandler(options(world))(
        world, { ...initializeTickContext(1, 42), phase: 4, productionMarketIntents: [funded, seller] },
        world.pendingTransitions,
      );
      const lot = pre.phase4MarketAllocations![0]!;
      expect(lot).toBeDefined();
      const receipts = [first, second].map((price, i) => ({
        ...lot, id: createMarketAllocationId("ma:exhausted:" + i), quantity: 1, buyerGrossUnitPrice: price, sellerNetUnitPrice: price,
      }));
      expect(first + second).toBe(1);
      expect(exactCashUnits(first) + exactCashUnits(second) > exactCashUnits(1)).toBe(exceeds);
      for (const phase4MarketAllocations of [receipts, [...receipts].reverse()]) {
        const context = { ...pre, phase: 8 as const, productionMarketIntents: [original, seller], phase4MarketAllocations };
        if (exceeds) {
          expect(() => mainMarketIntents(f.world, context)).toThrow(/exceeds original authorization/);
        } else {
          expect(mainMarketIntents(f.world, context)).toEqual([]);
        }
        expect(context.phase4MarketAllocations.map(row => row.quantity)).toEqual([1, 1]);
      }
      expect(original.maxSpend).toBe(1);
    },
  );
});
