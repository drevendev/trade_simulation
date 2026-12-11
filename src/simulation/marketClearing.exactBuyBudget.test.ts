import { describe, expect, it } from "vitest";
import type { ClanId, CurrencyId, GoodId, MarketId, RegionId, StateId } from "../domain/id";
import { computeEffectiveDemand, computeLocalClearing, type LocalClearingInput } from "./marketClearing";
import { createMarketIntentId, type MarketIntent } from "./marketIntent";
import { buildInitialWorld, type WorldState } from "./worldState";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import type { SimulationConfig } from "../config/simulationConfig";
import { initializeTickContext } from "./tickOrchestrator";
import { applyMarketSettlementTransition, executeAllocation } from "./marketSettlementTransition";
import { executeMarketSettlement } from "./marketSettlement";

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
          expect(lots.reduce((sum, lot) => sum + units(lot.quantity * lot.buyerGrossUnitPrice), 0n),
            "BUY_CAP_EXACT_GROSS_DEBIT").toBeLessThanOrEqual(units(cap));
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

function createTestConfig(): SimulationConfig {
  return {
    configVersion: "1.0.0",
    numeric: {
      moneyEpsilon: 1e-9,
      quantityEpsilon: 1e-9,
      populationEpsilon: 1e-6,
      rateEpsilon: 1e-12,
      reconciliationRelativeTolerance: 1e-9,
      maxFiniteMagnitude: 1e15,
    },
    cadence: {
      productionLifecycleReviewEveryTicks: 3,
      investmentReviewEveryTicks: 3,
      clanDistributionEveryTicks: 3,
      fiscalPolicyReviewEveryTicks: 3,
      monetaryPolicyReviewEveryTicks: 1,
      expansionReviewEveryTicks: 3,
      stateFormationReviewEveryTicks: 6,
    },
    markets: {
      shortageSignalWeight: 0.5,
      inventorySignalWeight: 0.5,
      basePriceAdjustmentSpeed: 0.1,
      maxAbsoluteLogPriceMovePerTick: 0.1,
      targetInventoryCoverageTicks: 1.0,
      expectationAlpha: 0.1,
    },
    trade: {},
    production: {},
    labor: {},
    population: {},
    clans: {},
    fiscal: {},
    monetary: {},
    expansion: {},
    events: {},
    performance: {},
  };
}

const FOOD = "good:food" as GoodId;

function buildWorld(): WorldState {
  return buildInitialWorld(baselineScenario, baselineDefinitionPack, createTestConfig(), 42);
}

describe("REQ-MARKET-003 clearing to stock and journal (#1318)", () => {
  for (const reverseQuantities of [false, true]) {
    it(`bounds actual wallet debit and both receipts, reversed=${reverseQuantities}`, () => {
      // Actor keys order PU before STATE regardless of intent IDs. Swap the
      // quantities assigned to those fixed physical endpoints instead.
      const requested = reverseQuantities ? [...witness].reverse() : [...witness];
      const original = buildWorld();
      const unit = [...original.productionUnits.values()].find(
        u => (u.outputInventory.get(FOOD) ?? 0) > 0,
      )!;
      const region = [...original.regions.values()].find(
        r => r.seed.key === unit.seed.regionKey,
      )!;
      const state = original.states.get(region.controllerStateId!)!;
      const buyer = [...original.cohorts.values()].find(
        c => c.seed.regionKey === region.seed.key,
      )!;
      const cur = region.settlementCurrencyId;
      const opening: WorldState = {
        ...original,
        productionUnits: new Map(original.productionUnits).set(unit.productionUnitId, {
          ...unit,
          wallet: new Map(unit.wallet).set(cur, 0),
          outputInventory: new Map(unit.outputInventory).set(FOOD, requested[0]!),
        }),
        states: new Map(original.states).set(state.stateId, {
          ...state,
          treasury: new Map(state.treasury).set(cur, 0),
          publicInventory: new Map(state.publicInventory).set(FOOD, requested[1]!),
        }),
        cohorts: new Map(original.cohorts).set(buyer.cohortId, {
          ...buyer,
          wallet: new Map(buyer.wallet).set(cur, 1),
          householdInventory: new Map(buyer.householdInventory).set(FOOD, 0),
        }),
      };
      const buy: MarketIntent = {
        id: createMarketIntentId("mi:stock-buy"),
        actor: { type: "COHORT", cohortId: buyer.cohortId },
        regionId: region.regionId, goodId: FOOD, side: "BUY", purpose: "CONSUMPTION",
        inventoryBucket: "GENERAL", desiredQuantity: 2, maxSpend: cap,
        sourcePlanId: "plan:stock-buy",
      };
      const sellers: MarketIntent[] = [
        {
          id: createMarketIntentId("mi:stock-unit"),
          actor: { type: "PRODUCTION_UNIT", productionUnitId: unit.productionUnitId },
          regionId: region.regionId, goodId: FOOD, side: "SELL",
          purpose: "INVENTORY_REBALANCE", inventoryBucket: "OUTPUT",
          desiredQuantity: requested[0]!, sourcePlanId: "plan:stock-unit",
        },
        {
          id: createMarketIntentId("mi:stock-state"),
          actor: { type: "STATE", stateId: state.stateId },
          regionId: region.regionId, goodId: FOOD, side: "SELL",
          purpose: "INVENTORY_REBALANCE", inventoryBucket: "GENERAL",
          desiredQuantity: requested[1]!, sourcePlanId: "plan:stock-state",
        },
      ];
      const ctx = { ...initializeTickContext(3, 42), phase: 8 };
      let projected = opening;
      const lots = computeLocalClearing({
        marketId, regionId: region.regionId, goodId: FOOD, pass: "MAIN",
        marketCurrencyId: cur, buyerIntents: [buy], sellerIntents: sellers,
        computeEffectiveDemand, computeSellableQuantity: intent => intent.desiredQuantity,
        computeGrossUnitPrice: (_, price) => price,
        getTaxationInfo: () => ({
          destinationStateId: null, assessedTaxRate: 0, collectionEfficiency: 1,
        }),
        acceptLiveAllocation: lot => {
          projected = executeAllocation(projected, ctx, lot);
          return true;
        },
      }, new Map(), 3, 1e-8, { value: 0 });
      expect(lots).toHaveLength(2);
      expect(lots.map(lot => lot.sellerIntentId)).toEqual(sellers.map(seller => seller.id));
      // The first lot fits on its own and must not be reduced by the cap.
      expect(lots[0]!.quantity).toBe(requested[0]);
      const settled = applyMarketSettlementTransition(opening, {
        ...ctx, marketAllocations: lots,
      });
      const balances = (world: WorldState) => [
        world.cohorts.get(buyer.cohortId)!.wallet.get(cur)!,
        world.productionUnits.get(unit.productionUnitId)!.wallet.get(cur)!,
        world.states.get(state.stateId)!.treasury.get(cur)!,
        world.cohorts.get(buyer.cohortId)!.householdInventory.get(FOOD)!,
        world.productionUnits.get(unit.productionUnitId)!.outputInventory.get(FOOD)!,
        world.states.get(state.stateId)!.publicInventory.get(FOOD)!,
      ];
      const [cash, unitCash, stateCash, goods, unitStock, stateStock] = balances(settled);
      expect(balances(settled)).toEqual(balances(projected));
      expect(balances(opening)).toEqual([1, 0, 0, 0, ...requested]);
      expect(units(1) - units(cash!)).toBeLessThanOrEqual(units(cap));
      const receipts = units(unitCash!) + units(stateCash!);
      expect(receipts).toBeGreaterThan(0n);
      expect(receipts).toBeLessThanOrEqual(units(cap));

      // The public ledger constructor must record exactly the same seller receipts,
      // not the larger original requested lots. No tax applies to this witness.
      const txCounter = { value: 0 };
      const journal = lots.map(lot => executeMarketSettlement(lot, 3, 8, txCounter));
      expect(txCounter.value).toBe(2);
      expect(new Set(journal.map(bundle => bundle.bundleId)).size).toBe(2);
      expect(journal.every(bundle => !bundle.consumptionTaxTransaction)).toBe(true);
      expect(journal.reduce((sum, bundle) =>
        sum + units(bundle.marketSaleTransaction.moneyAmount!), 0n)).toBe(receipts);
      expect(goods).toBe(lots.reduce((sum, lot) => sum + lot.quantity, 0));
      for (const [index, stock] of [unitStock!, stateStock!].entries()) {
        const lot = lots.find(l => l.sellerIntentId === sellers[index]!.id)!;
        expect(units(stock) + units(lot.quantity)).toBe(units(requested[index]!));
      }
    });
  }
});

describe("REQ-MARKET-003 independent BUY intent envelopes for one actor (#1318)", () => {
  for (const pass of ["MAIN", "PRE_PRODUCTION"] as const) {
    it(`saturates two separate same-actor authorizations at different gross prices in ${pass}`, () => {
      // The materializer owns per-intent authorization, not the actor wallet.
      // An actor-keyed debit accumulator would exhaust the second intent before
      // its first lot. Phase 8 separately owns the shared physical wallet.
      const actor = { type: "CLAN", clanId: "c:shared-buyer" as ClanId } as const;
      const buys: MarketIntent[] = [0.25, 0.5].map((quantity, i) => ({
        id: createMarketIntentId("mi:shared-buyer-" + i), actor,
        regionId, goodId, side: "BUY", purpose: "CONSUMPTION",
        desiredQuantity: quantity, maxSpend: 0.5, sourcePlanId: "plan:shared-buyer-" + i,
      }));
      const sells: MarketIntent[] = [0.125, 0.125, 0.25, 0.25].map((quantity, i) => ({
        id: createMarketIntentId("mi:shared-seller-" + i),
        actor: { type: "CLAN", clanId: ("c:shared-seller-" + i) as ClanId },
        regionId, goodId, side: "SELL", purpose: "INVENTORY_REBALANCE",
        desiredQuantity: quantity, sourcePlanId: "plan:shared-seller-" + i,
      }));
      const taxRate = (intent: MarketIntent) => intent.id === buys[0]!.id ? 1 : 0;
      const run = (reverse: boolean) => {
        const counter = { value: 17 };
        const before = JSON.stringify([buys, sells]);
        const allocations = computeLocalClearing({
          marketId, regionId, goodId, marketCurrencyId: currencyId, pass,
          buyerIntents: reverse ? [...buys].reverse() : buys,
          sellerIntents: reverse ? [...sells].reverse() : sells,
          computeEffectiveDemand, computeSellableQuantity: intent => intent.desiredQuantity,
          computeGrossUnitPrice: (intent, price) => price * (1 + taxRate(intent)),
          getTaxationInfo: intent => ({
            destinationStateId: treasury, assessedTaxRate: taxRate(intent), collectionEfficiency: 1,
          }),
        }, new Map(), 1, 1e-8, counter);
        expect(counter.value).toBe(21);
        expect(JSON.stringify([buys, sells])).toBe(before);
        return allocations;
      };
      const lots = run(false);
      expect(run(true)).toEqual(lots);
      expect(lots.map(lot => lot.quantity)).toEqual([0.125, 0.125, 0.25, 0.25]);
      expect(lots.map(lot => lot.buyerIntentId)).toEqual([buys[0]!.id, buys[0]!.id, buys[1]!.id, buys[1]!.id]);
      expect(lots.map(lot => lot.sellerIntentId)).toEqual(sells.map(intent => intent.id));
      expect(lots.map(lot => lot.buyerGrossUnitPrice)).toEqual([2, 2, 1, 1]);
      expect(lots.map(lot => lot.consumptionTaxAmount)).toEqual([0.125, 0.125, 0, 0]);
      const txCounter = { value: 0 };
      for (const buy of buys) {
        const owned = lots.filter(lot => lot.buyerIntentId === buy.id);
        const exactGross = owned.reduce((sum, lot) => sum + units(lot.quantity * lot.buyerGrossUnitPrice), 0n);
        expect(exactGross).toBe(units(buy.maxSpend!));
        const journal = owned.map(lot => executeMarketSettlement(lot, 3, pass === "MAIN" ? 8 : 4, txCounter));
        expect(journal.reduce((sum, bundle) => sum + units(bundle.marketSaleTransaction.moneyAmount!) +
          units(bundle.consumptionTaxTransaction?.moneyAmount ?? 0), 0n)).toBe(exactGross);
      }
      expect(txCounter.value).toBe(6);
    });
  }
});
