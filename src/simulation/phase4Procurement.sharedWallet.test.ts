import { describe, expect, it } from "vitest";

import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { GoodId, ProductionUnitId, RegionId } from "../domain/id";
import { createMarketIntentId, type MarketIntent } from "./marketIntent";
import { phase4ProcurementHandler, type M4ClosedEconomyOptions } from "./m4ClosedEconomyOrchestrator";
import { initializeTickContext } from "./tickOrchestrator";
import { buildInitialWorld, type WorldState } from "./worldState";

const GOOD = "good:food" as GoodId;

interface Phase4Fixture {
  readonly world: WorldState;
  readonly regionId: RegionId;
  readonly sellerId: ProductionUnitId;
  readonly buyerId: ProductionUnitId;
}

function fixture(price = 1, sellerOutput = 10, sellerInput = 0, requireController = false): Phase4Fixture {
  const base = buildInitialWorld(
    baselineScenario,
    baselineDefinitionPack,
    createDefaultSimulationConfig(),
    42,
  );
  const region = [...base.regions.values()].find((candidate) =>
    (!requireController || candidate.controllerStateId !== null) &&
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

function options(world: WorldState, taxRate = 0, efficiency = 1): M4ClosedEconomyOptions {
  const config = world.simulationConfig.markets;
  return {
    taxPolicy: { getConsumptionTaxRate: () => taxRate, getCollectionEfficiency: () => efficiency },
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

// Independent split-word binary64 oracle; no production scaling helper.
function exactCash(value: number): bigint {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  const high = view.getUint32(0);
  const exponent = (high >>> 20) & 0x7ff;
  const fraction = (BigInt(high & 0xfffff) << 32n) | BigInt(view.getUint32(4));
  return exponent === 0 ? fraction : ((1n << 52n) + fraction) << BigInt(exponent - 1);
}

describe("Phase-4 aggregate gross wallet guard (#1322)", () => {
  const other = "good:iron" as GoodId;
  const cap = 1 - 2 ** -50;
  const small = 0.058593749999999944;
  const large = 0.2747395833333331;

  it.each([
    // SW01: rounded-away excess.
    { id: "SW01", first: small, second: large, cash: cap, over: true, taxed: false },
    // SW02: reverse group excess.
    { id: "SW02", first: large, second: small, cash: cap, over: true, taxed: false },
    // SW03: under-cap control.
    { id: "SW03", first: small, second: large - 2 ** -53, cash: cap, over: false, taxed: false },
    // SW04: exact saturation.
    { id: "SW04", first: 0.125, second: 0.25, cash: 1.125, over: false, taxed: false },
    // Net total 1.125; collected tax 0.28125; gross total 1.40625.
    // The negative control fails if the aggregate guard counts net only.
    // SW05: tax makes net-funded orders jointly unfunded.
    { id: "SW05", first: 0.125, second: 0.25, cash: 1.125, over: true, taxed: true },
    // SW06: tax-inclusive exact saturation.
    { id: "SW06", first: 0.125, second: 0.25, cash: 1.40625, over: false, taxed: true },
    // SW07: tax-inclusive under-cap control.
    { id: "SW07", first: 0.125, second: 0.25, cash: 1.5, over: false, taxed: true },
  ])("$id", ({ first, second, cash, over, taxed }) => {
    const f = fixture(3, first, 0, taxed);
    // Assessed rate 1/2, collection efficiency 1/2: only 1/4 of net is collected.
    const gross = taxed ? 3.75 : 3;
    if (taxed) expect(f.world.regions.get(f.regionId)!.controllerStateId).not.toBeNull();
    const currency = f.world.regions.get(f.regionId)!.settlementCurrencyId;
    const market = [...f.world.markets.values()][0]!;
    const seller = f.world.productionUnits.get(f.sellerId)!;
    const buyer = f.world.productionUnits.get(f.buyerId)!;
    const world: WorldState = {
      ...f.world,
      markets: new Map(f.world.markets).set(market.marketId, {
        ...market, priceByGood: new Map(market.priceByGood).set(other, 3),
      }),
      productionUnits: new Map(f.world.productionUnits)
        .set(f.sellerId, {
          ...seller, wallet: new Map(seller.wallet).set(currency, 0),
          outputInventory: new Map(seller.outputInventory).set(other, second),
        })
        .set(f.buyerId, {
          ...buyer, wallet: new Map(buyer.wallet).set(currency, cash),
          inputInventory: new Map(buyer.inputInventory).set(GOOD, 0).set(other, 0),
        }),
    };
    const firstBuy = buy(f, first, first * gross);
    const secondBuy: MarketIntent = {
      ...firstBuy, id: createMarketIntentId("mi:phase4-buyer-other"),
      goodId: other, desiredQuantity: second, maxSpend: second * gross,
    };
    const intents = [
      firstBuy, secondBuy,
      sell(f, "a", "OUTPUT", 0, first),
      { ...sell(f, "b", "OUTPUT", 0, second), goodId: other },
    ];
    const initial = { ...initializeTickContext(1, 42), phase: 4 as const };
    const debit = exactCash(first * gross) + exactCash(second * gross);
    expect(debit > exactCash(cash)).toBe(over);
    if (taxed) {
      expect(exactCash(first * 3) + exactCash(second * 3)).toBe(exactCash(1.125));
      expect(debit).toBe(exactCash(1.40625));
      expect(first * gross).toBeLessThanOrEqual(cash);
      expect(second * gross).toBeLessThanOrEqual(cash);
    }
    if (over && !taxed) {
      expect(first * 3 + second * 3).toBe(cash);
      expect(debit - exactCash(cash)).toBe(exactCash(2 ** -54));
    }
    const clear = (rows: MarketIntent[], scope: "SINGLE_REGION" | "MULTI_REGION") =>
      phase4ProcurementHandler(options(world, taxed ? 0.5 : 0, taxed ? 0.5 : 1), scope)(
        world, { ...initial, productionMarketIntents: rows }, world.pendingTransitions,
      );
    for (const scope of ["SINGLE_REGION", "MULTI_REGION"] as const) {
      for (const rows of [intents, [...intents].reverse()]) {
        if (over) {
          expect(() => clear(rows, scope)).toThrow(/Phase-4 aggregate gross procurement exceeds opening wallet/);
        } else {
          const result = clear(rows, scope);
          expect(result.phase4MarketAllocations?.map(row => row.quantity)).toEqual([first, second]);
          const sales = result.transactions.filter(tx => tx.phase === 4 && tx.type === "MARKET_SALE");
          expect(sales.map(tx => tx.moneyAmount)).toEqual([first * 3, second * 3]);
          const taxes = result.transactions.filter(tx => tx.phase === 4 && tx.type === "CONSUMPTION_TAX");
          expect(taxes.map(tx => tx.moneyAmount)).toEqual(taxed ? [first * 0.75, second * 0.75] : []);
          expect([...sales, ...taxes].reduce((sum, tx) => sum + exactCash(tx.moneyAmount!), 0n)).toBe(debit);
          expect(result.phase4MarketAllocations?.map(row => row.buyerGrossUnitPrice)).toEqual([gross, gross]);
          expect(result.phase4MarketAllocations).toEqual(clear(intents, scope).phase4MarketAllocations);
        }
      }
    }
    expect(world.productionUnits.get(f.buyerId)!.wallet.get(currency)).toBe(cash);
    expect(world.productionUnits.get(f.buyerId)!.inputInventory.get(GOOD)).toBe(0);
    expect(world.productionUnits.get(f.buyerId)!.inputInventory.get(other)).toBe(0);
    expect(world.productionUnits.get(f.sellerId)!.wallet.get(currency)).toBe(0);
    expect(world.productionUnits.get(f.sellerId)!.outputInventory.get(GOOD)).toBe(first);
    expect(world.productionUnits.get(f.sellerId)!.outputInventory.get(other)).toBe(second);
    expect(initial.transactions).toHaveLength(0);
  });
});
