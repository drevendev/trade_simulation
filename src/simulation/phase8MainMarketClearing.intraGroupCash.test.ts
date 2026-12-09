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

import { actorRefKey } from "../domain/genesisLedger";
import { stableOrderBy } from "../domain/ordering";
import { computeLocalClearing } from "./marketClearing";
import { marketPriceKey } from "./phase6MarketPriceFormation";

const FOOD = "good:food" as GoodId;
const LATER = "good:physical-wallet-later" as GoodId;
const a = 0.12500000000000017;
const b = 0.7499999999999997;

// Independent exact binary64 debit oracle.
function units(n: number): bigint {
  expect(Number.isFinite(n) && n >= 0).toBe(true);
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, n);
  const bits = view.getBigUint64(0);
  const exponent = Number((bits >> 52n) & 2047n);
  const fraction = bits & ((1n << 52n) - 1n);
  return exponent === 0 ? fraction : ((1n << 52n) + fraction) << BigInt(exponent - 1);
}

describe("SLP-1319-01: same-group sequential cash feasibility", () => {
  const cases = [
    { name: "rounding tail, then released reservation", requested: [a, a, b], cash: 1, skip: true },
    { name: "reverse quantity order", requested: [b, a, a], cash: 1, skip: false },
    { name: "positive physical headroom", requested: [a, a, b], cash: 1 + 2 ** -51, skip: false },
    { name: "exact dyadic saturation", requested: [0.125, 0.125, 0.75], cash: 1, skip: false },
  ].flatMap(c => [0, 1].map(taxRate => ({ ...c, taxRate })));
  for (const { name, requested, cash, skip, taxRate } of cases) {
    it(taxRate === 0 ? name : `${name} with collected tax`, () => {
      // A dyadic net/tax split preserves the exact gross=1 witness. Rate 1 is
      // a valid fixture boundary, not a change to the default tax policy.
      const netPrice = taxRate === 0 ? 1 : 0.5;
      const taxPerUnit = netPrice * taxRate;
      const world = buildInitialWorld(baselineScenario, baselineDefinitionPack,
        createDefaultSimulationConfig(), 42);
      const anchor = [...world.productionUnits.values()].find(u => (u.outputInventory.get(FOOD) ?? 0) > 0)!;
      const unitsInRegion = stableOrderBy([...world.productionUnits.values()].filter(u =>
        u.seed.regionKey === anchor.seed.regionKey), u => u.productionUnitId);
      const first = unitsInRegion[0]!;
      const second = unitsInRegion[1]!;
      const region = [...world.regions.values()].find(r => r.seed.key === anchor.seed.regionKey)!;
      const state = world.states.get(region.controllerStateId!)!;
      const buyer = [...world.cohorts.values()].find(c => c.seed.regionKey === region.seed.key)!;
      const market = [...world.markets.values()].find(m => m.seed.regionKey === region.seed.key)!;
      const currency = region.settlementCurrencyId;
      const opening: WorldState = {
        ...world,
        markets: new Map(world.markets).set(market.marketId, {
          ...market, priceByGood: new Map(market.priceByGood).set(FOOD, netPrice).set(LATER, netPrice),
        }),
        productionUnits: new Map(world.productionUnits)
          .set(first.productionUnitId, { ...first, wallet: new Map(first.wallet).set(currency, 0),
            outputInventory: new Map(first.outputInventory).set(FOOD, requested[0]!) })
          .set(second.productionUnitId, { ...second, wallet: new Map(second.wallet).set(currency, 0),
            outputInventory: new Map(second.outputInventory).set(FOOD, requested[1]!) }),
        states: new Map(world.states).set(state.stateId, {
          ...state, treasury: new Map(state.treasury).set(currency, 0),
          publicInventory: new Map(state.publicInventory).set(FOOD, requested[2]!).set(LATER, 0.25),
        }),
        cohorts: new Map(world.cohorts).set(buyer.cohortId, {
          ...buyer, wallet: new Map(buyer.wallet).set(currency, cash),
          householdInventory: new Map(buyer.householdInventory).set(FOOD, 0).set(LATER, 0),
        }),
      };
      const sellers = [
        { type: "PRODUCTION_UNIT", productionUnitId: first.productionUnitId },
        { type: "PRODUCTION_UNIT", productionUnitId: second.productionUnitId },
        { type: "STATE", stateId: state.stateId },
      ] as const;
      const buys: MarketIntent[] = requested.map((quantity, i) => ({
        id: createMarketIntentId("mi:intra-buy-" + i),
        actor: { type: "COHORT", cohortId: buyer.cohortId },
        regionId: region.regionId, goodId: FOOD, side: "BUY", purpose: "CONSUMPTION",
        inventoryBucket: "GENERAL", desiredQuantity: quantity, maxSpend: quantity,
        sourcePlanId: "plan:intra-cash",
      }));
      const sells: MarketIntent[] = requested.map((quantity, i) => ({
        id: createMarketIntentId("mi:intra-sell-" + i), actor: sellers[i]!,
        regionId: region.regionId, goodId: FOOD, side: "SELL", purpose: "INVENTORY_REBALANCE",
        inventoryBucket: i === 2 ? "GENERAL" : "OUTPUT", desiredQuantity: quantity,
        sourcePlanId: "plan:intra-cash",
      }));
      // First prove that the real matcher proposes the intended three distinct lots.
      // No mocked match plan, no settlement callback and no inferred actor order.
      const proposals = computeLocalClearing({
        marketId: market.marketId, regionId: region.regionId, goodId: FOOD, pass: "MAIN",
        marketCurrencyId: currency, buyerIntents: buys, sellerIntents: sells,
        computeEffectiveDemand: intent => intent.desiredQuantity,
        computeSellableQuantity: intent => intent.desiredQuantity,
        computeGrossUnitPrice: () => 1,
        getTaxationInfo: () => ({ destinationStateId: state.stateId, assessedTaxRate: taxRate, collectionEfficiency: 1 }),
      }, new Map(), netPrice, world.simulationConfig.numeric.quantityEpsilon, { value: 0 });
      expect(proposals.map(lot => lot.quantity)).toEqual(requested);
      expect(proposals.map(lot => lot.buyerIntentId)).toEqual(buys.map(intent => intent.id));
      expect(proposals.map(lot => actorRefKey(lot.seller))).toEqual(sellers.map(actorRefKey));
      expect(requested.reduce((sum, quantity) => sum + units(quantity), 0n)).toBe(units(1));
      if (skip) expect(cash - requested[0]! - requested[1]!).toBeLessThan(requested[2]!);

      const intents = [...buys, ...sells];
      if (skip) intents.push(
        { ...buys[0]!, id: createMarketIntentId("mi:intra-later-buy"), goodId: LATER,
          desiredQuantity: 0.25, maxSpend: 0.25 },
        { ...sells[2]!, id: createMarketIntentId("mi:intra-later-sell"), goodId: LATER, desiredQuantity: 0.25 },
      );
      const context = { ...initializeTickContext(3, 42), phase: 8 };
      const run = (input: MarketIntent[], collectTelemetry: boolean) => createPhase8Handler({
        getFixtureIntents: () => input, enforceLiveWalletBudgets: true, collectTelemetry,
        taxPolicy: { getConsumptionTaxRate: () => taxRate, getCollectionEfficiency: () => 1 },
      })(opening, context, opening.pendingTransitions);
      const result = run(intents, true);
      const shuffled = run([...intents].reverse(), false);
      const lots = result.marketAllocations;
      expect(shuffled.marketAllocations).toEqual(lots);
      expect(shuffled.marketClearingAggregates).toEqual(result.marketClearingAggregates);
      const foodLots = lots.filter(lot => lot.goodId === FOOD);
      const expected = skip ? requested.slice(0, 2) : requested;
      expect(foodLots.map(lot => lot.quantity)).toEqual(expected);
      expect(foodLots.map(lot => lot.buyerIntentId)).toEqual(buys.slice(0, expected.length).map(intent => intent.id));
      expect(foodLots.map(lot => actorRefKey(lot.seller))).toEqual(sellers.slice(0, expected.length).map(actorRefKey));
      expect(lots.map(lot => lot.goodId)).toEqual(skip ? [FOOD, FOOD, LATER] : [FOOD, FOOD, FOOD]);
      expect(lots.map(lot => lot.quantity)).toEqual(skip ? [...expected, 0.25] : expected);
      expect(lots.map(lot => lot.id.split("/").at(-1))).toEqual(["1", "2", "3"]);
      expect(lots.every(lot => lot.buyerGrossUnitPrice === 1)).toBe(true);
      expect(lots.every(lot => lot.sellerNetUnitPrice === netPrice)).toBe(true);
      expect(lots.map(lot => lot.consumptionTaxAmount)).toEqual(lots.map(lot => lot.quantity * taxPerUnit));
      expect(lots.reduce((sum, lot) => sum + units(lot.quantity), 0n)).toBeLessThanOrEqual(units(cash));
      expect(result.marketClearingAggregates.get(marketPriceKey(market.marketId, FOOD))).toEqual({
        effectiveDemandQuantity: 1, offeredQuantity: 1,
        clearedQuantity: expected.reduce((sum, quantity) => sum + quantity, 0),
      });
      if (skip) expect(result.marketClearingAggregates.get(marketPriceKey(market.marketId, LATER))).toEqual({
        effectiveDemandQuantity: 0.25, offeredQuantity: 0.25, clearedQuantity: 0.25,
      });

      const settled = applyMarketSettlementTransition(opening, result);
      const after = settled.cohorts.get(buyer.cohortId)!;
      const firstAfter = settled.productionUnits.get(first.productionUnitId)!;
      const secondAfter = settled.productionUnits.get(second.productionUnitId)!;
      const stateAfter = settled.states.get(state.stateId)!;
      expect(firstAfter.wallet.get(currency)).toBe(requested[0]! * netPrice);
      expect(secondAfter.wallet.get(currency)).toBe(requested[1]! * netPrice);
      // The State is both a seller and the tax recipient. Replay its distinct
      // credits in settlement order, without treating its net receipt as tax.
      const expectedTreasury = lots.reduce((balance, lot) => {
        const sellerCredit = lot.seller.type === "STATE" ? lot.quantity * netPrice : 0;
        return (balance + sellerCredit) + lot.quantity * taxPerUnit;
      }, 0);
      expect(stateAfter.treasury.get(currency)).toBe(expectedTreasury);
      expect(firstAfter.outputInventory.get(FOOD)).toBe(0);
      expect(secondAfter.outputInventory.get(FOOD)).toBe(0);
      expect(stateAfter.publicInventory.get(FOOD)).toBe(skip ? requested[2] : 0);
      expect(stateAfter.publicInventory.get(LATER)).toBe(skip ? 0 : 0.25);
      expect(after.householdInventory.get(FOOD)).toBe(expected.reduce((sum, quantity) => sum + quantity, 0));
      expect(after.householdInventory.get(LATER)).toBe(skip ? 0.25 : 0);
      expect(after.wallet.get(currency)).toBe(lots.reduce((balance, lot) => balance - lot.quantity, cash));
      expect(after.wallet.get(currency)!).toBeGreaterThanOrEqual(0);
      const counter = { value: 0 };
      const journal = lots.map(lot => executeMarketSettlement(lot, 3, 8, counter));
      expect(counter.value).toBe(taxRate === 0 ? 3 : 6);
      expect(new Set(journal.map(bundle => bundle.bundleId)).size).toBe(3);
      expect(journal.map(bundle => bundle.marketSaleTransaction.moneyAmount)).toEqual(lots.map(lot => lot.quantity * netPrice));
      if (taxRate === 0) {
        expect(journal.every(bundle => !bundle.consumptionTaxTransaction)).toBe(true);
      } else {
        expect(journal.map(bundle => bundle.consumptionTaxTransaction?.moneyAmount))
          .toEqual(lots.map(lot => lot.quantity * taxPerUnit));
        for (const bundle of journal) {
          expect(bundle.consumptionTaxTransaction!.originatingTransactionId).toBe(bundle.marketSaleTransaction.transactionId);
          expect(bundle.consumptionTaxTransaction!.bundleId).toBe(bundle.bundleId);
        }
      }
      const exactJournalDebit = journal.reduce((sum, bundle) => sum +
        units(bundle.marketSaleTransaction.moneyAmount!) +
        units(bundle.consumptionTaxTransaction?.moneyAmount ?? 0), 0n);
      expect(exactJournalDebit).toBe(lots.reduce((sum, lot) => sum + units(lot.quantity), 0n));
      expect(exactJournalDebit).toBeLessThanOrEqual(units(cash));
      expect(opening.cohorts.get(buyer.cohortId)!.wallet.get(currency)).toBe(cash);
      expect(opening.productionUnits.get(first.productionUnitId)!.outputInventory.get(FOOD)).toBe(requested[0]);
      expect(opening.productionUnits.get(second.productionUnitId)!.outputInventory.get(FOOD)).toBe(requested[1]);
      expect(opening.states.get(state.stateId)!.publicInventory.get(FOOD)).toBe(requested[2]);
      expect(opening.states.get(state.stateId)!.publicInventory.get(LATER)).toBe(0.25);
      expect(context.marketAllocations).toHaveLength(0);
    });
  }
});
