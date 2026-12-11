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

const goods = ["good:food", "good:physical-wallet-b", "good:physical-wallet-c"] as GoodId[];
const a = 0.12500000000000017;
const b = 0.7499999999999997;
const cases = [
  { requested: [a, a, b], cash: 1, expected: [a, a, 0.7499999999999996] },
  { requested: [a, b, a], cash: 1, expected: [a, b, 0.1250000000000001] },
  { requested: [b, a, a], cash: 1, expected: [b, a, a] },
  { requested: [a, a, b], cash: 1 + 2 ** -51, expected: [a, a, b] },
  { requested: [0.125, 0.125, 0.75], cash: 1, expected: [0.125, 0.125, 0.75] },
];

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

describe("SLP-1319-01: exact authorization cannot outrun representable Phase-8 cash", () => {
  for (const { requested, cash, expected } of cases) {
    it(`settles three distinct groups ${requested.join(",")} with ${cash} opening cash`, () => {
      const world = buildInitialWorld(baselineScenario, baselineDefinitionPack,
        createDefaultSimulationConfig(), 42);
      const first = [...world.productionUnits.values()].find(u => (u.outputInventory.get(goods[0]!) ?? 0) > 0)!;
      const second = [...world.productionUnits.values()].find(u =>
        u.seed.regionKey === first.seed.regionKey && u.productionUnitId !== first.productionUnitId)!;
      const region = [...world.regions.values()].find(r => r.seed.key === first.seed.regionKey)!;
      const state = world.states.get(region.controllerStateId!)!;
      const buyer = [...world.cohorts.values()].find(c => c.seed.regionKey === region.seed.key)!;
      const market = [...world.markets.values()].find(m => m.seed.regionKey === region.seed.key)!;
      const currency = region.settlementCurrencyId;
      const opening: WorldState = {
        ...world,
        markets: new Map(world.markets).set(market.marketId, {
          ...market, priceByGood: new Map(market.priceByGood).set(goods[0]!, 1).set(goods[1]!, 1).set(goods[2]!, 1),
        }),
        productionUnits: new Map(world.productionUnits)
          .set(first.productionUnitId, { ...first, wallet: new Map(first.wallet).set(currency, 0),
            outputInventory: new Map(first.outputInventory).set(goods[0]!, requested[0]!) })
          .set(second.productionUnitId, { ...second, wallet: new Map(second.wallet).set(currency, 0),
            outputInventory: new Map(second.outputInventory).set(goods[1]!, requested[1]!) }),
        states: new Map(world.states).set(state.stateId, {
          ...state, treasury: new Map(state.treasury).set(currency, 0),
          publicInventory: new Map(state.publicInventory).set(goods[2]!, requested[2]!),
        }),
        cohorts: new Map(world.cohorts).set(buyer.cohortId, {
          ...buyer, wallet: new Map(buyer.wallet).set(currency, cash),
          householdInventory: new Map(buyer.householdInventory).set(goods[0]!, 0).set(goods[1]!, 0).set(goods[2]!, 0),
        }),
      };
      const sellers = [
        { type: "PRODUCTION_UNIT", productionUnitId: first.productionUnitId },
        { type: "PRODUCTION_UNIT", productionUnitId: second.productionUnitId },
        { type: "STATE", stateId: state.stateId },
      ] as const;
      const intents: MarketIntent[] = goods.flatMap((goodId, i): MarketIntent[] => [
        { id: createMarketIntentId("mi:physical-buy-" + i), actor: { type: "COHORT", cohortId: buyer.cohortId },
          regionId: region.regionId, goodId, side: "BUY", purpose: "CONSUMPTION",
          inventoryBucket: "GENERAL", desiredQuantity: requested[i]!, maxSpend: requested[i]!,
          sourcePlanId: "plan:physical-wallet" },
        { id: createMarketIntentId("mi:physical-sell-" + i), actor: sellers[i]!,
          regionId: region.regionId, goodId, side: "SELL", purpose: "INVENTORY_REBALANCE",
          inventoryBucket: i === 2 ? "GENERAL" : "OUTPUT", desiredQuantity: requested[i]!,
          sourcePlanId: "plan:physical-wallet" },
      ]);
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
      expect(lots.map(lot => lot.goodId)).toEqual(goods);
      expect(lots.map(lot => lot.quantity)).toEqual(expected);
      expect(lots.map(lot => lot.id.split("/").at(-1))).toEqual(["1", "2", "3"]);
      expect(lots.reduce((sum, lot) => sum + units(lot.quantity * lot.buyerGrossUnitPrice), 0n))
        .toBeLessThanOrEqual(units(cash));

      const settled = applyMarketSettlementTransition(opening, result);
      const after = settled.cohorts.get(buyer.cohortId)!;
      const firstAfter = settled.productionUnits.get(first.productionUnitId)!;
      const secondAfter = settled.productionUnits.get(second.productionUnitId)!;
      const stateAfter = settled.states.get(state.stateId)!;
      const receipts = [firstAfter.wallet.get(currency), secondAfter.wallet.get(currency), stateAfter.treasury.get(currency)];
      expect(receipts).toEqual(expected);
      expect(after.wallet.get(currency)).toBe(expected.reduce((balance, quantity) => balance - quantity, cash));
      expect(after.wallet.get(currency)!).toBeGreaterThanOrEqual(0);
      const stocks = [firstAfter.outputInventory, secondAfter.outputInventory, stateAfter.publicInventory];
      for (const [i, good] of goods.entries()) {
        expect(after.householdInventory.get(good)).toBe(expected[i]);
        expect(units(stocks[i]!.get(good)!) + units(expected[i]!)).toBe(units(requested[i]!));
      }
      const counter = { value: 0 };
      const journal = lots.map(lot => executeMarketSettlement(lot, 3, 8, counter));
      expect(counter.value).toBe(3);
      expect(new Set(journal.map(bundle => bundle.bundleId)).size).toBe(3);
      expect(journal.map(bundle => bundle.marketSaleTransaction.moneyAmount)).toEqual(expected);
      expect(journal.every(bundle => !bundle.consumptionTaxTransaction)).toBe(true);
      expect(opening.cohorts.get(buyer.cohortId)!.wallet.get(currency)).toBe(cash);
      expect(opening.productionUnits.get(first.productionUnitId)!.outputInventory.get(goods[0]!)).toBe(requested[0]);
      expect(opening.productionUnits.get(second.productionUnitId)!.outputInventory.get(goods[1]!)).toBe(requested[1]);
      expect(opening.states.get(state.stateId)!.publicInventory.get(goods[2]!)).toBe(requested[2]);
      expect(context.marketAllocations).toHaveLength(0);
    });
  }
});
