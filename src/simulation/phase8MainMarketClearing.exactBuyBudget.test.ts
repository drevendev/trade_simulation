import { describe, expect, it } from "vitest";
import type { GoodId } from "../domain/id";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import { buildInitialWorld, type WorldState } from "./worldState";
import { createMarketIntentId, type MarketIntent } from "./marketIntent";
import { createPhase8Handler } from "./phase8MainMarketClearing";
import { initializeTickContext } from "./tickOrchestrator";
import { applyMarketSettlementTransition } from "./marketSettlementTransition";
import { executeMarketSettlement } from "./marketSettlement";

const FOOD = "good:food" as GoodId;
const OTHER = "good:phase8-budget-other" as GoodId;

describe("REQ-MARKET-003 Phase-8 live shared BUY wallet (#1318)", () => {
  for (const distinctBuyers of [false, true]) {
    for (const separateGroups of [false, true]) {
      for (const wallet of distinctBuyers ? [0, 1.5, 3] : [3, 4.5, 6]) {
        it(`settles taxed BUY intents: distinct buyers=${distinctBuyers}, two groups=${separateGroups}, cash=${wallet}`, () => {
          const world = buildInitialWorld(baselineScenario, baselineDefinitionPack,
            createDefaultSimulationConfig(), 42);
          const seller = [...world.productionUnits.values()].find(
            u => (u.outputInventory.get(FOOD) ?? 0) > 0,
          )!;
          const region = [...world.regions.values()].find(r => r.seed.key === seller.seed.regionKey)!;
          const state = world.states.get(region.controllerStateId!)!;
          const buyer = [...world.cohorts.values()].find(c => c.seed.regionKey === region.seed.key)!;
          const secondBuyer = distinctBuyers ? [...world.cohorts.values()].find(c =>
            c.seed.regionKey === region.seed.key && c.cohortId !== buyer.cohortId,
          )! : buyer;
          expect(secondBuyer).toBeDefined();
          const market = [...world.markets.values()].find(m => m.seed.regionKey === region.seed.key)!;
          const currency = region.settlementCurrencyId;
          const openingCohorts = new Map(world.cohorts);
          if (distinctBuyers) openingCohorts.set(secondBuyer.cohortId, {
            ...secondBuyer, wallet: new Map(secondBuyer.wallet).set(currency, 3),
            householdInventory: new Map(secondBuyer.householdInventory).set(FOOD, 0).set(OTHER, 0),
          });
          const opening: WorldState = {
            ...world,
            markets: new Map(world.markets).set(market.marketId, {
              ...market,
              priceByGood: new Map(market.priceByGood).set(FOOD, 2).set(OTHER, 2),
            }),
            productionUnits: new Map(world.productionUnits).set(seller.productionUnitId, {
              ...seller,
              wallet: new Map(seller.wallet).set(currency, 0),
              outputInventory: new Map(seller.outputInventory)
                .set(FOOD, separateGroups ? 1 : 2).set(OTHER, 1),
            }),
            states: new Map(world.states).set(state.stateId, {
              ...state, treasury: new Map(state.treasury).set(currency, 0),
            }),
            cohorts: openingCohorts.set(buyer.cohortId, {
              ...buyer, wallet: new Map(buyer.wallet).set(currency, wallet),
              householdInventory: new Map(buyer.householdInventory).set(FOOD, 0).set(OTHER, 0),
            }),
          };
          const buy = (key: string, goodId: GoodId): MarketIntent => ({
            id: createMarketIntentId("mi:budget-buy-" + key),
            actor: { type: "COHORT", cohortId: key === "b" ? secondBuyer.cohortId : buyer.cohortId },
            regionId: region.regionId, goodId, side: "BUY", purpose: "CONSUMPTION",
            inventoryBucket: "GENERAL", desiredQuantity: 1, maxSpend: 3,
            sourcePlanId: "plan:phase8-budget",
          });
          const sell = (key: string, goodId: GoodId, quantity: number): MarketIntent => ({
            id: createMarketIntentId("mi:budget-sell-" + key),
            actor: { type: "PRODUCTION_UNIT", productionUnitId: seller.productionUnitId },
            regionId: region.regionId, goodId, side: "SELL", purpose: "INVENTORY_REBALANCE",
            inventoryBucket: "OUTPUT", desiredQuantity: quantity,
            sourcePlanId: "plan:phase8-budget",
          });
          const firstBuy = buy("a", FOOD);
          const intents = [firstBuy, buy("b", separateGroups ? OTHER : FOOD),
            sell("a", FOOD, separateGroups ? 1 : 2)];
          if (separateGroups) intents.push(sell("b", OTHER, 1));
          const context = { ...initializeTickContext(3, 42), phase: 8 };
          const run = (input: MarketIntent[], collectTelemetry: boolean) => createPhase8Handler({
            getFixtureIntents: () => input,
            enforceLiveWalletBudgets: true,
            collectTelemetry,
            taxPolicy: { getConsumptionTaxRate: () => 0.5, getCollectionEfficiency: () => 1 },
          })(opening, context, opening.pendingTransitions);
          const result = run(intents, true);
          const allocations = result.marketAllocations;
          const reversed = run([...intents].reverse(), false);
          expect(reversed.marketAllocations).toEqual(allocations);
          expect(reversed.marketClearingAggregates).toEqual(result.marketClearingAggregates);
          // All chosen values are exact dyadic numbers, so equality here is stronger
          // than a reconciliation epsilon. Each unit costs 2 net + 1 collected tax.
          const quantity = (wallet + (distinctBuyers ? 3 : 0)) / 3;
          expect(allocations.reduce((sum, lot) => sum + lot.quantity, 0)).toBe(quantity);
          for (const intent of intents.filter(i => i.side === "BUY")) {
            const debit = allocations.filter(lot => lot.buyerIntentId === intent.id)
              .reduce((sum, lot) => sum + lot.quantity * lot.buyerGrossUnitPrice, 0);
            expect(debit).toBeLessThanOrEqual(3);
            if (distinctBuyers) expect(debit).toBe(intent.id === firstBuy.id ? wallet : 3);
          }
          expect(new Set(allocations.map(lot => lot.id)).size).toBe(allocations.length);
          const settled = applyMarketSettlementTransition(opening, result);
          const buyerAfter = settled.cohorts.get(buyer.cohortId)!;
          const sellerAfter = settled.productionUnits.get(seller.productionUnitId)!;
          expect(buyerAfter.wallet.get(currency)).toBe(0);
          expect(sellerAfter.wallet.get(currency)).toBe(quantity * 2);
          expect(settled.states.get(state.stateId)!.treasury.get(currency)).toBe(quantity);
          const food = separateGroups ? (distinctBuyers ? wallet / 3 : 1) : quantity;
          const other = separateGroups ? (distinctBuyers ? 1 : quantity - 1) : 0;
          expect(buyerAfter.householdInventory.get(FOOD)).toBe(distinctBuyers ? wallet / 3 : food);
          expect(buyerAfter.householdInventory.get(OTHER)).toBe(distinctBuyers ? 0 : other);
          if (distinctBuyers) {
            const after = settled.cohorts.get(secondBuyer.cohortId)!;
            expect(after.wallet.get(currency)).toBe(0);
            expect(after.householdInventory.get(FOOD)).toBe(separateGroups ? 0 : 1);
            expect(after.householdInventory.get(OTHER)).toBe(separateGroups ? 1 : 0);
            expect(opening.cohorts.get(secondBuyer.cohortId)!.wallet.get(currency)).toBe(3);
          }
          expect(sellerAfter.outputInventory.get(FOOD)).toBe((separateGroups ? 1 : 2) - food);
          expect(sellerAfter.outputInventory.get(OTHER)).toBe(1 - other);
          const counter = { value: 0 };
          const bundles = allocations.map(lot => executeMarketSettlement(lot, 3, 8, counter));
          expect(counter.value).toBe(2 * allocations.length);
          expect(bundles.reduce((sum, b) => sum + b.marketSaleTransaction.moneyAmount!, 0)).toBe(quantity * 2);
          expect(bundles.reduce((sum, b) => sum + b.consumptionTaxTransaction!.moneyAmount!, 0)).toBe(quantity);
          for (const b of bundles) {
            expect(b.consumptionTaxTransaction!.originatingTransactionId)
              .toBe(b.marketSaleTransaction.transactionId);
            expect(b.consumptionTaxTransaction!.bundleId).toBe(b.bundleId);
          }
          expect(opening.cohorts.get(buyer.cohortId)!.wallet.get(currency)).toBe(wallet);
          expect(opening.cohorts.get(buyer.cohortId)!.householdInventory.get(FOOD)).toBe(0);
          expect(opening.productionUnits.get(seller.productionUnitId)!.wallet.get(currency)).toBe(0);
          expect(opening.states.get(state.stateId)!.treasury.get(currency)).toBe(0);
          expect(context.marketAllocations).toHaveLength(0);
        });
      }
    }
  }
});


// Independent binary64 oracle; do not use the production authorization helper.
function exactUnits(value: number): bigint {
  expect(Number.isFinite(value) && value >= 0).toBe(true);
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  const high = view.getUint32(0);
  const exponent = (high >>> 20) & 0x7ff;
  const fraction = (BigInt(high & 0xfffff) << 32n) | BigInt(view.getUint32(4));
  return exponent === 0 ? fraction : ((1n << 52n) + fraction) << BigInt(exponent - 1);
}

describe("REQ-MARKET-003 shared-wallet precision boundary (#1318)", () => {
  const cap = 1 - 2 ** -50;
  const small = 0.058593749999999944;
  const large = 0.2747395833333331;
  const cases = [
    { name: "rounded-away excess", small, large, cash: cap, full: false },
    { name: "under cap", small, large: large - 2 ** -53, cash: cap, full: true },
    { name: "exact saturation", small: 0.125, large: 0.25, cash: 1.125, full: true },
  ];
  for (const c of cases) {
    for (const reverseGroups of [false, true]) {
      it(`${c.name}, reverse canonical groups=${reverseGroups}`, () => {
        const firstQuantity = reverseGroups ? c.large : c.small;
        const secondQuantity = reverseGroups ? c.small : c.large;
        const requested = exactUnits(firstQuantity * 3) + exactUnits(secondQuantity * 3);
        if (!c.full) {
          expect(firstQuantity * 3 + secondQuantity * 3).toBe(c.cash);
          expect(requested).toBe(exactUnits(c.cash) + exactUnits(2 ** -54));
        } else {
          expect(requested).toBeLessThanOrEqual(exactUnits(c.cash));
        }

        const world = buildInitialWorld(baselineScenario, baselineDefinitionPack,
          createDefaultSimulationConfig(), 42);
        const seller = [...world.productionUnits.values()].find(
          u => (u.outputInventory.get(FOOD) ?? 0) > 0,
        )!;
        const region = [...world.regions.values()].find(r => r.seed.key === seller.seed.regionKey)!;
        const state = world.states.get(region.controllerStateId!)!;
        const buyer = [...world.cohorts.values()].find(c => c.seed.regionKey === region.seed.key)!;
        const market = [...world.markets.values()].find(m => m.seed.regionKey === region.seed.key)!;
        const currency = region.settlementCurrencyId;
        const opening: WorldState = {
          ...world,
          markets: new Map(world.markets).set(market.marketId, {
            ...market,
            priceByGood: new Map(market.priceByGood).set(FOOD, 3).set(OTHER, 3),
          }),
          productionUnits: new Map(world.productionUnits).set(seller.productionUnitId, {
            ...seller,
            wallet: new Map(seller.wallet).set(currency, 0),
            outputInventory: new Map(seller.outputInventory).set(FOOD, firstQuantity),
          }),
          states: new Map(world.states).set(state.stateId, {
            ...state,
            treasury: new Map(state.treasury).set(currency, 0),
            publicInventory: new Map(state.publicInventory).set(OTHER, secondQuantity),
          }),
          cohorts: new Map(world.cohorts).set(buyer.cohortId, {
            ...buyer, wallet: new Map(buyer.wallet).set(currency, c.cash),
            householdInventory: new Map(buyer.householdInventory).set(FOOD, 0).set(OTHER, 0),
          }),
        };
        const buy = (key: string, goodId: GoodId, quantity: number): MarketIntent => ({
          id: createMarketIntentId("mi:precision-buy-" + key),
          actor: { type: "COHORT", cohortId: buyer.cohortId },
          regionId: region.regionId, goodId, side: "BUY", purpose: "CONSUMPTION",
          inventoryBucket: "GENERAL", desiredQuantity: quantity, maxSpend: quantity * 3,
          sourcePlanId: "plan:phase8-precision",
        });
        const firstBuy = buy("a", FOOD, firstQuantity);
        const secondBuy = buy("b", OTHER, secondQuantity);
        const intents: MarketIntent[] = [
          firstBuy, secondBuy,
          {
            id: createMarketIntentId("mi:precision-sell-a"),
            actor: { type: "PRODUCTION_UNIT", productionUnitId: seller.productionUnitId },
            regionId: region.regionId, goodId: FOOD, side: "SELL", purpose: "INVENTORY_REBALANCE",
            inventoryBucket: "OUTPUT", desiredQuantity: firstQuantity, sourcePlanId: "plan:precision-a",
          },
          {
            id: createMarketIntentId("mi:precision-sell-b"),
            actor: { type: "STATE", stateId: state.stateId },
            regionId: region.regionId, goodId: OTHER, side: "SELL", purpose: "INVENTORY_REBALANCE",
            inventoryBucket: "GENERAL", desiredQuantity: secondQuantity, sourcePlanId: "plan:precision-b",
          },
        ];
        const context = { ...initializeTickContext(3, 42), phase: 8 };
        const run = (input: MarketIntent[], collectTelemetry: boolean) => createPhase8Handler({
          getFixtureIntents: () => input, enforceLiveWalletBudgets: true, collectTelemetry,
          taxPolicy: { getConsumptionTaxRate: () => 0, getCollectionEfficiency: () => 1 },
        })(opening, context, opening.pendingTransitions);
        const result = run(intents, true);
        const lots = result.marketAllocations;
        const replay = run([...intents].reverse(), false);
        expect(replay.marketAllocations).toEqual(lots);
        expect(replay.marketClearingAggregates).toEqual(result.marketClearingAggregates);
        expect(lots.length).toBeGreaterThan(0);
        expect(lots[0]!.buyerIntentId).toBe(firstBuy.id);
        expect(lots[0]!.quantity).toBe(firstQuantity);
        const gross = lots.reduce((sum, lot) => {
          expect(lot.buyerGrossUnitPrice).toBe(3);
          return sum + exactUnits(lot.quantity * lot.buyerGrossUnitPrice);
        }, 0n);
        if (c.full) {
          expect(lots.map(lot => lot.quantity)).toEqual([firstQuantity, secondQuantity]);
          expect(gross).toBe(requested);
        }
        const settled = applyMarketSettlementTransition(opening, result);
        const after = settled.cohorts.get(buyer.cohortId)!;
        const sellerAfter = settled.productionUnits.get(seller.productionUnitId)!;
        const stateAfter = settled.states.get(state.stateId)!;
        const receipts = exactUnits(sellerAfter.wallet.get(currency)!) +
          exactUnits(stateAfter.treasury.get(currency)!);
        const counter = { value: 0 };
        const journal = lots.map(lot => executeMarketSettlement(lot, 3, 8, counter));
        expect(counter.value).toBe(lots.length);
        expect(new Set(journal.map(b => b.bundleId)).size).toBe(lots.length);
        expect(journal.every(b => !b.consumptionTaxTransaction)).toBe(true);
        expect(journal.reduce((sum, b) => sum + exactUnits(b.marketSaleTransaction.moneyAmount!), 0n))
          .toBe(receipts);
        expect(receipts).toBe(gross);
        for (const [intent, stock, requestedQuantity] of [
          [firstBuy, sellerAfter.outputInventory, firstQuantity],
          [secondBuy, stateAfter.publicInventory, secondQuantity],
        ] as const) {
          const quantity = lots.filter(lot => lot.buyerIntentId === intent.id)
            .reduce((sum, lot) => sum + exactUnits(lot.quantity), 0n);
          expect(exactUnits(after.householdInventory.get(intent.goodId)!)).toBe(quantity);
          expect(exactUnits(stock.get(intent.goodId)!) + quantity).toBe(exactUnits(requestedQuantity));
        }
        expect(opening.cohorts.get(buyer.cohortId)!.wallet.get(currency)).toBe(c.cash);
        expect(opening.productionUnits.get(seller.productionUnitId)!.wallet.get(currency)).toBe(0);
        expect(opening.states.get(state.stateId)!.treasury.get(currency)).toBe(0);
        expect(context.marketAllocations).toHaveLength(0);
        // No rounded sum or epsilon may authorize spending beyond the opening wallet.
        expect(gross).toBeLessThanOrEqual(exactUnits(c.cash));
        expect(receipts).toBeLessThanOrEqual(exactUnits(c.cash));
        expect(exactUnits(c.cash) - exactUnits(after.wallet.get(currency)!))
          .toBeLessThanOrEqual(exactUnits(c.cash));
      });
    }
  }
});
