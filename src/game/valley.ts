import type { DefinitionPack, NeedCategoryDefinition } from "../config/definitionPack";
import { deriveKeyedRandom } from "../config/rng";
import type { ScenarioDefinition } from "../config/scenarioDefinition";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { GoodId } from "../domain/id";
import { executeM5AutonomousRegionalTradeTick, type M5AutonomousRegionalTradeOptions } from "../simulation/m5AutonomousRegionalTradeTick";
import { buildInitialWorld, type WorldState } from "../simulation/worldState";
import { cities, goods, type City, type Good } from "./model";

const currency = "currency:crown";
const state = "state:valley";
const authority = "authority:valley";
const clan = "clan:valley";
const region = (city: City) => "region:" + city;
export const goodId = (good: Good) => ("good:" + good) as GoodId;
export function cityOf(regionKey: string): City {
  const city = cities.find(c => region(c) === regionKey);
  if (!city) throw Error("Unknown region " + regionKey);
  return city;
}

const industries = {
  food:  { batch: 50, workers: 30, price: 6,  need: "ESSENTIAL_FOOD", province: "farm",  buyer: "forge" },
  wood:  { batch: 25, workers: 20, price: 8,  need: "BASIC_GOODS",    province: "forest", buyer: "farm" },
  tools: { batch: 10, workers: 15, price: 15, need: "SERVICES",       province: "forge", buyer: "forest" },
} as const;

function need(id: string, good: Good, perCapitaTarget: number, priority: number): NeedCategoryDefinition {
  return {
    id, perCapitaTarget, priority, priceSensitivity: 1, inventoryCarryoverTicks: 1,
    substitutionGoods: [{ goodId: goodId(good), basePreference: 1, qualityFactor: 1 }],
  };
}

const pack: DefinitionPack = {
  id: "valley-goods", version: "1",
  goods: Object.fromEntries(goods.map(g => [goodId(g), {
    id: goodId(g), name: g, unitLabel: "units", cargoWeightPerUnit: 1, spoilageRatePerTick: .02,
    consumerNeedCategory: industries[g].need, referencePrice: industries[g].price, tradable: true,
  }])),
  // A workshop batch represents finished goods made by local labour.
  recipes: Object.fromEntries(goods.map(g => ["recipe:" + g, {
    id: "recipe:" + g, outputGoodId: goodId(g), outputPerBatch: industries[g].batch,
    laborCategory: "GENERAL", laborPerBatch: industries[g].workers, batchesPerCapitalUnit: 1,
    inputsPerBatch: {}, investmentGoodsPerCapitalUnit: {}, minimumStartupCapital: 0,
    baseThroughputFactor: 1, infrastructureCategory: g, depreciationRatePerTick: 0,
  }])),
  needCategories: {
    ESSENTIAL_FOOD: need("ESSENTIAL_FOOD", "food", .5, 4),
    BASIC_GOODS: need("BASIC_GOODS", "wood", .25, 3),
    SERVICES: need("SERVICES", "tools", .1, 2),
    COMFORT: need("COMFORT", "tools", 0, 1),
  },
  eventDefinitions: {}, metricDefinitions: {},
};

function draw(seed: number, tick: number, key: string) {
  return deriveKeyedRandom({ seed, tick, phase: "valley", key });
}

export function openValley(seed: number) {
  const variation = (key: string) => draw(seed, 0, key) * 2 - 1;
  const scenario: ScenarioDefinition = {
    id: "valley", name: "Tradecraft", description: "Four river markets", version: "1", definitionPackId: pack.id,
    states: [{ key: state, name: "Valley", treasury: {}, publicInventory: {}, policy: { m4ProductionPlanning: {
        minimumWageFloorByRegionKey: {}, mandatoryKnownCashByProductionUnitKey: {},
      } },
      effectiveCurrencyRegime: { currencyKey: currency, policyAuthorityKey: authority, regimeType: "INDEPENDENT_FLOAT" } }],
    currencies: [{ key: currency, code: "CRN", issuerAuthorityKey: authority }],
    monetaryAuthorities: [{ key: authority, currencyKey: currency, memberStateKeys: [state], wallet: {}, fxPools: [] }],
    clans: [{ key: clan, name: "Valley", treasury: {}, preferences: {} }],
    geography: cities.map(c => ({
      key: region(c), name: c, controllerStateKey: state, settlementCurrencyKey: currency, settlementLevel: 1,
      infrastructure: { food: 1, wood: 1, tools: 1 }, climateHabitabilityInputs: {}, deposits: [],
    })),
    markets: cities.map(c => ({
      regionKey: region(c),
      initialPriceByGood: Object.fromEntries(goods.map(g => [
        goodId(g), industries[g].price * (1 + .2 * variation("price:" + c + g)),
      ])),
    })),
    transportLinks: cities.filter(c => c !== "capital").map(c => ({
      key: "link:" + c, fromRegionKey: region("capital"), toRegionKey: region(c),
      bidirectional: true, distance: 1, baseCapacity: 5, condition: 1, baseTransportCost: 0,
      transitTicks: 1, routinePhysicalLossRate: 0, feeReceiverStateKey: state,
    })),
    cohorts: cities.map(c => ({
      key: "cohort:" + c, regionKey: region(c), clanKey: clan, ageBand: "WORKING", stratum: "WORKING_MIDDLE",
      laborCategory: "GENERAL", population: 100, wallet: { [currency]: 100_000 }, householdInventory: {},
      healthIndex: 1, prosperityEma: 1, essentialSatisfactionEma: 1, realIncomePerCapitaEma: 10,
      employmentRateEma: 1, migrationPressureEma: 0, mobilityAccumulator: 0, wageSignal: 10,
    })),
    productionUnits: cities.flatMap(c => goods.map(g => ({
      key: "unit:" + c + "-" + g, regionKey: region(c), recipeId: "recipe:" + g,
      owner: { type: "CLAN" as const, key: clan }, status: "ACTIVE" as const,
      wallet: { [currency]: 1_000_000 }, wageOffer: 10, inputInventory: {}, outputInventory: {},
      installedCapital: (industries[g].province === c ? 1.65 : industries[g].buyer === c ? 1.24 : 1.45)
        * (1 + .05 * variation("capital:" + c + g)),
      condition: 1,
    }))),
  };
  const config = createDefaultSimulationConfig();
  return buildInitialWorld(scenario, pack, {
    ...config, population: { ...config.population, minHouseholdCashPerCapita: 0, liquidityFloorShare: 0 },
  }, seed);
}

function routes(world: WorldState, tick: number): M5AutonomousRegionalTradeOptions {
  const market = world.simulationConfig.markets;
  // Daily trading permits use the last published prices. For each commodity
  // the cheapest province may supply the hub and the dearest may buy there.
  // Phase 7 still checks margins, shortages, cash, stock and shared road space.
  const provinces = [...world.markets.values()].filter(m => m.seed.regionKey !== region("capital"));
  const permits = new Map(goods.map(g => {
    const id = goodId(g);
    const ranked = [...provinces].sort((a,b) => a.priceByGood.get(id)! - b.priceByGood.get(id)!);
    return [id, {
      source: cityOf(ranked[0]!.seed.regionKey),
      destination: cityOf(ranked.at(-1)!.seed.regionKey),
    }];
  }));
  return {
    procurement: {
      taxPolicy: { getConsumptionTaxRate: () => 0, getCollectionEfficiency: () => 1 },
      wageTaxPolicy: { assessWageIncomeTax: () => 0, getCollectionEfficiency: () => 1 },
      priceConfig: {
        shortageSignalWeight: market.shortageSignalWeight!, inventorySignalWeight: market.inventorySignalWeight!,
        basePriceAdjustmentSpeed: market.basePriceAdjustmentSpeed!, maxAbsoluteLogPriceMovePerTick: market.maxAbsoluteLogPriceMovePerTick!,
        targetInventoryCoverageTicks: market.targetInventoryCoverageTicks!, minimumPrice: 1, maximumPrice: 60,
      },
    },
    scorePolicy: { tradeProfitWeight: 1, shortageWeight: 1, minimumTradeScore: 0, maximumShortagePremiumShare: 1 },
    transportFeeCostPolicy: { minimumConditionForCost: .01, maximumConditionCostMultiplier: 10 },
    infrastructureFactors: new Map([...world.transportLinks.keys()].map(id => [id, 1])),
    phase1TradeLawProvider: query => {
      const from = cityOf(world.regions.get(query.originRegionId)!.seed.key);
      const to = cityOf(world.regions.get(query.destinationRegionId)!.seed.key);
      const permit = permits.get(query.goodId)!;
      if ((from === permit.source && to === "capital") || (from === "capital" && to === permit.destination)) {
        return 1 + Math.floor(4 * draw(world.seed, tick, query.linkId));
      }
      return undefined;
    },
    phase1TariffLawProvider: () => 0,
    planHouseholdNeedsInPhase2: true, settleLaborAndProductionInPhase5: true,
    settleMainMarketInPhase8: true, realizeHouseholdConsumptionInPhase9: true,
  };
}

// The valley's seasonal work calendar changes available capacity. All plans,
// wages, production, payments, prices and cargo belong to the canonical runner.
function workingSeason(world: WorldState, tick: number): WorldState {
  const regions = new Map(world.regions);
  for (const [id, site] of regions) {
    const prices = [...world.markets.values()].find(m => m.seed.regionKey === site.seed.key)!.priceByGood;
    const infrastructure = Object.fromEntries(goods.map((g, i) => {
      const season = Math.sin(2 * Math.PI * (tick / 48 + i / 3));
      const weather = draw(world.seed, Math.floor(tick / 4), site.seed.key + g) - .5;
      const relative = prices.get(goodId(g))! / industries[g].price;
      return [g, Math.max(.25, Math.min(1, .73 + .18 * season + .28 * weather + .5 * Math.log(relative)))];
    }));
    regions.set(id, { ...site, seed: { ...site.seed, infrastructure } });
  }
  return { ...world, regions };
}

export function advanceValley(previous: WorldState, tick: number) {
  const opening = workingSeason(previous, tick);
  const result = executeM5AutonomousRegionalTradeTick(opening, tick, (world, context) =>
    context.phase !== 1 ? context : {
      ...context,
      effectiveJurisdictionByRegion: new Map([...world.regions].map(([id, r]) => [id, r.controllerStateId])),
    }, (_phase, world) => world, routes(opening, tick));
  if (result.reconciliationErrors !== null) throw Error(JSON.stringify(result.reconciliationErrors));
  return result;
}
