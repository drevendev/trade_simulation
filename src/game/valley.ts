import type { DefinitionPack, NeedCategoryDefinition } from "../config/definitionPack";
import { deriveKeyedRandom } from "../config/rng";
import type { ScenarioDefinition } from "../config/scenarioDefinition";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { GoodId } from "../domain/id";
import { executeM5AutonomousRegionalTradeTick, type M5AutonomousRegionalTradeOptions } from "../simulation/m5AutonomousRegionalTradeTick";
import { buildInitialWorld, type WorldState } from "../simulation/worldState";
import type { Geography, Town } from "./geography";
import { goods, inputs, minerals, type Good, type Settlement } from "./model";
import { advanceFrontier, initialFrontier, initialWorks, type Frontier } from "./frontier";

// The engine settles in crowns. The atlas quotes smaller prices in pennies.
// Modest wallet magnitudes keep multi-region payments within the engine's
// original precision tolerances, even with many simultaneous shipments.
export const pennies = 100;
const currency = "currency:crown";
const state = "state:valley";
const authority = "authority:valley";
const clan = "clan:valley";
const region = (city: string) => "region:" + city;
export const goodId = (good: Good) => ("good:" + good) as GoodId;
export const cityOf = (regionKey: string) => regionKey.slice("region:".length);
const resource = (g: Good) => "resource:" + g;

const industries = {
  food:   { batch: 38, workers: 10, price: 5, need: "ESSENTIAL_FOOD" },
  grain:  { batch: 32, workers: 11, price: 2, need: null },
  wood:   { batch: 12, workers: 5,  price: 3, need: null },
  stone:  { batch: 12, workers: 7,  price: 5, need: "COMFORT" },
  iron:   { batch: 8,  workers: 6,  price: 10, need: null },
  copper: { batch: 4,  workers: 4,  price: 9, need: null },
  tools:  { batch: 10, workers: 6,  price: 20, need: "SERVICES" },
  cloth:  { batch: 10, workers: 9,  price: 9, need: "BASIC_GOODS" },
} as const;

const ingredients = (g: Good, factor = 1) => Object.fromEntries(
  Object.entries(inputs[g]).map(([key, amount]) => [goodId(key as Good), amount * factor]),
);

function need(g: "food" | "cloth" | "tools" | "stone", priority: number): NeedCategoryDefinition {
  return {
    id: industries[g].need, perCapitaTarget: g === "tools" ? .08 : industries[g].batch / 100, priority,
    priceSensitivity: 1, inventoryCarryoverTicks: 1,
    substitutionGoods: [{ goodId: goodId(g), basePreference: 1, qualityFactor: 1 }],
  };
}

const pack: DefinitionPack = {
  id: "living-world", version: "1",
  goods: Object.fromEntries(goods.map(g => [goodId(g), {
    id: goodId(g), name: g, unitLabel: "units", cargoWeightPerUnit: 1,
    spoilageRatePerTick: g === "food" ? .04 : 0,
    consumerNeedCategory: industries[g].need, referencePrice: industries[g].price / pennies, tradable: true,
  }])),
  recipes: Object.fromEntries(goods.map(g => ["recipe:" + g, {
    id: "recipe:" + g, outputGoodId: goodId(g), outputPerBatch: industries[g].batch,
    laborCategory: "GENERAL", laborPerBatch: industries[g].workers * .75, batchesPerCapitalUnit: 1,
    inputsPerBatch: ingredients(g), investmentGoodsPerCapitalUnit: {}, minimumStartupCapital: 0,
    baseThroughputFactor: 1, infrastructureCategory: g, depreciationRatePerTick: 0,
    ...(minerals.some(m => m === g) ? { extractionResourceId: resource(g), extractedResourcePerBatch: industries[g].batch } : {}),
  }])),
  needCategories: {
    ESSENTIAL_FOOD: need("food", 4), BASIC_GOODS: need("cloth", 3),
    SERVICES: need("tools", 2), COMFORT: need("stone", 1),
  },
  eventDefinitions: {}, metricDefinitions: {},
};

function draw(seed: number, tick: number, key: string) {
  return deriveKeyedRandom({ seed, tick, phase: "valley", key });
}

// Fields support both grain and textile fibres. Processors also benefit from
// proximity to their raw materials. A small local industry can still import.
export function endowment(town: Town, g: Good) {
  const r = town.resources;
  if (g === "food") return .35 + .35 * r.grain;
  if (g === "cloth") return .2 + .55 * r.grain + .1 * r.wood;
  if (g === "tools") return .2 + .35 * r.iron + .25 * r.copper + .1 * r.wood;
  return r[g];
}

export type Land = Pick<Geography, "seed" | "towns" | "roads">;
export type Valley = WorldState & { readonly frontier: Frontier };
export function openValley(land: Land): Valley {
  const { seed, towns, roads } = land;
  const variation = (key: string) => draw(seed, 0, key) * 2 - 1;
  const scenario: ScenarioDefinition = {
    id: "world", name: "Tradecraft", description: "Regional markets", version: "1", definitionPackId: pack.id,
    states: [{ key: state, name: "Valley", treasury: {}, publicInventory: {}, policy: { m4ProductionPlanning: {
        minimumWageFloorByRegionKey: {}, mandatoryKnownCashByProductionUnitKey: {},
      } },
      effectiveCurrencyRegime: { currencyKey: currency, policyAuthorityKey: authority, regimeType: "INDEPENDENT_FLOAT" } }],
    currencies: [{ key: currency, code: "CRN", issuerAuthorityKey: authority }],
    monetaryAuthorities: [{ key: authority, currencyKey: currency, memberStateKeys: [state], wallet: {}, fxPools: [] }],
    clans: [{ key: clan, name: "Valley", treasury: {}, preferences: {} }],
    geography: towns.map(t => ({
      key: region(t.id), name: t.name.en, controllerStateKey: state, settlementCurrencyKey: currency,
      settlementLevel: t.frontier ? 0 : initialWorks(t.population),
      infrastructure: Object.fromEntries(goods.map(g => [g, 1])),
      climateHabitabilityInputs: { fertility: t.resources.grain, forest: t.resources.wood },
      deposits: minerals.map(g => ({
        resourceId: resource(g), initiallyKnown: true,
        initialQuantity: Math.round(industries[g].batch * (32_000 + 140_000 * t.resources[g])),
      })),
    })),
    markets: towns.map(t => ({
      regionKey: region(t.id),
      initialPriceByGood: Object.fromEntries(goods.map(g => [
        goodId(g), industries[g].price / pennies * (1.3 - .6 * endowment(t,g) + .13 * variation("price:" + t.id + g)),
      ])),
    })),
    transportLinks: roads.map((road, i) => ({
      key: "link:" + i, fromRegionKey: region(road.from), toRegionKey: region(road.to),
      bidirectional: true, distance: road.distance, baseCapacity: 32, condition: 1, baseTransportCost: 0,
      transitTicks: 1, routinePhysicalLossRate: 0, feeReceiverStateKey: state,
    })),
    cohorts: towns.map(t => ({
      key: "cohort:" + t.id, regionKey: region(t.id), clanKey: clan, ageBand: "WORKING", stratum: "WORKING_MIDDLE",
      laborCategory: "GENERAL", population: t.frontier ? 0 : t.population,
      wallet: { [currency]: t.frontier ? 0 : t.population * 2000 / pennies }, householdInventory: {},
      healthIndex: 1, prosperityEma: .85, essentialSatisfactionEma: 1, realIncomePerCapitaEma: 10,
      employmentRateEma: 1, migrationPressureEma: 0, mobilityAccumulator: 0, wageSignal: 10,
    })),
    productionUnits: towns.flatMap(t => goods.map(g => ({
      key: "unit:" + t.id + "-" + g, regionKey: region(t.id), recipeId: "recipe:" + g,
      owner: { type: "CLAN" as const, key: clan }, status: t.frontier ? "MOTHBALLED" as const : "ACTIVE" as const,
      wallet: { [currency]: t.frontier ? 0 : 3_000_000 / pennies }, wageOffer: 15 / pennies,
      inputInventory: t.frontier ? {} : ingredients(g, t.population / 100), outputInventory: {},
      installedCapital: t.frontier ? 0 : t.population / 100 * (1.45 + .72 * endowment(t,g) + .06 * variation("capital:" + t.id + g)),
      condition: 1,
    }))),
  };
  const config = createDefaultSimulationConfig();
  const world = buildInitialWorld(scenario, pack, {
    ...config, population: { ...config.population, minHouseholdCashPerCapita: 0, liquidityFloorShare: 0 },
    production: { ...config.production, maxInputCriticality: 1, inputCoverageTicks: .85 },
  }, seed);
  return { ...world, frontier: initialFrontier(land) };
}

function routes(world: WorldState, land: Land, quality: number[]): M5AutonomousRegionalTradeOptions {
  const market = world.simulationConfig.markets;
  const prices = new Map([...world.markets.values()].map(m => [cityOf(m.seed.regionKey), m.priceByGood]));
  const factors = new Map<string, number>();
  land.roads.forEach(({from,to},i) => {
    factors.set(from + "/" + to, quality[i]!);
    factors.set(to + "/" + from, quality[i]!);
  });
  const direction = new Map([...world.transportLinks].map(([id, link]) => {
    const town = (key: typeof link.fromRegionId) => cityOf(world.regions.get(key)!.seed.key);
    return [id, town(link.fromRegionId) + "/" + town(link.toRegionId)];
  }));

  // Each market may book one import and one export per good per turn.
  // Permits follow the largest prior price spreads along actual roads.
  // The trade phase still checks live quotes, stocks, demand and budgets.
  const permits = new Map<string, number>();
  for (const g of goods) {
    const id = goodId(g);
    const candidates = land.roads.map(({from,to},i) => {
      const ratio = prices.get(to)!.get(id)! / prices.get(from)!.get(id)!;
      return { from: ratio > 1 ? from : to, to: ratio > 1 ? to : from,
        score: Math.abs(Math.log(ratio)) * quality[i]!, factor: quality[i]! };
    }).filter(lane => lane.factor > 0).sort((a,b) => b.score - a.score);
    const sellers = new Set<string>(), buyers = new Set<string>();
    for (const lane of candidates) {
      if (sellers.has(lane.from) || buyers.has(lane.to)) continue;
      sellers.add(lane.from);
      buyers.add(lane.to);
      const quota = Math.max(1, Math.round(Math.min(4, industries[g].batch * .22) * lane.factor));
      permits.set(lane.from + "/" + lane.to + id, quota);
    }
  }
  return {
    procurement: {
      taxPolicy: { getConsumptionTaxRate: () => 0, getCollectionEfficiency: () => 1 },
      wageTaxPolicy: { assessWageIncomeTax: () => 0, getCollectionEfficiency: () => 1 },
      priceConfig: {
        shortageSignalWeight: market.shortageSignalWeight!, inventorySignalWeight: market.inventorySignalWeight!,
        basePriceAdjustmentSpeed: market.basePriceAdjustmentSpeed!, maxAbsoluteLogPriceMovePerTick: market.maxAbsoluteLogPriceMovePerTick!,
        targetInventoryCoverageTicks: market.targetInventoryCoverageTicks!, minimumPrice: .5 / pennies, maximumPrice: 60 / pennies,
      },
    },
    scorePolicy: { tradeProfitWeight: 1, shortageWeight: 0, minimumTradeScore: .12, maximumShortagePremiumShare: 0 },
    transportFeeCostPolicy: { minimumConditionForCost: .01, maximumConditionCostMultiplier: 10 },
    infrastructureFactors: new Map([...direction].map(([id, key]) => [id, factors.get(key)!])),
    phase1TradeLawProvider: query => permits.get(direction.get(query.linkId)! + query.goodId),
    phase1TariffLawProvider: () => 0,
    planHouseholdNeedsInPhase2: true, settleLaborAndProductionInPhase5: true,
    settleMainMarketInPhase8: true, realizeHouseholdConsumptionInPhase9: true,
  };
}

// The valley's seasonal work calendar changes available capacity. All plans,
// wages, production, payments, prices and cargo belong to the canonical runner.
// Experimental scenario input, not a canonical EventInstance or stock loss.
export interface SupplyShock {
  readonly city: string;
  readonly good: Good;
  readonly startTurn: number;
  readonly endTurnExclusive: number;
  readonly capacityFactor: number;
}

function validateSupplyShock(shock: SupplyShock, land: Land) {
  if (!land.towns.some(t => t.id === shock.city && !t.frontier) ||
      !goods.includes(shock.good) ||
      !Number.isSafeInteger(shock.startTurn) || shock.startTurn < 1 ||
      !Number.isSafeInteger(shock.endTurnExclusive) ||
      shock.endTurnExclusive <= shock.startTurn ||
      !Number.isFinite(shock.capacityFactor) ||
      shock.capacityFactor < 0 || shock.capacityFactor >= 1) {
    throw new RangeError("Invalid experimental supply shock");
  }
}

function workingSeason(world: WorldState, tick: number, shock?: SupplyShock): WorldState {
  const regions = new Map(world.regions);
  for (const [id, site] of regions) {
    const prices = [...world.markets.values()].find(m => m.seed.regionKey === site.seed.key)!.priceByGood;
    const infrastructure = Object.fromEntries(goods.map((g, i) => {
      const season = Math.sin(2 * Math.PI * (tick / 48 + i / 8));
      const weather = draw(world.seed, Math.floor(tick / 4), site.seed.key + g) - .5;
      const relative = prices.get(goodId(g))! * pennies / industries[g].price;
      // Quantize the seasonal signal, never money or goods. Native sin and
      // log can otherwise differ in their last bit between JS engines.
      const capacity = .63 + .16 * season + .2 * weather + .6 * Math.log(relative) + .13 * site.seed.settlementLevel;
      const seasonal = Math.max(.25, Math.min(1, Math.round(capacity * 1e8) / 1e8));
      const affected = shock && cityOf(site.seed.key) === shock.city && g === shock.good &&
        tick >= shock.startTurn && tick < shock.endTurnExclusive;
      // The seasonal factor is recalculated from scratch each turn. The
      // disruption cannot compound or permanently damage installed capital.
      return [g, affected ? seasonal * shock.capacityFactor : seasonal];
    }));
    regions.set(id, { ...site, seed: { ...site.seed, infrastructure } });
  }
  return { ...world, regions };
}


// Household consumption already removes materials and money in the engine.
// The fraction of completed building and maintenance work is constrained by
// the scarcer of stone and tools. These benefits enter the following turn.
export function develop(town: Town, population: number, works: number, prosperity: number,
  coverage: Settlement["coverage"], tick: number) {
  const { food, cloth, stone, tools } = coverage;
  const built = Math.min(stone, tools);
  const living = food * .52 + cloth * .24 + built * .24;
  const welfare = prosperity * .88 + living * .12;
  const upkeep = .6 + .34 * works;
  const next = Math.max(0, Math.min(1, works + (built - upkeep) * .035));
  // Seasonal population review. Housing limits settlement size even in a boom.
  const housing = town.population * (.79 + next * .68);
  const target = housing * (1 + 1.1 * (welfare - .87));
  const limit = Math.max(1, Math.round(population * .025));
  const growth = tick % 12 ? 0 : Math.max(-limit, Math.min(limit, Math.round((target - population) * .15)));
  return { population: population + growth, growth, works: next, prosperity: welfare,
    stage: Math.min(4, Math.floor(next * 5)), coverage };
}

export function advanceValley(previous: Valley, tick: number, land: Land, shock?: SupplyShock) {
  if (shock) validateSupplyShock(shock, land);
  const opening = workingSeason(previous, tick, shock);
  const quality = previous.frontier.roads.map((road, i) => {
    const { from, to } = land.roads[i]!;
    return previous.frontier.sites[from]!.draining || previous.frontier.sites[to]!.draining ? 0 : road.factor;
  });
  const result = executeM5AutonomousRegionalTradeTick(opening, tick, (world, context) =>
    context.phase !== 1 ? context : {
      ...context,
      effectiveJurisdictionByRegion: new Map([...world.regions].map(([id, r]) => [id, r.controllerStateId])),
    }, (_phase, world) => world, routes(opening, land, quality));
  if (result.reconciliationErrors !== null) throw Error(JSON.stringify(result.reconciliationErrors));
  const { world, context } = result;
  const settlements: Record<string, Settlement> = {};
  for (const execution of context.householdConsumptionExecutions!) {
    const household = world.cohorts.get(execution.cohortId)!;
    const site = [...world.regions.values()].find(r => r.seed.key === household.seed.regionKey)!;
    const city = cityOf(site.seed.key);
    const town = land.towns.find(t => t.id === city)!;
    const met = (g: Good) => execution.categories.find(c => c.categoryId === industries[g].need)!.coverage;
    const change = develop(town, household.seed.population, site.seed.settlementLevel, household.seed.prosperityEma,
      { food: met("food"), cloth: met("cloth"), stone: met("stone"), tools: met("tools") }, tick);
    settlements[city] = { ...change, state: "active", founded: previous.frontier.sites[city]!.founded,
      netMigration: 0, cash: 0 };
  }
  const next = advanceFrontier(world, previous.frontier, land, settlements, tick);
  for (const household of next.world.cohorts.values()) {
    const s = settlements[cityOf(household.seed.regionKey)]!;
    s.cash = s.population ? [...household.wallet.values()].reduce((a,b) => a+b, 0) * pennies / s.population : 0;
  }
  return { ...next, context, settlements, roadCapacity: next.world.frontier.roads.map(r => r.factor * 32) };
}
