import { describe, expect, it, vi } from "vitest";
import * as livePlan from "./phase7LiveWorldPlan";
import { previewPhase7RankedCandidatesBeforeFx, selectPhase7TradeCandidates } from "./tradeCandidateSelection";
import { createMarketIntentId } from "./marketIntent";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import type { NeedCategoryDefinition } from "../config/definitionPack";
import { createPhase2LaborSupplyPlanningHandler } from "./laborSupplyPlanning";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { GoodId } from "../domain/id";
import { cargoCapacityUse, effectiveTransportLinkCapacity } from "./transportCapacity";
import type { PhaseHandler } from "./tickOrchestrator";
import { marketPriceKey } from "./phase6MarketPriceFormation";
import type { FxLedgerLeg } from "./fxSettlement";
import type { M4ClosedEconomyOptions } from "./m4ClosedEconomyOrchestrator";
import {
  executeM5AutonomousRegionalTradeTick, type M5AutonomousRegionalTradeOptions,
} from "./m5AutonomousRegionalTradeTick";
import {
  buildInitialWorld, type WorldState, type ProductionUnitState, type RegionState,
} from "./worldState";

const IRON = "good:iron" as GoodId;
// The fixture upstream represents the real Phase-1 jurisdiction activator.
// Frozen trade/tax law must never infer it from WorldState at Phase 7.
const households: PhaseHandler = (world, context) => {
  if (context.phase === 1) {
    return {
      ...context,
      effectiveJurisdictionByRegion: new Map([...world.regions].map(
        ([id, region]) => [id, region.controllerStateId] as const,
      )),
    };
  }
  return context.phase === 2 ? { ...context, householdMarketIntents: [] } : context;
};

/** Two genuinely linked border markets, two legal currencies and real actors.
 * No caller-provided Phase-2 orders, Phase-4 fills, Phase-7 quotes, FX or cargo. */
function fixture(keepAmbiguousFx = false) {
  const initial = buildInitialWorld(
    baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 42,
  );
  const source = [...initial.regions.values()].find(
    r => r.seed.key === "region:a4-border",
  )!;
  const destination = [...initial.regions.values()].find(
    r => r.seed.key === "region:b4-chokepoint",
  )!;
  const link = [...initial.transportLinks.values()].find(
    l => l.fromRegionId === source.regionId && l.toRegionId === destination.regionId,
  )!;
  expect(link).toBeDefined();

  const templates = [...initial.productionUnits.values()].slice(0, 4);
  expect(templates).toHaveLength(4);
  const makeUnit = (
    template: ProductionUnitState, region: RegionState,
    status: "ACTIVE" | "CLOSING", cash: number, iron: number,
  ): ProductionUnitState => ({
    ...template,
    seed: { ...template.seed, regionKey: region.seed.key, recipeId: "recipe:tools-craft" },
    status,
    installedCapital: status === "ACTIVE" ? 5 : 0,
    wallet: new Map([[region.settlementCurrencyId, cash]]),
    inputInventory: iron === 0 ? new Map() : new Map([[IRON, iron]]),
    outputInventory: new Map(),
    investmentInventory: new Map(),
  });
  const buyerA = makeUnit(templates[0]!, source, "ACTIVE", 1_000_000, 0);
  const sellerA = makeUnit(templates[1]!, source, "CLOSING", 5, 500);
  const buyerB = makeUnit(templates[2]!, destination, "ACTIVE", 1_000_000, 0);
  const sellerB = makeUnit(templates[3]!, destination, "CLOSING", 5, 2);
  const markets = new Map(
    [...initial.markets].filter(([, market]) =>
      market.seed.regionKey === source.seed.key ||
      market.seed.regionKey === destination.seed.key,
    ).map(([id, market]) => [
      id, { ...market, priceByGood: new Map(market.priceByGood).set(
        IRON, market.seed.regionKey === source.seed.key ? 1 : 100,
      ) },
    ] as const),
  );
  const matchesPool = (base: string, quote: string): boolean =>
    (base === source.settlementCurrencyId && quote === destination.settlementCurrencyId) ||
    (quote === source.settlementCurrencyId && base === destination.settlementCurrencyId);
  const pairIds = [...initial.monetaryAuthorities.values()].flatMap(
    authority => [...authority.fxPools].filter(([, pool]) =>
      matchesPool(pool.baseCurrencyId, pool.quoteCurrencyId),
    ).map(([id]) => id),
  );
  expect(pairIds.length).toBeGreaterThan(1);
  const chosenPair = pairIds[0]!;
  const monetaryAuthorities = new Map([...initial.monetaryAuthorities].map(([id, authority]) => [
    id, { ...authority, fxPools: keepAmbiguousFx
      ? authority.fxPools
      : new Map([...authority.fxPools].filter(([poolId, pool]) =>
        !matchesPool(pool.baseCurrencyId, pool.quoteCurrencyId) || poolId === chosenPair,
      )) },
  ] as const));
  const world: WorldState = {
    ...initial,
    regions: new Map([[source.regionId, source], [destination.regionId, destination]]),
    markets,
    productionUnits: new Map([
      [buyerA.productionUnitId, buyerA], [sellerA.productionUnitId, sellerA],
      [buyerB.productionUnitId, buyerB], [sellerB.productionUnitId, sellerB],
    ]),
    transportLinks: new Map([[link.linkId, link]]),
    monetaryAuthorities,
  };
  const config = world.simulationConfig.markets;
  const procurement: M4ClosedEconomyOptions = {
    taxPolicy: {
      getConsumptionTaxRate: () => 0.05,
      getCollectionEfficiency: () => 1,
    },
    wageTaxPolicy: {
      assessWageIncomeTax: () => 0,
      getCollectionEfficiency: () => 1,
    },
    priceConfig: {
      shortageSignalWeight: config.shortageSignalWeight!,
      inventorySignalWeight: config.inventorySignalWeight!,
      basePriceAdjustmentSpeed: config.basePriceAdjustmentSpeed!,
      maxAbsoluteLogPriceMovePerTick: config.maxAbsoluteLogPriceMovePerTick!,
      targetInventoryCoverageTicks: config.targetInventoryCoverageTicks!,
      minimumPrice: 0.001,
      maximumPrice: 1_000_000,
    },
  };
  const options: M5AutonomousRegionalTradeOptions = {
    procurement,
    scorePolicy: {
      tradeProfitWeight: 1, shortageWeight: 1,
      minimumTradeScore: -100, maximumShortagePremiumShare: 1,
    },
    transportFeeCostPolicy: {
      minimumConditionForCost: 0.01, maximumConditionCostMultiplier: 10,
    },
    infrastructureFactors: new Map([[link.linkId, 1]]),
    phase1TradeLawProvider: query =>
      query.linkId === link.linkId && query.goodId === IRON ? null : undefined,
    phase1TariffLawProvider: query => query.goodId === IRON ? 0.1 : 0,
  };
  return { world, options, source, destination, link, buyerA, sellerA, buyerB, sellerB };
}

function run(
  f: ReturnType<typeof fixture>,
  observer?: Parameters<typeof executeM5AutonomousRegionalTradeTick>[5],
) {
  return executeM5AutonomousRegionalTradeTick(
    f.world, 7, households, (_phase, world) => world, f.options, observer,
  );
}

describe("M5 #675 autonomous Phase-11 FX close", () => {
  // SLP-1221-01 / HANDOFF-REPAIR-M5-006. Capture the ordinary live planner's
  // return value with a call-through spy: never replace prices, candidates,
  // ranks, reservations, actor matching or monetary-close evidence.
  it.each([false, true])("derives full-tick epsilon-rank inversion (positive residual=%s)", positiveResidual => {
    const f = fixture();
    const initial = buildInitialWorld(
      baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 42,
    );
    const delta = [...initial.regions.values()].find(r => r.seed.key === "region:d6-plains")!;
    const gamma = [...initial.regions.values()].find(r => r.seed.key === "region:c4-trade")!;
    const deltaLink = [...initial.transportLinks.values()].find(l =>
      l.fromRegionId === f.source.regionId && l.toRegionId === delta.regionId)!;
    // A third directed link in this reduced test world. Keep a distinct real
    // link identity and resolve its endpoints explicitly; no invented quote.
    const gammaTemplate = [...initial.transportLinks.values()].find(l =>
      l.toRegionId === gamma.regionId && l.fromRegionId !== f.source.regionId)!;
    expect(deltaLink).toBeDefined();
    expect(gammaTemplate).toBeDefined();
    const routes = [
      { region: f.destination, template: f.link },
      { region: delta, template: deltaLink },
      { region: gamma, template: gammaTemplate },
    ].sort((a, b) => a.region.regionId < b.region.regionId ? -1 : 1)
      .map(({ region, template }, i) => ({
        region, name: (["C", "B", "A"] as const)[i]!,
        link: { ...template, fromRegionId: f.source.regionId, toRegionId: region.regionId,
          travelTicks: 2, feeReceiver: null,
          seed: { ...template.seed, fromRegionKey: f.source.seed.key, toRegionKey: region.seed.key,
            baseTransportCost: 0, baseCapacity: 150, condition: 1 } },
      }));
    const sourceCurrency = f.source.settlementCurrencyId;
    expect(new Set([sourceCurrency, ...routes.map(r => r.region.settlementCurrencyId)]).size).toBe(4);
    expect(new Set(routes.map(r => r.link.linkId)).size).toBe(3);
    const allPools = [...initial.monetaryAuthorities.values()].flatMap(a => [...a.fxPools.values()]);
    const pairs = routes.map(route => {
      const currency = route.region.settlementCurrencyId;
      // Exercise both directions while making the per-unit conversion factor
      // identical, so destination prices determine the score gaps.
      const sourceIsBase = route.name !== "B";
      const pool = allPools.find(p => sourceIsBase
        ? p.baseCurrencyId === sourceCurrency && p.quoteCurrencyId === currency
        : p.quoteCurrencyId === sourceCurrency && p.baseCurrencyId === currency)!;
      expect(pool).toBeDefined();
      const spot = sourceIsBase ? 1.25 / (1 + pool.transactionSpread)
        : 1 / (1.25 * (1 - pool.transactionSpread));
      const floor = sourceIsBase ? pool.minOperationalReserveBase : pool.minOperationalReserveQuote;
      return { route, sourceIsBase, pool: { ...pool, spotRateQuotePerBase: spot,
        cash: new Map(pool.cash).set(sourceCurrency, floor + (route.name === "A" ? 0 : 1024)) } };
    });
    const monetaryAuthorities = new Map([...initial.monetaryAuthorities].map(([id, a]) =>
      [id, { ...a, fxPools: new Map([...a.fxPools].flatMap(([key]) => {
        const chosen = pairs.find(p => p.pool.pairId === key);
        return chosen ? [[key, chosen.pool] as const] : [];
      })) }] as const));
    const stock = positiveResidual ? 15 : 10;
    const seller = { ...f.sellerA, inputInventory: new Map([[IRON, stock]]) };
    const templates = [f.buyerA, f.buyerB, f.sellerB];
    const buyers = routes.map(({ region }, i) => ({
      ...f.buyerA, productionUnitId: templates[i]!.productionUnitId,
      seed: { ...f.buyerA.seed, key: templates[i]!.seed.key, regionKey: region.seed.key },
      wallet: new Map([[region.settlementCurrencyId, 1_000_000]]),
    }));
    const prices = new Map([[f.source.seed.key, 1], ...routes.map(
      ({ region, name }) => [region.seed.key, name === "A" ? 90 : name === "B" ? 45 : 30] as const)]);
    const world: WorldState = {
      ...f.world,
      regions: new Map([[f.source.regionId, f.source], ...routes.map(r => [r.region.regionId, r.region] as const)]),
      markets: new Map([...initial.markets].filter(([, m]) => prices.has(m.seed.regionKey))
        .map(([id, m]) => [id, { ...m, priceByGood: new Map(m.priceByGood).set(IRON, prices.get(m.seed.regionKey)!) }] as const)),
      productionUnits: new Map([seller, ...buyers].map(u => [u.productionUnitId, u] as const)),
      transportLinks: new Map(routes.map(r => [r.link.linkId, r.link] as const)),
      monetaryAuthorities,
    };
    const options: M5AutonomousRegionalTradeOptions = {
      ...f.options, settleMainMarketInPhase8: true,
      infrastructureFactors: new Map(routes.map(r => [r.link.linkId, 1])),
      phase1TradeLawProvider: q => {
        const route = routes.find(r => r.link.linkId === q.linkId);
        if (!route || q.goodId !== IRON) return undefined;
        return route.name === "A" ? null : positiveResidual ? (route.name === "B" ? 3 : 4) : 10;
      },
      phase1TariffLawProvider: () => 0,
      scorePolicy: { ...f.options.scorePolicy, tradeProfitWeight: 1, shortageWeight: 0 },
    };
    const snapshot = () => structuredClone({
      units: world.productionUnits, pools: world.monetaryAuthorities,
      states: world.states, shipments: world.shipments,
    });
    const opening = snapshot();
    const observe = (w: WorldState, o: M5AutonomousRegionalTradeOptions, expectedRoutes: number) => {
      const spy = vi.spyOn(livePlan, "buildPhase7LiveWorldPlanInput");
      try {
        const result = executeM5AutonomousRegionalTradeTick(w, 7, households, (_p, current) => current, o);
        expect(result.phaseBoundaryError).toBeUndefined();
        expect(result.reconciliationErrors).toBeNull();
        expect(result.phaseTrace).toEqual([...Array(16).keys()]);
        const observed = spy.mock.results.find(r => r.type === "return" &&
          r.value.opportunities.length === expectedRoutes);
        if (!observed || observed.type !== "return") throw new Error("Missing live Phase-7 route evidence");
        const built = observed.value as ReturnType<typeof livePlan.buildPhase7LiveWorldPlanInput>;
        const args = [w, w.simulationConfig, built.opportunities, built.infrastructureFactors,
          built.eligibleDirectedLinkIdsAtPhase1, built.scorePolicy] as const;
        return { result, built, full: previewPhase7RankedCandidatesBeforeFx(...args),
          finite: selectPhase7TradeCandidates(...args) };
      } finally {
        spy.mockRestore();
      }
    };
    const nameOf = (candidate: { linkId: typeof f.link.linkId }) =>
      routes.find(r => r.link.linkId === candidate.linkId)!.name;
    // Calibrate the test-only scoring weight using real frozen quotes, rather
    // than hand-constructing candidates or assuming Phase-6 left prices intact.
    // The following tick executions must independently exhibit the inversion.
    const calibration = observe(world, options, 3);
    const scores = new Map(calibration.full.map(q => [nameOf(q), q.score]));
    const ab = scores.get("A")! - scores.get("B")!;
    const bc = scores.get("B")! - scores.get("C")!;
    expect(ab).toBeGreaterThan(0);
    expect(bc).toBeGreaterThan(0);
    const epsilon = world.simulationConfig.numeric.rateEpsilon!;
    const weight = 0.75 * epsilon / Math.max(ab, bc);
    expect((ab + bc) * weight).toBeGreaterThan(epsilon);
    const rankedOptions = { ...options, scorePolicy: { ...options.scorePolicy, tradeProfitWeight: weight } };
    const policy = { flowPressureAlpha: 0.25, flowCoefficient: 0.08,
      reserveCoefficient: 0.02, maxAbsoluteLogMovePerTick: 0.03 };
    const closeOptions = { ...rankedOptions, closeFxAtPhase11: policy };
    const baseline = observe(world, rankedOptions, 3);
    const closed = observe(world, closeOptions, 3);
    for (const run of [baseline, closed]) {
      expect(run.full.map(nameOf)).toEqual(["B", "A", "C"]);
      expect(run.finite.map(nameOf)).toEqual(["C", "B"]);
      expect(run.full.find(q => nameOf(q) === "A")!.desiredOwnQuantity).toBeGreaterThanOrEqual(8);
    }
    const poolCash = (w: WorldState) => new Map([...w.monetaryAuthorities.values()].flatMap(
      a => [...a.fxPools].map(([id, pool]) => [id, pool.cash] as const)));
    const sameSettlement = (actual: typeof closed.result, control: typeof baseline.result) => {
      expect(actual.context.transactions).toEqual(control.context.transactions);
      expect(actual.context.phase7CommittedLots).toEqual(control.context.phase7CommittedLots);
      expect(actual.context.phase7FxReservations).toEqual(control.context.phase7FxReservations);
      expect(actual.world.shipments).toEqual(control.world.shipments);
      expect(actual.world.productionUnits).toEqual(control.world.productionUnits);
      expect(actual.world.states).toEqual(control.world.states);
      expect(poolCash(actual.world)).toEqual(poolCash(control.world));
    };
    sameSettlement(closed.result, baseline.result);
    const expected = { A: [positiveResidual ? 8 : 0, 0],
      B: [positiveResidual ? 3 : 0, positiveResidual ? 3 : 0],
      C: [positiveResidual ? 4 : 10, positiveResidual ? 4 : 10] };
    const checkValues = (run: typeof closed, legalA: boolean) => {
      const desired = [...run.result.context.phase7DesiredFxFlowByLotOrdinal!.values()];
      expect(run.result.context.fxMonetaryClose?.activateTick).toBe(8);
      expect(run.result.context.fxMonetaryClose?.pools).toHaveLength(3);
      for (const { route, pool, sourceIsBase } of pairs) {
        const [requested, filled] = route.name === "A" && !legalA ? [0, 0] : expected[route.name];
        const quantity = [...(run.result.world.shipments?.values() ?? [])]
          .filter(c => c.transportLinkId === route.link.linkId).reduce((sum, c) => sum + c.quantity, 0);
        expect(quantity).toBe(filled);
        const sourceNet = run.built.opportunities.find(q => q.linkId === route.link.linkId)
          ?.sourceSellerNetUnitPrice ?? run.built.opportunities[0]!.sourceSellerNetUnitPrice;
        expect(sourceNet).toBeGreaterThan(0);
        const factor = sourceIsBase ? pool.spotRateQuotePerBase * (1 + pool.transactionSpread)
          : 1 / (pool.spotRateQuotePerBase * (1 - pool.transactionSpread));
        const entries = desired.filter(q => q.pairId === pool.pairId);
        expect(entries.every(q => q.tick === 7 &&
          q.direction === (sourceIsBase ? "QUOTE_TO_BASE" : "BASE_TO_QUOTE"))).toBe(true);
        if (requested === 0) expect(entries).toHaveLength(0);
        else expect(entries.length).toBeGreaterThan(0);
        expect(entries.reduce((sum, q) => sum + q.desiredOutputAmount, 0)).toBeCloseTo(requested! * sourceNet, 7);
        expect(entries.reduce((sum, q) => sum + q.requiredInputAmountAtDesiredOutput, 0))
          .toBeCloseTo(requested! * sourceNet * factor, 7);
        const close = run.result.context.fxMonetaryClose!.pools.find(p => p.pairId === pool.pairId)!;
        expect(close.desiredDemandForBase).toBeCloseTo(sourceIsBase ? requested! * sourceNet : 0, 7);
        expect(close.desiredSupplyOfBase).toBeCloseTo(sourceIsBase ? 0 : requested! * sourceNet * factor, 7);
        expect(close.filledDemandForBase).toBeCloseTo(sourceIsBase ? filled! * sourceNet : 0, 7);
        expect(close.filledSupplyOfBase).toBeCloseTo(sourceIsBase ? 0 : filled! * sourceNet * factor, 7);
        if (route.name === "A") expect(poolCash(run.result.world).get(pool.pairId)).toEqual(pool.cash);
      }
    };
    checkValues(closed, true);
    const reverse = <K, V>(m: ReadonlyMap<K, V>) => new Map([...m].reverse());
    const reordered = observe({ ...world, regions: reverse(world.regions), markets: reverse(world.markets),
      productionUnits: reverse(world.productionUnits), transportLinks: reverse(world.transportLinks),
      monetaryAuthorities: reverse(world.monetaryAuthorities) }, closeOptions, 3);
    expect(reordered.full.map(nameOf)).toEqual(["B", "A", "C"]);
    expect(reordered.finite.map(nameOf)).toEqual(["C", "B"]);
    sameSettlement(reordered.result, closed.result);
    expect(reordered.result.context.phase7DesiredFxFlowByLotOrdinal)
      .toEqual(closed.result.context.phase7DesiredFxFlowByLotOrdinal);
    checkValues(reordered, true);
    const denied = observe(world, { ...closeOptions, phase1TradeLawProvider: q =>
      routes.find(r => r.link.linkId === q.linkId)?.name === "A" ? undefined : options.phase1TradeLawProvider(q) }, 2);
    expect(denied.full.map(nameOf)).toEqual(["C", "B"]);
    expect(denied.finite.map(nameOf)).toEqual(["C", "B"]);
    sameSettlement(denied.result, closed.result);
    checkValues(denied, false);
    expect(snapshot()).toEqual(opening);
  });

  // SLP-1221-01: two independently funded destinations compete for one
  // seller's residual physical stock. The control without monetary close
  // proves the production replay can reroute stock when A's pool is rationed.
  it.each([
    { headroom: 0, spot: 1, firstLegal: true }, { headroom: 2, spot: 1, firstLegal: true },
    { headroom: 1024, spot: 1, firstLegal: true },
    { headroom: 0, spot: 1.25, firstLegal: true }, { headroom: 2, spot: 1.25, firstLegal: true },
    { headroom: 1024, spot: 1.25, firstLegal: true },
    { headroom: 0, spot: 1.25, firstLegal: false },
    { headroom: 1024, spot: 1.25, firstLegal: false },
  ])("preserves redirected trade at source reserve headroom $headroom, spot $spot, first route legal $firstLegal", ({ headroom, spot, firstLegal }) => {
    const f = fixture();
    const initial = buildInitialWorld(
      baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 42,
    );
    const secondDestination = [...initial.regions.values()].find(
      region => region.seed.key === "region:d6-plains",
    )!;
    const secondLink = [...initial.transportLinks.values()].find(link =>
      link.fromRegionId === f.source.regionId &&
      link.toRegionId === secondDestination.regionId,
    )!;
    expect(secondLink).toBeDefined();
    const sourceCurrency = f.source.settlementCurrencyId;
    const destinationCurrencies = [
      f.destination.settlementCurrencyId, secondDestination.settlementCurrencyId,
    ];
    expect(new Set([sourceCurrency, ...destinationCurrencies]).size).toBe(3);
    const selectPair = (currency: typeof sourceCurrency) =>
      [...initial.monetaryAuthorities.values()].flatMap(a => [...a.fxPools.values()])
        .find(p =>
          (p.baseCurrencyId === sourceCurrency && p.quoteCurrencyId === currency) ||
          (p.quoteCurrencyId === sourceCurrency && p.baseCurrencyId === currency),
        )!;
    const firstPair = selectPair(destinationCurrencies[0]!);
    const secondPair = selectPair(destinationCurrencies[1]!);
    expect(firstPair).toBeDefined();
    expect(secondPair).toBeDefined();
    const authorities = new Map([...initial.monetaryAuthorities].map(([id, authority]) => [
      id, { ...authority, fxPools: new Map([...authority.fxPools]
        .filter(([key]) => key === firstPair.pairId || key === secondPair.pairId)
        .map(([key, pool]) => {
          const floor = sourceCurrency === pool.baseCurrencyId
            ? pool.minOperationalReserveBase : pool.minOperationalReserveQuote;
          return [key, { ...pool, spotRateQuotePerBase: spot,
            cash: new Map(pool.cash).set(sourceCurrency,
              floor + (key === firstPair.pairId ? headroom : 1024)),
          }] as const;
        })) },
    ] as const));
    const seller = { ...f.sellerA, inputInventory: new Map([[IRON, 10]]) };
    const buyerB = {
      ...f.buyerA,
      seed: { ...f.buyerA.seed, regionKey: secondDestination.seed.key },
      wallet: new Map([[secondDestination.settlementCurrencyId, 1_000_000]]),
    };
    const markets = new Map([...initial.markets].filter(([, m]) =>
      [f.source.seed.key, f.destination.seed.key, secondDestination.seed.key]
        .includes(m.seed.regionKey),
    ).map(([id, m]) => [id, { ...m,
      priceByGood: new Map(m.priceByGood).set(IRON,
        m.seed.regionKey === f.source.seed.key ? 1
          : m.seed.regionKey === f.destination.seed.key ? 100 : 20),
    }] as const));
    const world: WorldState = {
      ...f.world, markets,
      regions: new Map([...f.world.regions, [secondDestination.regionId, secondDestination]]),
      productionUnits: new Map([
        [seller.productionUnitId, seller],
        [f.buyerB.productionUnitId, f.buyerB],
        [buyerB.productionUnitId, buyerB],
      ]),
      transportLinks: new Map([
        [f.link.linkId, { ...f.link, travelTicks: 2 }],
        [secondLink.linkId, { ...secondLink, travelTicks: 2 }],
      ]),
      monetaryAuthorities: authorities,
    };
    const options: M5AutonomousRegionalTradeOptions = {
      ...f.options, settleMainMarketInPhase8: true,
      infrastructureFactors: new Map([[f.link.linkId, 1], [secondLink.linkId, 1]]),
      phase1TradeLawProvider: q => q.goodId === IRON &&
        ((firstLegal && q.linkId === f.link.linkId) || q.linkId === secondLink.linkId) ? null : undefined,
    };
    // Observe the canonical pre-dispatch NET price independently of desired-FX evidence.
    let sourceNet: number | undefined;
    const sourceMarket = [...world.markets.values()].find(m =>
      m.seed.regionKey === f.source.seed.key)!;
    const baseline = executeM5AutonomousRegionalTradeTick(
      world, 7, households, (_phase, w) => w, options,
      (phase, before, _after, ctx) => {
        if (phase === 7) {
          sourceNet = ctx.marketPrices.get(marketPriceKey(sourceMarket.marketId, IRON)) ??
            before.markets.get(sourceMarket.marketId)?.priceByGood.get(IRON);
        }
      },
    );
    expect(sourceNet).toBeGreaterThan(0);
    expect(baseline.phaseBoundaryError).toBeUndefined();
    expect(baseline.reconciliationErrors).toBeNull();
    const cargos = [...(baseline.world.shipments?.values() ?? [])];
    const quantity = (linkId: typeof f.link.linkId) => cargos
      .filter(c => c.transportLinkId === linkId).reduce((n, c) => n + c.quantity, 0);
    // Explicit non-vacuous ranking and redirection controls.
    if (!firstLegal || headroom === 0) expect(quantity(f.link.linkId)).toBe(0);
    else expect(quantity(f.link.linkId)).toBeGreaterThan(0);
    if (!firstLegal || headroom < 1024) expect(quantity(secondLink.linkId)).toBeGreaterThan(0);
    else expect(quantity(secondLink.linkId)).toBe(0);
    expect(quantity(f.link.linkId) + quantity(secondLink.linkId)).toBeCloseTo(10, 7);
    const policy = { flowPressureAlpha: 0.25, flowCoefficient: 0.08,
      reserveCoefficient: 0.02, maxAbsoluteLogMovePerTick: 0.03 };
    const closed = executeM5AutonomousRegionalTradeTick(
      world, 7, households, (_phase, w) => w,
      { ...options, closeFxAtPhase11: policy },
    );
    expect(closed.phaseBoundaryError).toBeUndefined();
    expect(closed.reconciliationErrors).toBeNull();
    expect(closed.phaseTrace).toEqual([...Array(16).keys()]);
    expect(closed.context.transactions).toEqual(baseline.context.transactions);
    expect(closed.context.phase7CommittedLots).toEqual(baseline.context.phase7CommittedLots);
    expect(closed.context.phase7FxReservations).toEqual(baseline.context.phase7FxReservations);
    expect(closed.world.shipments).toEqual(baseline.world.shipments);
    expect(closed.world.productionUnits).toEqual(baseline.world.productionUnits);
    // Monetary close may schedule a new quote, but it must not change actual
    // reserve transfers relative to the ordinary finite settlement path.
    const poolCash = (w: WorldState) => new Map(
      [...w.monetaryAuthorities.values()].flatMap(a =>
        [...a.fxPools].map(([id, pool]) => [id, pool.cash] as const)),
    );
    expect(poolCash(closed.world)).toEqual(poolCash(baseline.world));
    if (!firstLegal) {
      expect(poolCash(closed.world).get(firstPair.pairId))
        .toEqual(poolCash(world).get(firstPair.pairId));
    }
    expect(closed.context.fxMonetaryClose?.activateTick).toBe(8);
    expect(closed.context.fxMonetaryClose?.pools).toHaveLength(2);
    // This fixture has a strictly preferred first route, not an epsilon-rank
    // inversion. Its first request sees all ten units; the second sees only
    // the actual residual. Both buyers have ample cash. Derive expected
    // currency amounts from the frozen source NET and fixture spot, not
    // from the desired map under test. Only realized quantities debit stock.
    const expected = [
      { pair: firstPair, requested: firstLegal ? 10 : 0, filled: quantity(f.link.linkId) },
      { pair: secondPair, requested: 10 - quantity(f.link.linkId),
        filled: quantity(secondLink.linkId) },
    ];
    const desired = [...closed.context.phase7DesiredFxFlowByLotOrdinal!.values()];
    for (const { pair, requested, filled } of expected) {
      const sourceIsBase = pair.baseCurrencyId === sourceCurrency;
      const direction = sourceIsBase ? "QUOTE_TO_BASE" : "BASE_TO_QUOTE";
      const inputPerOutput = sourceIsBase
        ? spot * (1 + pair.transactionSpread) : 1 / (spot * (1 - pair.transactionSpread));
      const output = requested * sourceNet!;
      const entries = desired.filter(q => q.pairId === pair.pairId);
      expect(entries.every(q => q.tick === 7 && q.direction === direction)).toBe(true);
      expect(entries.reduce((sum, q) => sum + q.desiredOutputAmount, 0))
        .toBeCloseTo(output, 7);
      expect(entries.reduce((sum, q) => sum + q.requiredInputAmountAtDesiredOutput, 0))
        .toBeCloseTo(output * inputPerOutput, 7);
      if (requested === 0) expect(entries).toHaveLength(0);
      else expect(entries.length).toBeGreaterThan(0);
      const poolClose = closed.context.fxMonetaryClose!.pools.find(p => p.pairId === pair.pairId)!;
      expect(poolClose.desiredDemandForBase).toBeCloseTo(sourceIsBase ? output : 0, 7);
      expect(poolClose.desiredSupplyOfBase).toBeCloseTo(sourceIsBase ? 0 : output * inputPerOutput, 7);
      expect(poolClose.filledDemandForBase).toBeCloseTo(sourceIsBase ? filled * sourceNet! : 0, 7);
      expect(poolClose.filledSupplyOfBase).toBeCloseTo(sourceIsBase ? 0 : filled * sourceNet! * inputPerOutput, 7);
    }
    expect(new Set(desired.map(q => q.pairId)).size)
      .toBe(!firstLegal || headroom === 1024 ? 1 : 2);
    expect(world.productionUnits.get(seller.productionUnitId)?.inputInventory.get(IRON)).toBe(10);
    expect(world.shipments?.size ?? 0).toBe(0);
  });
  it.each([10, 12, 15, "after-15"] as const)("refuses replacement or mutation of privately owned FX demand in phase %s", (phase) => {
    const f = fixture();
    const pair = [...f.world.monetaryAuthorities.values()].flatMap(a => [...a.fxPools.values()])
      .find(p => (p.baseCurrencyId === f.source.settlementCurrencyId && p.quoteCurrencyId === f.destination.settlementCurrencyId) ||
        (p.quoteCurrencyId === f.source.settlementCurrencyId && p.baseCurrencyId === f.destination.settlementCurrencyId))!;
    const world: WorldState = { ...f.world, monetaryAuthorities: new Map([...f.world.monetaryAuthorities].map(([id, a]) => [id, {
      ...a, fxPools: new Map([...a.fxPools].filter(([key]) => key === pair.pairId)),
    }])) };
    const options: M5AutonomousRegionalTradeOptions = { ...f.options, settleMainMarketInPhase8: true,
      closeFxAtPhase11: { flowPressureAlpha: 0.25, flowCoefficient: 0.08,
        reserveCoefficient: 0.02, maxAbsoluteLogMovePerTick: 0.03 } };
    const control = executeM5AutonomousRegionalTradeTick(world, 7, households, (_phase, w) => w, options);
    expect(control.reconciliationErrors).toBeNull();
    expect(control.context.phase7DesiredFxFlowByLotOrdinal?.size).toBeGreaterThan(0);
    const openingCash = new Map(pair.cash);
    const openingStock = new Map(f.sellerA.inputInventory);
    let attempted = false;
    const inject: PhaseHandler = (w, ctx, pending) => {
      const next = households(w, ctx, pending);
      if (ctx.phase !== phase || phase === 15) return next;
      attempted = true;
      if (phase === 12) expect(next.phase7DesiredFxFlowByLotOrdinal?.size).toBeGreaterThan(0);
      return { ...next, phase7DesiredFxFlowByLotOrdinal: new Map() };
    };
    expect(() => executeM5AutonomousRegionalTradeTick(world, 7, inject, (p, w, ctx) => {
      if (p === 15 && phase === 15) {
        const evidence = ctx.phase7DesiredFxFlowByLotOrdinal;
        expect(evidence).toBeInstanceOf(Map);
        expect(evidence?.size).toBeGreaterThan(0);
        attempted = true;
        if (evidence instanceof Map) evidence.clear();
      }
      return w;
    }, options, (p, _before, _after, ctx) => {
      if (p === 15 && phase === "after-15") {
        expect(ctx.fxMonetaryClose?.activateTick).toBe(8);
        const evidence = ctx.phase7DesiredFxFlowByLotOrdinal;
        expect(evidence).toBeInstanceOf(Map);
        expect(evidence?.size).toBeGreaterThan(0);
        attempted = true;
        if (evidence instanceof Map) evidence.clear();
      }
    })).toThrow(phase === 10
      ? "M5 FX close forbids externally supplied monetary close evidence"
      : "M5 FX close original desired flow evidence changed after Phase 11");
    expect(attempted).toBe(true);
    expect(pair.cash).toEqual(openingCash);
    expect(world.productionUnits.get(f.sellerA.productionUnitId)?.inputInventory).toEqual(openingStock);
    expect(world.shipments?.size ?? 0).toBe(0);
  });
  it("keeps the paid Phase-7 quote through tick N and activates its successor for N+1", () => {
    const f = fixture();
    const pair = [...f.world.monetaryAuthorities.values()].flatMap(a => [...a.fxPools.values()])
      .find(p => (p.baseCurrencyId === f.source.settlementCurrencyId && p.quoteCurrencyId === f.destination.settlementCurrencyId) ||
        (p.quoteCurrencyId === f.source.settlementCurrencyId && p.baseCurrencyId === f.destination.settlementCurrencyId))!;
    const world: WorldState = { ...f.world, monetaryAuthorities: new Map([...f.world.monetaryAuthorities].map(([id, a]) => [id, {
      ...a, fxPools: new Map([...a.fxPools].filter(([key]) => key === pair.pairId)),
    }])) };
    const spot = (w: WorldState) => [...w.monetaryAuthorities.values()].flatMap(a => [...a.fxPools.values()])[0]!.spotRateQuotePerBase;
    const cash = (w: WorldState) => [...w.monetaryAuthorities.values()].flatMap(a => [...a.fxPools.values()])[0]!.cash;
    const options: M5AutonomousRegionalTradeOptions = { ...f.options, settleMainMarketInPhase8: true,
      closeFxAtPhase11: { flowPressureAlpha: 0.25, flowCoefficient: 0.08,
        reserveCoefficient: 0.02, maxAbsoluteLogMovePerTick: 0.03 } };
    const phases: { phase: number; spot: number }[] = [];
    let phase11Cash: ReadonlyMap<unknown, number> | undefined;
    const result = executeM5AutonomousRegionalTradeTick(world, 7, households, (_phase, w) => w,
      options, (phase, _before, after, ctx) => {
        phases.push({ phase, spot: spot(after) });
        if (phase === 11) {
          phase11Cash = cash(after);
          expect(ctx.fxMonetaryClose?.activateTick).toBe(8);
          expect(spot(after)).toBe(pair.spotRateQuotePerBase);
        }
      });
    expect(result.reconciliationErrors).toBeNull();
    expect(result.phaseTrace).toHaveLength(16);
    expect(result.context.transactions.filter(tx => tx.type === "FX_INPUT").length).toBeGreaterThan(0);
    expect(result.context.phase7FxReservations?.length).toBeGreaterThan(0);
    expect(phases.slice(0, 15).every(p => p.spot === pair.spotRateQuotePerBase)).toBe(true);
    const close = result.context.fxMonetaryClose!.pools[0]!;
    expect(result.context.phase7DesiredFxFlowByLotOrdinal?.size).toBeGreaterThan(0);
    expect(close.desiredDemandForBase + close.desiredSupplyOfBase).toBeGreaterThan(0);
    expect(close.nextSpot).not.toBe(close.currentSpot);
    expect(spot(result.world)).toBe(close.nextSpot);
    expect(cash(result.world)).toBe(phase11Cash);
    expect(spot(world)).toBe(pair.spotRateQuotePerBase);
    let nextPhase7Spot = 0;
    executeM5AutonomousRegionalTradeTick(result.world, 8, households, (_phase, w) => w,
      { ...options, phase1TradeLawProvider: () => undefined }, (phase, _before, after) => {
        if (phase === 7) nextPhase7Spot = spot(after);
      });
    expect(nextPhase7Spot).toBe(close.nextSpot);

    // Exhaust the seller-invoice output reserve without changing any route,
    // physical stock, wallet, spread or current spot. Compare to closed law.
    const sourceCurrency = f.source.settlementCurrencyId;
    const floor = sourceCurrency === pair.baseCurrencyId
      ? pair.minOperationalReserveBase : pair.minOperationalReserveQuote;
    const exhaustedWorld: WorldState = { ...world, monetaryAuthorities: new Map(
      [...world.monetaryAuthorities].map(([id, a]) => [id, { ...a,
        fxPools: new Map([...a.fxPools].map(([key, pool]) => [key, { ...pool,
          cash: new Map(pool.cash).set(sourceCurrency, floor),
        }])),
      }]),
    ) };
    const exhausted = executeM5AutonomousRegionalTradeTick(
      exhaustedWorld, 7, households, (_phase, w) => w, options,
    );
    expect(exhausted.phaseBoundaryError).toBeUndefined();
    expect(exhausted.reconciliationErrors).toBeNull();
    expect(exhausted.phaseTrace).toHaveLength(16);
    const exhaustedClose = exhausted.context.fxMonetaryClose!.pools[0]!;
    expect(exhausted.context.phase7FxReservations).toHaveLength(0);
    expect(exhausted.context.transactions.filter(tx => tx.type === "FX_INPUT" ||
      tx.type === "FX_OUTPUT" || tx.type === "SHIPMENT_DISPATCH")).toHaveLength(0);
    expect(exhausted.context.phase7DesiredFxFlowByLotOrdinal)
      .toEqual(result.context.phase7DesiredFxFlowByLotOrdinal);
    expect(exhaustedClose.desiredDemandForBase).toBe(close.desiredDemandForBase);
    expect(exhaustedClose.desiredSupplyOfBase).toBe(close.desiredSupplyOfBase);
    expect(exhaustedClose.filledDemandForBase).toBe(0);
    expect(exhaustedClose.filledSupplyOfBase).toBe(0);
    expect(exhaustedClose.nextSpot).toBe(pair.spotRateQuotePerBase);
    expect(cash(exhausted.world)).toEqual(cash(exhaustedWorld));
    const closed = executeM5AutonomousRegionalTradeTick(
      exhaustedWorld, 7, households, (_phase, w) => w,
      { ...options, phase1TradeLawProvider: () => undefined },
    );
    expect(closed.phaseBoundaryError).toBeUndefined();
    expect(closed.reconciliationErrors).toBeNull();
    expect(closed.context.phase7DesiredFxFlowByLotOrdinal?.size).toBe(0);
    expect(closed.context.fxMonetaryClose!.pools[0]!.desiredDemandForBase).toBe(0);
    expect(closed.context.fxMonetaryClose!.pools[0]!.desiredSupplyOfBase).toBe(0);
  });
});

function totalIron(world: WorldState): number {
  return [...world.productionUnits.values()].reduce(
    (total, unit) => total +
      (unit.inputInventory.get(IRON) ?? 0) +
      (unit.outputInventory.get(IRON) ?? 0) +
      (unit.investmentInventory.get(IRON) ?? 0),
    0,
  ) + [...(world.shipments?.values() ?? [])].reduce(
    (total, shipment) => total + (shipment.goodId === IRON ? shipment.quantity : 0), 0,
  );
}

describe("M5/#673 autonomous regional Phase-2/4/6 -> Phase-7 FX dispatch", () => {
  it("executes paid local procurement and a real tariff/tax/FX shipment from the same tick", () => {
    const f = fixture();
    const result = run(f);
    expect(result.phaseBoundaryError).toBeUndefined();
    expect(result.reconciliationErrors).toBeNull();
    expect(result.phaseTrace).toEqual([...Array(16).keys()]);
    expect(result.context.phase4MarketAllocations?.length).toBe(2);
    expect(result.context.transactions.filter(tx => tx.phase === 4 && tx.type === "MARKET_SALE"))
      .toHaveLength(2);
    expect(result.context.productionMarketIntents?.length).toBeGreaterThan(0);

    const dispatched = result.context.transactions.filter(tx =>
      tx.phase === 7 && tx.type === "SHIPMENT_DISPATCH");
    expect(dispatched).toHaveLength(1);
    expect(result.context.transactions.filter(tx => tx.type === "FX_INPUT")).toHaveLength(1);
    expect(result.context.transactions.filter(tx => tx.type === "FX_OUTPUT")).toHaveLength(1);
    const tariffs = result.context.transactions.filter(tx => tx.type === "IMPORT_TARIFF");
    const taxes = result.context.transactions.filter(tx =>
      tx.phase === 7 && tx.type === "CONSUMPTION_TAX");
    expect(tariffs).toHaveLength(1);
    expect(taxes).toHaveLength(1);
    expect(tariffs[0]!.currencyId).toBe(f.destination.settlementCurrencyId);
    expect(taxes[0]!.currencyId).toBe(f.destination.settlementCurrencyId);
    expect(tariffs[0]!.moneyAmount).toBeGreaterThan(0);
    expect(taxes[0]!.moneyAmount).toBeGreaterThan(0);

    const shipments = [...(result.world.shipments?.values() ?? [])];
    expect(shipments).toHaveLength(1);
    expect(shipments[0]!.quantity).toBeGreaterThan(0);
    expect(result.world.productionUnits.get(f.sellerA.productionUnitId)!.inputInventory.get(IRON))
      .toBeLessThan(500);
    expect(result.world.productionUnits.get(f.buyerB.productionUnitId)!.wallet
      .get(f.destination.settlementCurrencyId)).toBeLessThan(1_000_000);
    expect(totalIron(result.world)).toBeCloseTo(totalIron(f.world), 8);
    expect(f.world.shipments?.size ?? 0).toBe(0);
    expect(f.world.productionUnits.get(f.sellerA.productionUnitId)!.inputInventory.get(IRON))
      .toBe(500);
    expect(run(f).context.transactions).toEqual(result.context.transactions);
    expect(run(f).world.shipments).toEqual(result.world.shipments);
  });

  it("prohibits the route without Phase-1 authorization but retains real local procurement", () => {
    const f = fixture();
    const noRoute = { ...f, options: {
      ...f.options, phase1TradeLawProvider: () => undefined,
    } };
    const result = run(noRoute);
    expect(result.reconciliationErrors).toBeNull();
    expect(result.context.phase4MarketAllocations).toHaveLength(2);
    expect(result.context.transactions.filter(tx => tx.type === "SHIPMENT_DISPATCH"))
      .toHaveLength(0);
    expect(result.world.shipments?.size ?? 0).toBe(0);
    expect(result.context.phase7MainIntents).toBeDefined();
    expect(f.world.productionUnits.get(f.sellerA.productionUnitId)!.inputInventory.get(IRON))
      .toBe(500);
  });

  it("blocks a physically zero-capacity route without interrupting paid local Phase-4 trade", () => {
    const f = fixture();
    // Positive control: the *same* route really carries a paid FX shipment
    // when its physical capacity is available. A fixture with no possible
    // export must not make the zero-capacity assertion pass vacuously.
    const open = run(f);
    expect(open.reconciliationErrors).toBeNull();
    expect(open.context.transactions.filter(tx =>
      tx.phase === 7 && tx.type === "SHIPMENT_DISPATCH")).toHaveLength(1);
    expect(open.world.shipments?.size).toBe(1);

    // This is a physical (not legal or monetary) closure: Phase-1 permission,
    // the seller's stock, buyer's cash and FX pool reserves are unchanged.
    const blockedFactors = new Map([[f.link.linkId, 0]]);
    const noCapacity = run({
      ...f,
      options: { ...f.options, infrastructureFactors: blockedFactors },
    });
    const noPermission = run({
      ...f,
      options: { ...f.options, phase1TradeLawProvider: () => undefined },
    });
    expect(noCapacity.phaseBoundaryError).toBeUndefined();
    expect(noCapacity.reconciliationErrors).toBeNull();
    expect(noCapacity.phaseTrace).toEqual([...Array(16).keys()]);
    expect(blockedFactors.get(f.link.linkId)).toBe(0);

    // Local Phase-4 still performs physical, paid procurement: an unchanged
    // allocation list alone is not evidence of a real settlement.
    const localSales = noCapacity.context.transactions.filter(tx =>
      tx.phase === 4 && tx.type === "MARKET_SALE");
    expect(localSales).toHaveLength(2);
    for (const sale of localSales) {
      expect(sale.quantity).toBeGreaterThan(0);
      expect(sale.moneyAmount).toBeGreaterThan(0);
    }
    expect(localSales).toEqual(noPermission.context.transactions.filter(tx =>
      tx.phase === 4 && tx.type === "MARKET_SALE"));

    // A capacity-blocked route must leave NO paid cross-border legs, including
    // FX, tariff, fees and tax, rather than merely suppressing shipment output.
    const tradeTypes = new Set([
      "SHIPMENT_DISPATCH", "TRADE_GOODS_SALE", "TRANSPORT_FEE",
      "FX_INPUT", "FX_OUTPUT", "IMPORT_TARIFF", "CONSUMPTION_TAX",
    ]);
    expect(noCapacity.context.transactions.filter(tx =>
      tx.phase === 7 && tradeTypes.has(tx.type))).toHaveLength(0);
    expect(noCapacity.world.shipments?.size ?? 0).toBe(0);
    expect(noCapacity.world.productionUnits).toEqual(noPermission.world.productionUnits);
    expect(noCapacity.world.states).toEqual(noPermission.world.states);
    expect(noCapacity.world.monetaryAuthorities).toEqual(noPermission.world.monetaryAuthorities);
    expect(totalIron(noCapacity.world)).toBeCloseTo(totalIron(f.world), 8);
    // Both routes through this test must leave the shared opening stock intact.
    expect(f.world.shipments?.size ?? 0).toBe(0);
    expect(f.world.productionUnits.get(f.sellerA.productionUnitId)!
      .inputInventory.get(IRON)).toBe(500);
    expect(run({
      ...f, options: { ...f.options, infrastructureFactors: new Map([[f.link.linkId, 0]]) },
    }).context.transactions).toEqual(noCapacity.context.transactions);
  });

  it("shrinks a paid FX shipment to a positive physical link budget without altering local settlement", () => {
    const f = fixture();
    const unrestricted = run(f);
    expect(unrestricted.phaseBoundaryError).toBeUndefined();
    expect(unrestricted.reconciliationErrors).toBeNull();
    const fullShipments = [...(unrestricted.world.shipments?.values() ?? [])];
    expect(fullShipments).toHaveLength(1);
    const full = fullShipments[0]!;
    expect(full.quantity).toBeGreaterThan(0);

    // Derive a strictly binding cargo-WEIGHT ceiling from an actually paid
    // route, rather than guessing a baseline link capacity or item mass.
    const weight = f.world.definitionRegistry.goods[IRON]!.cargoWeightPerUnit;
    const unrestrictedCapacity = effectiveTransportLinkCapacity(f.link, 1);
    const reducedBudget = cargoCapacityUse(full.quantity, weight) / 2;
    const factor = reducedBudget / unrestrictedCapacity;
    expect(unrestrictedCapacity).toBeGreaterThan(0);
    expect(factor).toBeGreaterThan(0);
    expect(factor).toBeLessThan(1);
    const reducedOptions = {
      ...f.options, infrastructureFactors: new Map([[f.link.linkId, factor]]),
    };
    let phase7: { before: WorldState; after: WorldState } | undefined;
    const reduced = run({ ...f, options: reducedOptions }, (phase, before, after) => {
      if (phase === 7) phase7 = { before, after };
    });
    expect(reduced.phaseBoundaryError).toBeUndefined();
    expect(reduced.reconciliationErrors).toBeNull();
    expect(reduced.phaseTrace).toEqual([...Array(16).keys()]);
    const cargos = [...(reduced.world.shipments?.values() ?? [])];
    expect(cargos).toHaveLength(1);
    const cargo = cargos[0]!;
    expect(cargo.transportLinkId).toBe(f.link.linkId);
    expect(cargo.goodId).toBe(IRON);
    expect(cargo.quantity).toBeGreaterThan(0);
    expect(cargo.quantity).toBeLessThan(full.quantity);

    // A paid cargo must fit the shared directed-link budget in physical
    // cargo units. A forged full-size cargo keeps aggregate stocks intact,
    // but must fail this independent capacity witness.
    const capacity = effectiveTransportLinkCapacity(f.link, factor);
    const assertFits = (quantity: number) =>
      expect(cargoCapacityUse(quantity, weight)).toBeLessThanOrEqual(
        capacity + f.world.simulationConfig.numeric.quantityEpsilon!,
      );
    assertFits(cargo.quantity);
    expect(() => assertFits(full.quantity)).toThrow();

    // Capacity shrinkage happens BEFORE seller inventory and buyer cash
    // mutation; no full-size invoice or other owner's inventory may be used.
    expect(phase7).toBeDefined();
    const sellerBefore = phase7!.before.productionUnits.get(f.sellerA.productionUnitId)!;
    const sellerAfter = phase7!.after.productionUnits.get(f.sellerA.productionUnitId)!;
    const buyerBefore = phase7!.before.productionUnits.get(f.buyerB.productionUnitId)!;
    const buyerAfter = phase7!.after.productionUnits.get(f.buyerB.productionUnitId)!;
    expect(cargo.seller).toEqual({
      type: "PRODUCTION_UNIT", productionUnitId: f.sellerA.productionUnitId,
    });
    expect(cargo.beneficialOwner).toEqual({
      type: "PRODUCTION_UNIT", productionUnitId: f.buyerB.productionUnitId,
    });
    expect((sellerBefore.inputInventory.get(IRON) ?? 0) -
      (sellerAfter.inputInventory.get(IRON) ?? 0)).toBeCloseTo(cargo.quantity, 7);
    expect((sellerAfter.wallet.get(f.source.settlementCurrencyId) ?? 0) -
      (sellerBefore.wallet.get(f.source.settlementCurrencyId) ?? 0))
      .toBeCloseTo(cargo.quantity * cargo.sellerNetUnitPrice, 6);
    const gross = cargo.buyerGoodsPaymentAmount + cargo.transportFeeAmount +
      cargo.tariffAmount + cargo.consumptionTaxAmount;
    expect((buyerBefore.wallet.get(f.destination.settlementCurrencyId) ?? 0) -
      (buyerAfter.wallet.get(f.destination.settlementCurrencyId) ?? 0))
      .toBeCloseTo(gross, 6);
    for (const type of [
      "SHIPMENT_DISPATCH", "FX_INPUT", "FX_OUTPUT",
      "IMPORT_TARIFF", "TRANSPORT_FEE",
    ]) {
      expect(reduced.context.transactions.filter(tx => tx.phase === 7 && tx.type === type))
        .toHaveLength(1);
    }

    // The bottleneck must not reduce already-paid LOCAL Phase-4 procurement.
    const local = (result: typeof reduced) => result.context.transactions.filter(
      tx => tx.phase === 4 && tx.type === "MARKET_SALE",
    );
    expect(local(reduced)).toHaveLength(2);
    expect(local(reduced)).toEqual(local(unrestricted));
    expect(totalIron(reduced.world)).toBeCloseTo(totalIron(f.world), 8);
    expect(run({ ...f, options: reducedOptions }).context.transactions)
      .toEqual(reduced.context.transactions);
    expect(f.world.shipments?.size ?? 0).toBe(0);
  });

  it("refuses ambiguous issuer-owned FX pools before moving cross-border cargo", () => {
    const f = fixture(true);
    expect(() => run(f)).toThrow(/exactly one live pool/);
    expect(f.world.shipments?.size ?? 0).toBe(0);
    expect(f.world.productionUnits.get(f.sellerA.productionUnitId)!.inputInventory.get(IRON))
      .toBe(500);
  });

  it("delivers a real autonomous FX shipment on its future Phase-1 tick, only once", () => {
    const f = fixture();
    // Force a two-tick physical route: this is the same link used by the
    // actual Phase-7 candidate, tariff, FX and paid dispatch authorities.
    const opening: WorldState = {
      ...f.world,
      transportLinks: new Map([[f.link.linkId, { ...f.link, travelTicks: 2 }]]),
    };
    const noTransition = (_phase: number, world: WorldState) => world;
    const departed = executeM5AutonomousRegionalTradeTick(
      opening, 7, households, noTransition, f.options,
    );
    expect(departed.reconciliationErrors).toBeNull();
    const cargo = [...(departed.world.shipments?.values() ?? [])];
    expect(cargo).toHaveLength(1);
    const shipment = cargo[0]!;
    expect(shipment.departureTick).toBe(7);
    expect(shipment.arrivalTick).toBe(9);
    expect(shipment.status).toBe("IN_TRANSIT");
    expect(shipment.beneficialOwner).toEqual({
      type: "PRODUCTION_UNIT", productionUnitId: f.buyerB.productionUnitId,
    });
    expect(shipment.destinationInventoryBucket).toBe("INPUT");

    const destinationStock = (world: WorldState) =>
      world.productionUnits.get(f.buyerB.productionUnitId)!.inputInventory.get(IRON) ?? 0;
    const originalGoods = totalIron(opening);
    const stockAtDispatch = destinationStock(departed.world);
    // FX reserves are separately owned money stocks. The two Phase-7 legs
    // must fund their exact reserve deltas; arrival never settles FX again.
    const fxPoolCash = (world: WorldState, currencyId: string) =>
      [...world.monetaryAuthorities.values()].reduce(
        (total, authority) => total + [...authority.fxPools.values()].reduce(
          (sum, pool) => sum + [...pool.cash].reduce(
            (cash, [currency, amount]) => cash + (currency === currencyId ? amount : 0), 0,
          ), 0,
        ), 0,
      );
    const fxInputs = departed.context.transactions.filter(tx =>
      tx.phase === 7 && tx.type === "FX_INPUT");
    const fxOutputs = departed.context.transactions.filter(tx =>
      tx.phase === 7 && tx.type === "FX_OUTPUT");
    expect(fxInputs).toHaveLength(1);
    expect(fxOutputs).toHaveLength(1);
    const fxInput = fxInputs[0]!;
    const fxOutput = fxOutputs[0]!;
    expect(Number.isFinite(fxInput.moneyAmount)).toBe(true);
    expect(Number.isFinite(fxOutput.moneyAmount)).toBe(true);
    expect(fxInput.moneyAmount).toBeGreaterThan(0);
    expect(fxOutput.moneyAmount).toBeGreaterThan(0);
    expect(fxInput.currencyId).not.toBe(fxOutput.currencyId);
    expect(fxPoolCash(departed.world, fxInput.currencyId!) -
      fxPoolCash(opening, fxInput.currencyId!)).toBeCloseTo(fxInput.moneyAmount!, 8);
    expect(fxPoolCash(departed.world, fxOutput.currencyId!) -
      fxPoolCash(opening, fxOutput.currencyId!)).toBeCloseTo(-fxOutput.moneyAmount!, 8);
    const paidInputReserve = fxPoolCash(departed.world, fxInput.currencyId!);
    const paidOutputReserve = fxPoolCash(departed.world, fxOutput.currencyId!);
    expect(totalIron(departed.world)).toBeCloseTo(originalGoods, 8);

    // New trade can be prohibited by a later Phase-1 law change. That does
    // not cancel beneficial ownership or re-charge the already-paid cargo.
    const noNewCrossBorder = {
      ...f.options, phase1TradeLawProvider: () => undefined,
    };
    const observedPhase2: { tick: number; stock: number }[] = [];
    const observeArrival: PhaseHandler = (world, context, pending) => {
      if (context.phase === 2) {
        observedPhase2.push({ tick: context.tick, stock: destinationStock(world) });
      }
      return households(world, context, pending);
    };
    const enRoute = executeM5AutonomousRegionalTradeTick(
      departed.world, 8, observeArrival, noTransition, noNewCrossBorder,
    );
    expect(enRoute.reconciliationErrors).toBeNull();
    expect(enRoute.world.shipments?.has(shipment.id)).toBe(true);
    expect(enRoute.context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY"))
      .toHaveLength(0);
    // Transit may not re-dispatch cargo, settle FX or collect the tariff again.
    expect(enRoute.context.transactions.filter(tx =>
      tx.type === "FX_INPUT" || tx.type === "FX_OUTPUT" ||
      tx.type === "IMPORT_TARIFF" || tx.type === "SHIPMENT_DISPATCH",
    )).toHaveLength(0);
    expect(observedPhase2).toContainEqual({ tick: 8, stock: stockAtDispatch });
    expect(totalIron(enRoute.world)).toBeCloseTo(originalGoods, 8);
    expect(fxPoolCash(enRoute.world, fxInput.currencyId!)).toBeCloseTo(paidInputReserve, 8);
    expect(fxPoolCash(enRoute.world, fxOutput.currencyId!)).toBeCloseTo(paidOutputReserve, 8);

    const stockBeforeArrival = destinationStock(enRoute.world);
    const arrived = executeM5AutonomousRegionalTradeTick(
      enRoute.world, 9, observeArrival, noTransition, noNewCrossBorder,
    );
    expect(arrived.phaseTrace).toEqual([...Array(16).keys()]);
    expect(arrived.phaseBoundaryError).toBeUndefined();
    expect(arrived.reconciliationErrors).toBeNull();
    expect(arrived.world.shipments?.has(shipment.id)).toBe(false);
    expect(arrived.context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY"))
      .toMatchObject([{
        tick: 9, phase: 1, goodId: IRON, quantity: shipment.quantity,
      }]);
    expect(observedPhase2).toContainEqual({
      tick: 9, stock: stockBeforeArrival + shipment.quantity,
    });
    expect(totalIron(arrived.world)).toBeCloseTo(originalGoods, 8);
    expect(fxPoolCash(arrived.world, fxInput.currencyId!)).toBeCloseTo(paidInputReserve, 8);
    expect(fxPoolCash(arrived.world, fxOutput.currencyId!)).toBeCloseTo(paidOutputReserve, 8);
    expect(arrived.context.transactions.filter(tx =>
      tx.type === "FX_INPUT" || tx.type === "FX_OUTPUT" ||
      tx.type === "IMPORT_TARIFF" || tx.type === "SHIPMENT_DISPATCH",
    )).toHaveLength(0);
    expect(arrived.context.transactions.find(tx => tx.type === "SHIPMENT_DELIVERY")
      ?.moneyAmount).toBeUndefined();
    expect(departed.world.shipments?.has(shipment.id)).toBe(true);
    expect(enRoute.world.shipments?.has(shipment.id)).toBe(true);

    // A further complete tick must not resurrect or re-deliver the cargo,
    // collect the import tariff a second time, or rebalance the FX pool.
    const afterArrival = executeM5AutonomousRegionalTradeTick(
      arrived.world, 10, observeArrival, noTransition, noNewCrossBorder,
    );
    expect(afterArrival.phaseBoundaryError).toBeUndefined();
    expect(afterArrival.reconciliationErrors).toBeNull();
    expect(afterArrival.world.shipments?.has(shipment.id)).toBe(false);
    expect(afterArrival.context.transactions.filter(tx =>
      tx.type === "SHIPMENT_DELIVERY" || tx.type === "FX_INPUT" ||
      tx.type === "FX_OUTPUT" || tx.type === "IMPORT_TARIFF" ||
      tx.type === "SHIPMENT_DISPATCH",
    )).toHaveLength(0);
    expect(observedPhase2).toContainEqual({
      tick: 10, stock: destinationStock(arrived.world),
    });
    expect(totalIron(afterArrival.world)).toBeCloseTo(originalGoods, 8);
    expect(fxPoolCash(afterArrival.world, fxInput.currencyId!))
      .toBeCloseTo(paidInputReserve, 8);
    expect(fxPoolCash(afterArrival.world, fxOutput.currencyId!))
      .toBeCloseTo(paidOutputReserve, 8);
  });

  it("optionally clears real Phase-7 MAIN residuals in Phase 8 exactly once", () => {
    const f = fixture();
    const sourceCohort = [...f.world.cohorts.values()].find(
      cohort => cohort.seed.regionKey === f.source.seed.key,
    );
    expect(sourceCohort).toBeDefined();
    const funded = {
      ...sourceCohort!,
      wallet: new Map(sourceCohort!.wallet).set(f.source.settlementCurrencyId, 100_000),
    };
    const opening: WorldState = {
      ...f.world,
      cohorts: new Map(f.world.cohorts).set(funded.cohortId, funded),
    };
    // Real household Phase-2 demand cannot be spent during input-only
    // procurement; its explicit GENERAL inventory must be credited in MAIN.
    const householdWithIronDemand: PhaseHandler = (world, context, pending) => {
      const next = households(world, context, pending);
      if (context.phase !== 2) return next;
      return {
        ...next,
        householdMarketIntents: [{
          id: createMarketIntentId("mi:m5-main-real-household-iron"),
          actor: { type: "COHORT" as const, cohortId: funded.cohortId },
          regionId: f.source.regionId,
          goodId: IRON,
          side: "BUY" as const,
          purpose: "CONSUMPTION" as const,
          desiredQuantity: 1,
          maxSpend: 10_000,
          inventoryBucket: "GENERAL" as const,
          sourcePlanId: "plan:m5-main-household",
        }],
      };
    };
    const opts = { ...f.options, settleMainMarketInPhase8: true as const };
    const execute = () => executeM5AutonomousRegionalTradeTick(
      opening, 7, householdWithIronDemand, (_phase, world) => world, opts,
    );
    const result = execute();
    expect(result.phaseBoundaryError).toBeUndefined();
    expect(result.reconciliationErrors).toBeNull();
    expect(result.phaseTrace).toEqual([...Array(16).keys()]);
    expect(result.context.transactions.some(tx => tx.phase === 7 && tx.type === "SHIPMENT_DISPATCH"))
      .toBe(true);
    const localMain = result.context.marketAllocations.filter(
      allocation => allocation.pass === "MAIN" &&
        allocation.buyer.type === "COHORT" &&
        allocation.buyer.cohortId === funded.cohortId,
    );
    expect(localMain).toHaveLength(1);
    expect(localMain[0]!.quantity).toBeGreaterThan(0);
    expect(localMain[0]!.quantity).toBeLessThanOrEqual(1);
    expect(result.context.transactions.filter(tx =>
      tx.phase === 8 && tx.type === "MARKET_SALE")).toHaveLength(localMain.length);
    expect(result.context.transactions.filter(tx =>
      tx.phase === 8 && tx.type === "CONSUMPTION_TAX")).toHaveLength(localMain.length);

    const closingCohort = result.world.cohorts.get(funded.cohortId)!;
    const gained = (closingCohort.householdInventory.get(IRON) ?? 0) -
      (funded.householdInventory.get(IRON) ?? 0);
    expect(gained).toBeCloseTo(localMain[0]!.quantity, 8);
    expect(closingCohort.wallet.get(f.source.settlementCurrencyId))
      .toBeLessThan(funded.wallet.get(f.source.settlementCurrencyId)!);
    const totalWithHouseholdIron = (world: WorldState) =>
      totalIron(world) + [...world.cohorts.values()].reduce(
        (sum, cohort) => sum + (cohort.householdInventory.get(IRON) ?? 0), 0,
      );
    expect(totalWithHouseholdIron(result.world)).toBeCloseTo(totalWithHouseholdIron(opening), 8);
    expect(opening.cohorts.get(funded.cohortId)!.householdInventory)
      .toEqual(funded.householdInventory);
    expect(execute().context.transactions).toEqual(result.context.transactions);
    expect(execute().world.cohorts).toEqual(result.world.cohorts);

    // Without opt-in, the existing upstream-owned Phase-8 path remains inert.
    const legacy = executeM5AutonomousRegionalTradeTick(
      opening, 7, householdWithIronDemand, (_phase, world) => world, f.options,
    );
    expect(legacy.context.marketAllocations).toHaveLength(0);
    expect(legacy.context.transactions.filter(tx => tx.phase === 8)).toHaveLength(0);
    expect(legacy.world.cohorts.get(funded.cohortId)!.householdInventory)
      .toEqual(funded.householdInventory);
  });

  it("cannot spend one seller's supply again across real Phase-4, FX Phase-7 and Phase-8 sales", () => {
    const f = fixture();
    const cohort = [...f.world.cohorts.values()].find(
      c => c.seed.regionKey === f.source.seed.key,
    )!;
    const funded = {
      ...cohort,
      wallet: new Map(cohort.wallet).set(f.source.settlementCurrencyId, 100_000),
    };
    const opening: WorldState = {
      ...f.world,
      cohorts: new Map(f.world.cohorts).set(funded.cohortId, funded),
    };
    const householdDemand: PhaseHandler = (world, context, pending) => {
      const next = households(world, context, pending);
      return context.phase !== 2 ? next : {
        ...next,
        householdMarketIntents: [{
          id: createMarketIntentId("mi:m5-three-phase-seller-residual"),
          actor: { type: "COHORT" as const, cohortId: funded.cohortId },
          regionId: f.source.regionId,
          goodId: IRON,
          side: "BUY" as const,
          purpose: "CONSUMPTION" as const,
          desiredQuantity: 1,
          maxSpend: 10_000,
          inventoryBucket: "GENERAL" as const,
          sourcePlanId: "plan:m5-three-phase-seller-residual",
        }],
      };
    };
    const options = { ...f.options, settleMainMarketInPhase8: true as const };
    const boundaries = new Map<number, { before: WorldState; after: WorldState }>();
    const result = executeM5AutonomousRegionalTradeTick(
      opening, 7, householdDemand, (_phase, world) => world, options,
      (phase, before, after) => {
        if (phase === 4 || phase === 7 || phase === 8) {
          boundaries.set(phase, { before, after });
        }
      },
    );
    expect(result.phaseBoundaryError).toBeUndefined();
    expect(result.reconciliationErrors).toBeNull();
    expect(result.phaseTrace).toEqual([...Array(16).keys()]);
    expect([...boundaries.keys()].sort((a, b) => a - b)).toEqual([4, 7, 8]);

    const sellerId = f.sellerA.productionUnitId;
    const sellerStock = (world: WorldState) =>
      world.productionUnits.get(sellerId)!.inputInventory.get(IRON) ?? 0;
    const sellerIntents = result.context.productionMarketIntents!.filter(intent =>
      intent.side === "SELL" && intent.goodId === IRON &&
      intent.actor.type === "PRODUCTION_UNIT" &&
      intent.actor.productionUnitId === sellerId);
    expect(sellerIntents).toHaveLength(1);
    const originalSell = sellerIntents[0]!;
    const paidLocal = result.context.phase4MarketAllocations!.filter(
      allocation => allocation.sellerIntentId === originalSell.id);
    const paidForeign = (result.context.phase7CommittedLots ?? []).filter(
      lot => lot.sellerIntentId === originalSell.id);
    const paidMain = result.context.marketAllocations.filter(
      allocation => allocation.pass === "MAIN" &&
        allocation.sellerIntentId === originalSell.id &&
        allocation.buyer.type === "COHORT" &&
        allocation.buyer.cohortId === funded.cohortId);
    // Each phase must really settle a positive quantity from this same seller:
    // an empty phase must never turn this into a vacuous conservation check.
    expect(paidLocal.length).toBeGreaterThan(0);
    expect(paidForeign.length).toBeGreaterThan(0);
    expect(paidMain).toHaveLength(1);
    const q4 = paidLocal.reduce((sum, allocation) => sum + allocation.quantity, 0);
    const q7 = paidForeign.reduce((sum, lot) => sum + lot.dispatchedQuantity, 0);
    const q8 = paidMain.reduce((sum, allocation) => sum + allocation.quantity, 0);
    expect(q4).toBeGreaterThan(0);
    expect(q7).toBeGreaterThan(0);
    expect(q8).toBeGreaterThan(0);

    const residual = result.context.phase7MainIntents!.find(
      intent => intent.id === originalSell.id)!;
    expect(residual).toBeDefined();
    expect(residual.desiredQuantity).toBeCloseTo(
      originalSell.desiredQuantity - q4 - q7, 6);
    expect(q8).toBeLessThanOrEqual(residual.desiredQuantity + 1e-8);
    const assertActualSellerDebits = (after8: WorldState) => {
      expect(sellerStock(boundaries.get(4)!.before) -
        sellerStock(boundaries.get(4)!.after)).toBeCloseTo(q4, 7);
      expect(sellerStock(boundaries.get(7)!.before) -
        sellerStock(boundaries.get(7)!.after)).toBeCloseTo(q7, 7);
      expect(sellerStock(boundaries.get(8)!.before) -
        sellerStock(after8)).toBeCloseTo(q8, 7);
      expect(sellerStock(opening) - sellerStock(after8))
        .toBeCloseTo(q4 + q7 + q8, 7);
      expect(sellerStock(after8)).toBeGreaterThanOrEqual(-1e-8);
      expect(q4 + q7 + q8).toBeLessThanOrEqual(
        originalSell.desiredQuantity + 1e-8);
    };
    assertActualSellerDebits(boundaries.get(8)!.after);
    expect(sellerStock(result.world)).toBeCloseTo(
      sellerStock(boundaries.get(8)!.after), 8);
    const totalIncludingHouseholds = (world: WorldState) =>
      totalIron(world) + [...world.cohorts.values()].reduce(
        (sum, c) => sum + (c.householdInventory.get(IRON) ?? 0), 0);
    expect(totalIncludingHouseholds(result.world))
      .toBeCloseTo(totalIncludingHouseholds(opening), 8);

    // Balanced corruption: credit iron back to the seller and take the same
    // amount from the local buyer. Total goods and paid receipts still agree,
    // but the seller has quietly reused one Phase-8 sale.
    const otherId = f.buyerA.productionUnitId;
    const other = boundaries.get(8)!.after.productionUnits.get(otherId)!;
    expect(other.inputInventory.get(IRON) ?? 0).toBeGreaterThan(q8 / 2);
    const seller = boundaries.get(8)!.after.productionUnits.get(sellerId)!;
    const forgedUnits = new Map(boundaries.get(8)!.after.productionUnits);
    forgedUnits.set(sellerId, {
      ...seller, inputInventory: new Map(seller.inputInventory).set(
        IRON, (seller.inputInventory.get(IRON) ?? 0) + q8 / 2),
    });
    forgedUnits.set(otherId, {
      ...other, inputInventory: new Map(other.inputInventory).set(
        IRON, (other.inputInventory.get(IRON) ?? 0) - q8 / 2),
    });
    const forged = { ...boundaries.get(8)!.after, productionUnits: forgedUnits };
    expect(totalIron(forged)).toBeCloseTo(totalIron(boundaries.get(8)!.after), 8);
    expect(() => assertActualSellerDebits(forged)).toThrow();
    expect(opening.productionUnits.get(sellerId)!.inputInventory.get(IRON))
      .toBe(f.sellerA.inputInventory.get(IRON));
  });

  it("caps two same-cohort Phase-8 purchases against one post-Phase-7 wallet, independent of intent order", () => {
    const f = fixture();
    const cohort = [...f.world.cohorts.values()].find(
      c => c.seed.regionKey === f.source.seed.key,
    )!;
    const startingCash = 20;
    const funded = {
      ...cohort,
      wallet: new Map(cohort.wallet).set(f.source.settlementCurrencyId, startingCash),
    };
    const opening: WorldState = {
      ...f.world,
      cohorts: new Map(f.world.cohorts).set(funded.cohortId, funded),
    };
    const buy = (suffix: string) => ({
      id: createMarketIntentId(`mi:m5-phase8-shared-wallet-${suffix}`),
      actor: { type: "COHORT" as const, cohortId: funded.cohortId },
      regionId: f.source.regionId,
      goodId: IRON,
      side: "BUY" as const,
      purpose: "CONSUMPTION" as const,
      desiredQuantity: 1_000,
      // Each intent's Phase-2 forecast is individually affordable only on
      // paper; both together would overdraw the one real post-Phase-7 wallet.
      maxSpend: 1_000_000,
      inventoryBucket: "GENERAL" as const,
      sourcePlanId: `plan:m5-phase8-${suffix}`,
    });
    const intents = [buy("a"), buy("b")];
    const options = {
      ...f.options,
      // Keep the test focused on the Phase-8 post-procurement wallet:
      // no cross-border route is legal at the current Phase-1 snapshot.
      phase1TradeLawProvider: () => undefined,
      settleMainMarketInPhase8: true as const,
    };
    const execute = (reverse: boolean) => {
      const householdDemand: PhaseHandler = (world, context, pending) => {
        const next = households(world, context, pending);
        return context.phase === 2
          ? { ...next, householdMarketIntents: reverse ? [...intents].reverse() : intents }
          : next;
      };
      return executeM5AutonomousRegionalTradeTick(
        opening, 7, householdDemand, (_phase, world) => world, options,
      );
    };
    const result = execute(false);
    expect(result.phaseBoundaryError).toBeUndefined();
    expect(result.reconciliationErrors).toBeNull();
    expect(result.phaseTrace).toEqual([...Array(16).keys()]);
    const fills = result.context.marketAllocations.filter(
      a => a.pass === "MAIN" && a.buyer.type === "COHORT" &&
        a.buyer.cohortId === funded.cohortId,
    );
    expect(fills.length).toBeGreaterThan(0);
    const quantity = fills.reduce((sum, a) => sum + a.quantity, 0);
    const debit = fills.reduce(
      (sum, a) => sum + a.quantity * a.buyerGrossUnitPrice, 0,
    );
    expect(debit).toBeGreaterThan(0);
    expect(debit).toBeLessThanOrEqual(startingCash + 1e-8);
    const closing = result.world.cohorts.get(funded.cohortId)!;
    expect(closing.wallet.get(f.source.settlementCurrencyId)!).toBeGreaterThanOrEqual(0);
    expect(startingCash - closing.wallet.get(f.source.settlementCurrencyId)!)
      .toBeCloseTo(debit, 8);
    expect(
      (closing.householdInventory.get(IRON) ?? 0) -
      (funded.householdInventory.get(IRON) ?? 0),
    ).toBeCloseTo(quantity, 8);
    expect(result.context.transactions.filter(tx =>
      tx.phase === 8 && tx.type === "MARKET_SALE" &&
      tx.source?.type === "COHORT" && tx.source.cohortId === funded.cohortId,
    )).toHaveLength(fills.length);
    expect(execute(true).context.transactions).toEqual(result.context.transactions);
    expect(execute(true).world.cohorts).toEqual(result.world.cohorts);
    expect(opening.cohorts.get(funded.cohortId)!.wallet.get(f.source.settlementCurrencyId))
      .toBe(startingCash);
  });

  it("releases the sellerless earlier good's shared wallet budget for a later executable good", () => {
    const f = fixture();
    const cohort = [...f.world.cohorts.values()].find(
      c => c.seed.regionKey === f.source.seed.key,
    )!;
    const cash = 20;
    const funded = {
      ...cohort,
      wallet: new Map(cohort.wallet).set(f.source.settlementCurrencyId, cash),
    };
    const opening: WorldState = {
      ...f.world,
      cohorts: new Map(f.world.cohorts).set(funded.cohortId, funded),
    };
    const GRAIN = "good:grain" as GoodId; // Defined in the baseline pack; no source SELL.
    const buy = (suffix: string, goodId: GoodId, desiredQuantity: number) => ({
      id: createMarketIntentId(`mi:m5-phase8-release-${suffix}`),
      actor: { type: "COHORT" as const, cohortId: funded.cohortId },
      regionId: f.source.regionId,
      goodId,
      side: "BUY" as const,
      purpose: "CONSUMPTION" as const,
      desiredQuantity,
      maxSpend: 1_000_000,
      inventoryBucket: "GENERAL" as const,
      sourcePlanId: `plan:m5-phase8-release-${suffix}`,
    });
    // Grain sorts before iron in Phase-8 grouping and has no seller. A
    // pre-clearing reservation of the full wallet for grain starves iron.
    const intents = [buy("a-grain", GRAIN, 10), buy("b-iron", IRON, 5)];
    const opts = {
      ...f.options,
      phase1TradeLawProvider: () => undefined,
      settleMainMarketInPhase8: true as const,
    };
    const execute = (reverse: boolean) => {
      const householdDemand: PhaseHandler = (world, context, pending) => {
        const next = households(world, context, pending);
        return context.phase === 2
          ? { ...next, householdMarketIntents: reverse ? [...intents].reverse() : intents }
          : next;
      };
      return executeM5AutonomousRegionalTradeTick(
        opening, 7, householdDemand, (_phase, world) => world, opts,
      );
    };
    const result = execute(false);
    expect(result.phaseBoundaryError).toBeUndefined();
    expect(result.reconciliationErrors).toBeNull();
    expect(result.phaseTrace).toEqual([...Array(16).keys()]);
    // Negative control: the no-seller BUY really survived Phase 7. Otherwise
    // the test could pass without exercising unused-budget release at all.
    expect(result.context.phase7MainIntents?.some(intent =>
      intent.side === "BUY" && intent.goodId === GRAIN &&
      intent.actor.type === "COHORT" && intent.actor.cohortId === funded.cohortId,
    )).toBe(true);
    const cohortFills = result.context.marketAllocations.filter(allocation =>
      allocation.pass === "MAIN" && allocation.buyer.type === "COHORT" &&
      allocation.buyer.cohortId === funded.cohortId,
    );
    expect(cohortFills.length).toBeGreaterThan(0);
    expect(cohortFills.every(allocation => allocation.goodId === IRON)).toBe(true);
    const quantity = cohortFills.reduce((sum, allocation) => sum + allocation.quantity, 0);
    const debit = cohortFills.reduce(
      (sum, allocation) => sum + allocation.quantity * allocation.buyerGrossUnitPrice, 0,
    );
    expect(quantity).toBeGreaterThan(0);
    expect(quantity).toBeLessThanOrEqual(5);
    expect(debit).toBeGreaterThan(0);
    expect(debit).toBeLessThanOrEqual(cash + 1e-8);
    const closing = result.world.cohorts.get(funded.cohortId)!;
    expect(cash - closing.wallet.get(f.source.settlementCurrencyId)!)
      .toBeCloseTo(debit, 8);
    expect((closing.householdInventory.get(IRON) ?? 0) -
      (funded.householdInventory.get(IRON) ?? 0)).toBeCloseTo(quantity, 8);
    expect(closing.householdInventory.get(GRAIN) ?? 0)
      .toBe(funded.householdInventory.get(GRAIN) ?? 0);
    expect(execute(true).context.transactions).toEqual(result.context.transactions);
    expect(execute(true).world.cohorts).toEqual(result.world.cohorts);
    expect(opening.cohorts.get(funded.cohortId)!.wallet.get(f.source.settlementCurrencyId))
      .toBe(cash);
  });


  it("optionally consumes already-settled household purchases in Phase 9 exactly once", () => {
    const f = fixture();
    const cohort = [...f.world.cohorts.values()].find(
      item => item.seed.regionKey === f.source.seed.key,
    )!;
    const funded = {
      ...cohort,
      wallet: new Map(cohort.wallet).set(f.source.settlementCurrencyId, 100_000),
      householdInventory: new Map<GoodId, number>(),
    };
    const categories: Readonly<Record<string, NeedCategoryDefinition>> = {
      ESSENTIAL_FOOD: {
        id: "ESSENTIAL_FOOD", perCapitaTarget: 0, priority: 4,
        substitutionGoods: [{ goodId: "good:grain" as GoodId, basePreference: 1, qualityFactor: 1 }],
        priceSensitivity: 1, inventoryCarryoverTicks: 1,
      },
      BASIC_GOODS: {
        id: "BASIC_GOODS", perCapitaTarget: 10, priority: 3,
        // Deliberately synthetic need: the available Phase-8 sale is iron.
        substitutionGoods: [{ goodId: IRON, basePreference: 1, qualityFactor: 1 }],
        priceSensitivity: 1, inventoryCarryoverTicks: 0,
      },
      SERVICES: {
        id: "SERVICES", perCapitaTarget: 0, priority: 2,
        substitutionGoods: [{ goodId: "good:tools" as GoodId, basePreference: 1, qualityFactor: 1 }],
        priceSensitivity: 1, inventoryCarryoverTicks: 0,
      },
      COMFORT: {
        id: "COMFORT", perCapitaTarget: 0, priority: 1,
        substitutionGoods: [{ goodId: "good:cloth" as GoodId, basePreference: 1, qualityFactor: 1 }],
        priceSensitivity: 1, inventoryCarryoverTicks: 0,
      },
    };
    const allowedRegionKeys = new Set([f.source.seed.key, f.destination.seed.key]);
    const opening: WorldState = {
      ...f.world,
      definitionRegistry: { ...f.world.definitionRegistry, needCategories: categories },
      cohorts: new Map([...f.world.cohorts].filter(
        ([, item]) => allowedRegionKeys.has(item.seed.regionKey),
      )).set(funded.cohortId, funded),
    };
    const laborSupply = createPhase2LaborSupplyPlanningHandler();
    const householdDemand: PhaseHandler = (world, context, pending) => {
      const next = laborSupply(world, households(world, context, pending), pending);
      if (context.phase !== 2) return next;
      return {
        ...next,
        householdMarketIntents: [{
          id: createMarketIntentId("mi:m5-phase9-bought-iron"),
          actor: { type: "COHORT" as const, cohortId: funded.cohortId },
          regionId: f.source.regionId,
          goodId: IRON,
          side: "BUY" as const,
          purpose: "CONSUMPTION" as const,
          desiredQuantity: 1,
          maxSpend: 10_000,
          inventoryBucket: "GENERAL" as const,
          sourcePlanId: "plan:m5-phase9-bought-iron",
        }],
      };
    };
    const baseOptions = { ...f.options, settleMainMarketInPhase8: true as const };
    const execute = (realize: boolean) => executeM5AutonomousRegionalTradeTick(
      opening, 7, householdDemand, (_phase, world) => world,
      realize ? { ...baseOptions, realizeHouseholdConsumptionInPhase9: true } : baseOptions,
    );
    const result = execute(true);
    expect(result.phaseBoundaryError).toBeUndefined();
    expect(result.reconciliationErrors).toBeNull();
    expect(result.phaseTrace).toEqual([...Array(16).keys()]);
    const fills = result.context.marketAllocations.filter(
      allocation => allocation.pass === "MAIN" &&
        allocation.buyer.type === "COHORT" && allocation.buyer.cohortId === funded.cohortId,
    );
    expect(fills).toHaveLength(1);
    const boughtIron = fills[0]!.quantity;
    expect(boughtIron).toBeGreaterThan(0);
    const execution = result.context.householdConsumptionExecutions?.find(
      item => item.cohortId === funded.cohortId,
    );
    expect(execution).toBeDefined();
    expect(execution!.postMarketInventoryByGood[IRON]).toBeCloseTo(boughtIron, 8);
    expect(execution!.consumedByGood[IRON]).toBeCloseTo(boughtIron, 8);
    expect(execution!.spoiledByGood[IRON] ?? 0).toBe(0);
    expect(result.world.cohorts.get(funded.cohortId)!.householdInventory.get(IRON) ?? 0).toBe(0);
    expect(result.world.lastHouseholdConsumptionTransitionTick).toBe(7);
    const phase9Losses = result.context.transactions.filter(
      tx => tx.phase === 9 && tx.type === "HOUSEHOLD_CONSUMPTION" &&
        tx.goodId === IRON && tx.source?.type === "COHORT" &&
        tx.source.cohortId === funded.cohortId,
    );
    expect(phase9Losses).toHaveLength(1);
    expect(phase9Losses[0]!.quantity).toBeCloseTo(boughtIron, 8);
    const totalIncludingHouseholds = (world: WorldState) =>
      totalIron(world) + [...world.cohorts.values()].reduce(
        (sum, item) => sum + (item.householdInventory.get(IRON) ?? 0), 0,
      );
    const lostIron = result.context.householdConsumptionExecutions!.reduce(
      (sum, item) => sum + (item.consumedByGood[IRON] ?? 0) + (item.spoiledByGood[IRON] ?? 0),
      0,
    );
    expect(totalIncludingHouseholds(result.world) + lostIron)
      .toBeCloseTo(totalIncludingHouseholds(opening), 8);

    // Negative control: Phase-8 purchases do not disappear unless Phase-9
    // consumption is explicitly enabled; the upstream handler is unchanged.
    const without = execute(false);
    expect(without.context.householdConsumptionExecutions).toBeUndefined();
    expect(without.world.cohorts.get(funded.cohortId)!.householdInventory.get(IRON))
      .toBeCloseTo(boughtIron, 8);
    expect(without.context.transactions.filter(tx => tx.phase === 9)).toHaveLength(0);
    expect(execute(true).context.transactions).toEqual(result.context.transactions);
    expect(execute(true).world.cohorts).toEqual(result.world.cohorts);
    expect(opening.cohorts.get(funded.cohortId)!.householdInventory.size).toBe(0);
  });


  it("plans live household Phase-2 needs without external intents and settles the actual Phase-8 purchase", () => {
    const f = fixture();
    const cohort = [...f.world.cohorts.values()].find(
      item => item.seed.regionKey === f.source.seed.key,
    )!;
    const funded = {
      ...cohort,
      wallet: new Map(cohort.wallet).set(f.source.settlementCurrencyId, 100_000),
      householdInventory: new Map<GoodId, number>(),
    };
    const need = (
      id: string, goodId: GoodId, priority: number, perCapitaTarget: number,
    ): NeedCategoryDefinition => ({
      id, perCapitaTarget, priority,
      substitutionGoods: [{ goodId, basePreference: 1, qualityFactor: 1 }],
      priceSensitivity: 1, inventoryCarryoverTicks: 0,
    });
    const opening: WorldState = {
      ...f.world,
      cohorts: new Map([[funded.cohortId, funded]]),
      definitionRegistry: {
        ...f.world.definitionRegistry,
        needCategories: {
          ESSENTIAL_FOOD: need("ESSENTIAL_FOOD", "good:grain" as GoodId, 4, 0),
          BASIC_GOODS: need("BASIC_GOODS", IRON, 3, 10),
          SERVICES: need("SERVICES", "good:tools" as GoodId, 2, 0),
          COMFORT: need("COMFORT", "good:cloth" as GoodId, 1, 0),
        },
      },
    };
    // Only Phase-1 jurisdiction is upstream-owned. No external household
    // plans or intents may be substituted for the canonical Phase-2 owner.
    const jurisdictionOnly: PhaseHandler = (world, context, pending) =>
      context.phase === 1 ? households(world, context, pending) : context;
    const opts: M5AutonomousRegionalTradeOptions = {
      ...f.options,
      phase1TradeLawProvider: () => undefined,
      planHouseholdNeedsInPhase2: true,
      settleMainMarketInPhase8: true,
    };
    const execute = (upstream: PhaseHandler = jurisdictionOnly) =>
      executeM5AutonomousRegionalTradeTick(
        opening, 7, upstream, (_phase, world) => world, opts,
      );
    const result = execute();
    expect(result.phaseBoundaryError).toBeUndefined();
    expect(result.reconciliationErrors).toBeNull();
    expect(result.phaseTrace).toEqual([...Array(16).keys()]);
    const plan = result.context.householdConsumptionPlans?.find(
      item => item.cohortId === funded.cohortId,
    );
    expect(plan).toBeDefined();
    expect(plan!.openingSpendableCash).toBe(100_000);
    expect(plan!.expectedCurrentTickIncome).toBe(0);
    const desires = result.context.householdMarketIntents?.filter(intent =>
      intent.actor.type === "COHORT" && intent.actor.cohortId === funded.cohortId &&
      intent.goodId === IRON && intent.side === "BUY");
    expect(desires?.length).toBe(1);
    expect(desires![0]!.sourcePlanId).toBe(plan!.planId);
    expect(desires![0]!.maxSpend).toBeGreaterThan(0);
    expect(desires![0]!.maxSpend).toBeLessThanOrEqual(plan!.planningCashEnvelope);
    const fills = result.context.marketAllocations.filter(allocation =>
      allocation.pass === "MAIN" && allocation.buyer.type === "COHORT" &&
      allocation.buyer.cohortId === funded.cohortId && allocation.goodId === IRON);
    expect(fills.length).toBeGreaterThan(0);
    const bought = fills.reduce((sum, item) => sum + item.quantity, 0);
    expect(bought).toBeGreaterThan(0);
    expect(result.world.cohorts.get(funded.cohortId)!.householdInventory.get(IRON))
      .toBeCloseTo(bought, 8);
    expect(result.world.cohorts.get(funded.cohortId)!.wallet.get(f.source.settlementCurrencyId))
      .toBeLessThan(100_000);
    expect(execute().context.transactions).toEqual(result.context.transactions);
    expect(execute().world.cohorts).toEqual(result.world.cohorts);
    expect(opening.cohorts.get(funded.cohortId)!.householdInventory.size).toBe(0);

    // Negative control: a second household intent authority must fail closed,
    // including an explicitly empty upstream intent array.
    const duplicate: PhaseHandler = (world, context, pending) => {
      const next = jurisdictionOnly(world, context, pending);
      return context.phase === 2
        ? { ...next, householdMarketIntents: [] }
        : next;
    };
    expect(() => execute(duplicate)).toThrow(
      "M5 canonical household Phase-2 forbids externally supplied household plans/intents",
    );
  });


  it("optionally allocates multi-region labor, pays wages and executes Phase-5 production once", () => {
    const f = fixture();
    const regionKeys = new Set([f.source.seed.key, f.destination.seed.key]);
    const recipe = f.world.definitionRegistry.recipes["recipe:tools-craft"]!;
    const cohorts = new Map([...f.world.cohorts].filter(
      ([, item]) => regionKeys.has(item.seed.regionKey),
    ));
    const working = [...cohorts.values()].find(
      item => item.seed.regionKey === f.source.seed.key && item.seed.ageBand === "WORKING",
    )!;
    expect(working).toBeDefined();
    cohorts.set(working.cohortId, {
      ...working,
      seed: { ...working.seed, laborCategory: recipe.laborCategory,
        population: 1000, healthIndex: 1, employmentRateEma: 1 },
    });
    const opening: WorldState = { ...f.world, cohorts };
    const options: M5AutonomousRegionalTradeOptions = {
      ...f.options, settleLaborAndProductionInPhase5: true,
    };
    const execute = (upstream: PhaseHandler = households, labor = true) =>
      executeM5AutonomousRegionalTradeTick(
        opening, 7, upstream, (_phase, world) => world,
        labor ? options : f.options,
      );
    const result = execute();
    expect(result.phaseBoundaryError).toBeUndefined();
    expect(result.reconciliationErrors).toBeNull();
    expect(result.phaseTrace).toEqual([...Array(16).keys()]);
    expect(result.context.laborSupplyPlans?.length).toBeGreaterThan(0);
    expect(result.context.laborDemandPlans?.length).toBe(opening.productionUnits.size);
    expect(result.context.laborAllocations?.some(a => a.workerEquivalents > 0)).toBe(true);
    expect(result.context.wageSettlements?.some(s => s.grossWage > 0)).toBe(true);
    expect(result.context.productionExecutions?.length).toBe(opening.productionUnits.size);
    expect(result.world.lastWageSettlementTransitionTick).toBe(7);
    expect(result.world.lastProductionExecutionTransitionTick).toBe(7);
    const wages = result.context.transactions.filter(tx => tx.phase === 5 && tx.type === "WAGE_PAYMENT");
    expect(wages.length).toBeGreaterThan(0);
    const totalGross = result.context.wageSettlements!.reduce((sum, w) => sum + w.grossWage, 0);
    const totalNet = result.context.wageSettlements!.reduce((sum, w) => sum + w.netWage, 0);
    const totalCollected = result.context.wageSettlements!.reduce((sum, w) => sum + w.collectedTax, 0);
    expect(totalGross).toBeCloseTo(totalNet + totalCollected, 8);
    expect(execute().context.transactions).toEqual(result.context.transactions);
    expect(execute().world.cohorts).toEqual(result.world.cohorts);
    expect(opening.lastWageSettlementTransitionTick ?? -1).not.toBe(7);

    const legacy = execute(households, false);
    expect(legacy.context.wageSettlements).toBeUndefined();
    expect(legacy.world.lastWageSettlementTransitionTick ?? -1).not.toBe(7);

    // A second Phase-3 allocation authority must be refused before settlement.
    const duplicate: PhaseHandler = (world, context, pending) => {
      const next = households(world, context, pending);
      return context.phase === 3 ? { ...next, laborAllocations: [] } : next;
    };
    expect(() => execute(duplicate)).toThrow(
      "M5 autonomous labor forbids externally supplied Phase-3 labor allocations",
    );
    const duplicatePhase2: PhaseHandler = (world, context, pending) => {
      const next = households(world, context, pending);
      return context.phase === 2 ? { ...next, laborSupplyPlans: [] } : next;
    };
    expect(() => execute(duplicatePhase2)).toThrow(
      "M5 autonomous labor forbids externally supplied Phase-2 labor supply",
    );
    const duplicatePhase5: PhaseHandler = (world, context, pending) => {
      const next = households(world, context, pending);
      return context.phase === 5 ? { ...next, wageSettlements: [] } : next;
    };
    expect(() => execute(duplicatePhase5)).toThrow(
      "M5 autonomous labor forbids externally supplied Phase-5 settlement/production",
    );
  });

  it("composes household Phase-2 demand and regional Phase-3/5 labor on the same tick", () => {
    const f = fixture();
    const recipe = f.world.definitionRegistry.recipes["recipe:tools-craft"]!;
    const regionKeys = new Set([f.source.seed.key, f.destination.seed.key]);
    const cohorts = new Map([...f.world.cohorts].filter(
      ([, item]) => regionKeys.has(item.seed.regionKey),
    ));
    const worker = [...cohorts.values()].find(
      item => item.seed.regionKey === f.source.seed.key && item.seed.ageBand === "WORKING",
    )!;
    expect(worker).toBeDefined();
    const funded = {
      ...worker,
      seed: { ...worker.seed, laborCategory: recipe.laborCategory,
        population: 1000, healthIndex: 1, employmentRateEma: 1 },
      wallet: new Map(worker.wallet).set(f.source.settlementCurrencyId, 100_000),
      householdInventory: new Map<GoodId, number>(),
    };
    cohorts.set(funded.cohortId, funded);
    const need = (id: string, goodId: GoodId, priority: number, target: number):
      NeedCategoryDefinition => ({
        id, perCapitaTarget: target, priority,
        substitutionGoods: [{ goodId, basePreference: 1, qualityFactor: 1 }],
        priceSensitivity: 1, inventoryCarryoverTicks: 0,
      });
    const opening: WorldState = {
      ...f.world,
      cohorts,
      definitionRegistry: { ...f.world.definitionRegistry, needCategories: {
        ESSENTIAL_FOOD: need("ESSENTIAL_FOOD", "good:grain" as GoodId, 4, 0),
        BASIC_GOODS: need("BASIC_GOODS", IRON, 3, 10),
        SERVICES: need("SERVICES", "good:tools" as GoodId, 2, 0),
        COMFORT: need("COMFORT", "good:cloth" as GoodId, 1, 0),
      } },
    };
    const jurisdictionOnly: PhaseHandler = (world, context, pending) =>
      context.phase === 1 ? households(world, context, pending) : context;
    const options: M5AutonomousRegionalTradeOptions = {
      ...f.options,
      phase1TradeLawProvider: () => undefined,
      planHouseholdNeedsInPhase2: true,
      settleLaborAndProductionInPhase5: true,
      settleMainMarketInPhase8: true,
    };
    const execute = () => executeM5AutonomousRegionalTradeTick(
      opening, 7, jurisdictionOnly, (_phase, world) => world, options,
    );
    const result = execute();
    expect(result.phaseBoundaryError).toBeUndefined();
    expect(result.reconciliationErrors).toBeNull();
    expect(result.phaseTrace).toEqual([...Array(16).keys()]);
    const plan = result.context.householdConsumptionPlans?.find(
      item => item.cohortId === funded.cohortId,
    );
    expect(plan).toBeDefined();
    expect(result.context.householdMarketIntents?.some(
      intent => intent.actor.type === "COHORT" && intent.actor.cohortId === funded.cohortId &&
        intent.goodId === IRON && intent.side === "BUY",
    )).toBe(true);
    expect(result.context.laborSupplyPlans?.length).toBeGreaterThan(0);
    expect(result.context.laborAllocations?.some(a => a.workerEquivalents > 0)).toBe(true);
    expect(result.context.wageSettlements?.some(w => w.grossWage > 0)).toBe(true);
    expect(result.world.lastWageSettlementTransitionTick).toBe(7);
    expect(result.world.lastProductionExecutionTransitionTick).toBe(7);
    expect(result.context.marketAllocations.some(
      allocation => allocation.pass === "MAIN" &&
        allocation.buyer.type === "COHORT" && allocation.buyer.cohortId === funded.cohortId &&
        allocation.goodId === IRON && allocation.quantity > 0,
    )).toBe(true);
    expect(result.context.transactions.some(
      tx => tx.phase === 5 && tx.type === "WAGE_PAYMENT",
    )).toBe(true);
    expect(execute().context.transactions).toEqual(result.context.transactions);
    expect(execute().world.cohorts).toEqual(result.world.cohorts);
    expect(opening.lastProductionExecutionTransitionTick ?? -1).not.toBe(7);
  });

  it("spends a prior tick's actual wages on the next tick without duplicating money or goods", () => {
    const f = fixture();
    const recipe = f.world.definitionRegistry.recipes["recipe:tools-craft"]!;
    const worker = [...f.world.cohorts.values()].find(
      cohort => cohort.seed.regionKey === f.source.seed.key &&
        cohort.seed.ageBand === "WORKING",
    )!;
    const wageEarner = {
      ...worker,
      seed: { ...worker.seed, laborCategory: recipe.laborCategory,
        population: 1000, healthIndex: 1, employmentRateEma: 1 },
      wallet: new Map([[f.source.settlementCurrencyId, 0]]),
      householdInventory: new Map<GoodId, number>(),
    };
    const need = (id: string, goodId: GoodId, priority: number, target: number):
      NeedCategoryDefinition => ({
        id, perCapitaTarget: target, priority,
        substitutionGoods: [{ goodId, basePreference: 1, qualityFactor: 1 }],
        priceSensitivity: 1, inventoryCarryoverTicks: 0,
      });
    const opening: WorldState = {
      ...f.world,
      // The two-input tool recipe otherwise cannot produce anything: Phase-4
      // buys iron, while wood has no fixture seller. Supply opening wood stock
      // to exercise positive Phase-5 output and its physical input sink.
      productionUnits: new Map(f.world.productionUnits).set(
        f.buyerA.productionUnitId, {
          ...f.buyerA,
          inputInventory: new Map(f.buyerA.inputInventory).set("good:wood" as GoodId, 100),
        },
      ),
      cohorts: new Map([[wageEarner.cohortId, wageEarner]]),
      // Isolate earned-income funding: no precautionary floor in this explicit
      // test scenario, and no credit or same-tick wage forecasts.
      simulationConfig: {
        ...f.world.simulationConfig,
        population: { ...f.world.simulationConfig.population,
          minHouseholdCashPerCapita: 0, liquidityFloorShare: 0 },
      },
      definitionRegistry: { ...f.world.definitionRegistry, needCategories: {
        ESSENTIAL_FOOD: need("ESSENTIAL_FOOD", "good:grain" as GoodId, 4, 0),
        BASIC_GOODS: need("BASIC_GOODS", IRON, 3, 10),
        SERVICES: need("SERVICES", "good:tools" as GoodId, 2, 0),
        COMFORT: need("COMFORT", "good:cloth" as GoodId, 1, 0),
      } },
    };
    const jurisdictionOnly: PhaseHandler = (world, context, pending) =>
      context.phase === 1 ? households(world, context, pending) : context;
    const options: M5AutonomousRegionalTradeOptions = {
      ...f.options,
      phase1TradeLawProvider: () => undefined,
      planHouseholdNeedsInPhase2: true,
      settleLaborAndProductionInPhase5: true,
      settleMainMarketInPhase8: true,
      realizeHouseholdConsumptionInPhase9: true,
    };
    const tick = (world: WorldState, number: number) =>
      executeM5AutonomousRegionalTradeTick(
        world, number, jurisdictionOnly, (_phase, current) => current, options,
      );
    const first = tick(opening, 7);
    expect(first.phaseBoundaryError).toBeUndefined();
    expect(first.reconciliationErrors).toBeNull();
    expect(first.phaseTrace).toEqual([...Array(16).keys()]);
    const plannedFirst = first.context.householdConsumptionPlans!.find(
      plan => plan.cohortId === wageEarner.cohortId,
    )!;
    expect(plannedFirst.openingSpendableCash).toBe(0);
    expect(plannedFirst.expectedCurrentTickIncome).toBe(0);
    expect(plannedFirst.planningCashEnvelope).toBe(0);
    const householdFills = (result: typeof first) =>
      result.context.marketAllocations.filter(allocation =>
        allocation.pass === "MAIN" && allocation.buyer.type === "COHORT" &&
          allocation.buyer.cohortId === wageEarner.cohortId && allocation.goodId === IRON,
      );
    expect(householdFills(first)).toHaveLength(0);
    const netWages = (result: typeof first) =>
      result.context.wageSettlements!.filter(
        item => item.cohortId === wageEarner.cohortId,
      ).reduce((sum, item) => sum + item.netWage, 0);
    expect(netWages(first)).toBeGreaterThan(0);
    expect(first.context.productionExecutions!.some(
      item => item.realizedBatches > 0 && item.outputProducedQuantity > 0,
    )).toBe(true);
    const cashAfterFirst = first.world.cohorts.get(wageEarner.cohortId)!.wallet
      .get(f.source.settlementCurrencyId)!;
    expect(cashAfterFirst).toBeCloseTo(netWages(first), 8);

    const second = tick(first.world, 8);
    expect(second.phaseBoundaryError).toBeUndefined();
    expect(second.reconciliationErrors).toBeNull();
    expect(second.phaseTrace).toEqual([...Array(16).keys()]);
    expect(second.context.householdConsumptionPlans!.find(
      plan => plan.cohortId === wageEarner.cohortId,
    )!.openingSpendableCash).toBeCloseTo(cashAfterFirst, 8);
    const paidFills = householdFills(second);
    expect(paidFills.length).toBeGreaterThan(0);
    const spent = paidFills.reduce(
      (sum, allocation) => sum + allocation.quantity * allocation.buyerGrossUnitPrice, 0,
    );
    expect(spent).toBeGreaterThan(0);
    const cashAfterSecond = second.world.cohorts.get(wageEarner.cohortId)!.wallet
      .get(f.source.settlementCurrencyId)!;
    expect(cashAfterSecond).toBeGreaterThanOrEqual(0);
    expect(cashAfterSecond).toBeCloseTo(cashAfterFirst + netWages(second) - spent, 7);
    const householdLoss = second.context.householdConsumptionExecutions!.reduce(
      (sum, item) => sum + (item.consumedByGood[IRON] ?? 0) +
        (item.spoiledByGood[IRON] ?? 0), 0,
    );
    expect(householdLoss).toBeGreaterThan(0);
    const totalPhysicalIron = (world: WorldState) =>
      totalIron(world) + [...world.cohorts.values()].reduce(
        (sum, item) => sum + (item.householdInventory.get(IRON) ?? 0), 0,
      );
    const industrialInputLoss = second.context.productionExecutions!.reduce(
      (sum, item) => sum + (item.inputConsumedByGood[IRON] ?? 0), 0,
    );
    expect(totalPhysicalIron(second.world) + industrialInputLoss + householdLoss)
      .toBeCloseTo(totalPhysicalIron(first.world), 7);

    // Full two-tick replay produces the same physical state and postings.
    const replayFirst = tick(opening, 7);
    const replaySecond = tick(replayFirst.world, 8);
    expect(replaySecond.context.transactions).toEqual(second.context.transactions);
    expect(replaySecond.world.cohorts).toEqual(second.world.cohorts);
    expect(replaySecond.world.productionUnits).toEqual(second.world.productionUnits);
    expect(replaySecond.world.markets).toEqual(second.world.markets);
    expect(opening.cohorts.get(wageEarner.cohortId)!.wallet
      .get(f.source.settlementCurrencyId)).toBe(0);
  });

  it("settles two independent currency pairs and delivers both paid cargos without recharging", () => {
    const first = fixture();
    const initial = buildInitialWorld(
      baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 42,
    );
    const gamma = [...initial.regions.values()].find(
      region => region.seed.key === "region:c4-trade",
    )!;
    const delta = [...initial.regions.values()].find(
      region => region.seed.key === "region:d1-capital",
    )!;
    const secondLink = [...initial.transportLinks.values()].find(
      link => link.fromRegionId === gamma.regionId && link.toRegionId === delta.regionId,
    )!;
    expect(secondLink).toBeDefined();

    const templates = [...initial.productionUnits.values()].slice(4, 8);
    expect(templates).toHaveLength(4);
    const unit = (
      template: ProductionUnitState, region: RegionState,
      status: "ACTIVE" | "CLOSING", cash: number, iron: number,
    ): ProductionUnitState => ({
      ...template,
      seed: { ...template.seed, regionKey: region.seed.key, recipeId: "recipe:tools-craft" },
      status,
      installedCapital: status === "ACTIVE" ? 5 : 0,
      wallet: new Map([[region.settlementCurrencyId, cash]]),
      inputInventory: iron === 0 ? new Map() : new Map([[IRON, iron]]),
      outputInventory: new Map(),
      investmentInventory: new Map(),
    });
    const additionalUnits = [
      unit(templates[0]!, gamma, "ACTIVE", 1_000_000, 0),
      unit(templates[1]!, gamma, "CLOSING", 5, 500),
      unit(templates[2]!, delta, "ACTIVE", 1_000_000, 0),
      unit(templates[3]!, delta, "CLOSING", 5, 2),
    ];
    const secondMarkets = [...initial.markets].filter(([, market]) =>
      market.seed.regionKey === gamma.seed.key ||
      market.seed.regionKey === delta.seed.key,
    ).map(([id, market]) => [id, {
      ...market,
      priceByGood: new Map(market.priceByGood).set(
        IRON, market.seed.regionKey === gamma.seed.key ? 1 : 100,
      ),
    }] as const);

    // Preserve the existing alpha/beta pool, but choose exactly one live
    // gamma/delta pool: the baseline seeds multiple candidate pools.
    const isSecondPair = (base: string, quote: string) =>
      (base === gamma.settlementCurrencyId && quote === delta.settlementCurrencyId) ||
      (quote === gamma.settlementCurrencyId && base === delta.settlementCurrencyId);
    const possiblePools = [...first.world.monetaryAuthorities.values()].flatMap(
      authority => [...authority.fxPools].filter(([, pool]) =>
        isSecondPair(pool.baseCurrencyId, pool.quoteCurrencyId)).map(([id]) => id),
    );
    expect(possiblePools.length).toBeGreaterThan(1);
    const selectedPool = possiblePools[0]!;
    const monetaryAuthorities = new Map([...first.world.monetaryAuthorities].map(
      ([id, authority]) => [id, {
        ...authority,
        fxPools: new Map([...authority.fxPools].filter(([poolId, pool]) =>
          !isSecondPair(pool.baseCurrencyId, pool.quoteCurrencyId) ||
          poolId === selectedPool,
        )),
      }] as const,
    ));
    const opening: WorldState = {
      ...first.world,
      regions: new Map([...first.world.regions, [gamma.regionId, gamma] as const, [delta.regionId, delta] as const]),
      productionUnits: new Map([
        ...first.world.productionUnits,
        ...additionalUnits.map(item => [item.productionUnitId, item] as const),
      ]),
      markets: new Map([...first.world.markets, ...secondMarkets]),
      transportLinks: new Map([
        [first.link.linkId, { ...first.link, travelTicks: 2 }],
        [secondLink.linkId, { ...secondLink, travelTicks: 2 }],
      ]),
      monetaryAuthorities,
    };
    const currencies = [
      first.source.settlementCurrencyId, first.destination.settlementCurrencyId,
      gamma.settlementCurrencyId, delta.settlementCurrencyId,
    ];
    expect(new Set(currencies).size).toBe(4);
    const cashStocks = (world: WorldState): ReadonlyMap<string, number> => {
      const totals = new Map<string, number>();
      const wallets = [
        ...[...world.states.values()].map(state => state.treasury),
        ...[...world.clans.values()].map(clan => clan.treasury),
        ...[...world.cohorts.values()].map(cohort => cohort.wallet),
        ...[...world.productionUnits.values()].map(item => item.wallet),
        ...[...world.monetaryAuthorities.values()].flatMap(authority =>
          [...authority.fxPools.values()].map(pool => pool.cash)),
      ];
      for (const wallet of wallets) for (const [currency, amount] of wallet) {
        totals.set(currency, (totals.get(currency) ?? 0) + amount);
      }
      return totals;
    };
    const poolStocks = (world: WorldState): ReadonlyMap<string, number> => {
      const totals = new Map<string, number>();
      for (const authority of world.monetaryAuthorities.values()) {
        for (const pool of authority.fxPools.values()) {
          for (const [currency, amount] of pool.cash) {
            totals.set(currency, (totals.get(currency) ?? 0) + amount);
          }
        }
      }
      return totals;
    };
    const openingCash = cashStocks(opening);
    const openingPoolCash = poolStocks(opening);
    const openingIron = totalIron(opening);
    const options: M5AutonomousRegionalTradeOptions = {
      ...first.options,
      infrastructureFactors: new Map([
        [first.link.linkId, 1], [secondLink.linkId, 1],
      ]),
      phase1TradeLawProvider: query =>
        query.goodId === IRON &&
        (query.linkId === first.link.linkId || query.linkId === secondLink.linkId)
          ? null : undefined,
    };
    // Phase-1 delivers cargo before Phase-2 planning and later production
    // may consume input stock. Observe the actual recipient's INPUT inventory
    // at Phase 2 to prove physical credit, not only a global goods total.
    const phase2InputByTick = new Map<number, ReadonlyMap<string, number>>();
    const observeHouseholds: PhaseHandler = (world, context, pending) => {
      if (context.phase === 2) {
        phase2InputByTick.set(context.tick, new Map(
          [first.buyerB.productionUnitId, additionalUnits[2]!.productionUnitId].map(
            id => [id, world.productionUnits.get(id)!.inputInventory.get(IRON) ?? 0] as const,
          ),
        ));
      }
      return households(world, context, pending);
    };
    const tick = (world: WorldState, tickNumber: number, allowTrade: boolean) =>
      executeM5AutonomousRegionalTradeTick(
        world, tickNumber, observeHouseholds, (_phase, current) => current,
        allowTrade ? options : { ...options, phase1TradeLawProvider: () => undefined },
      );
    const assertConserved = (world: WorldState) => {
      expect(totalIron(world)).toBeCloseTo(openingIron, 7);
      const current = cashStocks(world);
      for (const currency of currencies) {
        expect(current.get(currency)).toBeCloseTo(openingCash.get(currency)!, 6);
      }
    };
    const departed = tick(opening, 7, true);
    expect(departed.phaseBoundaryError).toBeUndefined();
    expect(departed.reconciliationErrors).toBeNull();
    expect(departed.phaseTrace).toEqual([...Array(16).keys()]);
    const cargos = [...(departed.world.shipments?.values() ?? [])];
    expect(cargos).toHaveLength(2);
    expect(new Set(cargos.map(cargo => cargo.transportLinkId))).toEqual(
      new Set([first.link.linkId, secondLink.linkId]),
    );
    expect(cargos.every(cargo => cargo.quantity > 0 && cargo.arrivalTick === 9))
      .toBe(true);
    const dispatchTypes = departed.context.transactions.filter(
      tx => tx.phase === 7 && tx.type === "SHIPMENT_DISPATCH",
    );
    expect(dispatchTypes).toHaveLength(2);
    expect(departed.context.transactions.filter(tx => tx.type === "IMPORT_TARIFF"))
      .toHaveLength(2);
    const fxInputs = departed.context.transactions.filter(
      tx => tx.phase === 7 && tx.type === "FX_INPUT",
    );
    const fxOutputs = departed.context.transactions.filter(
      tx => tx.phase === 7 && tx.type === "FX_OUTPUT",
    );
    expect(fxInputs).toHaveLength(2);
    expect(fxOutputs).toHaveLength(2);
    // Reconcile every physical issuer/pair reserve, not just the aggregate
    // currency total. A wrong-pool FX leg can conserve all currencies while
    // silently attributing a payment to the wrong monetary authority.
    const fxLegs = [...fxInputs, ...fxOutputs] as FxLedgerLeg[];
    const moneyEpsilon = createDefaultSimulationConfig().numeric.moneyEpsilon!;
    expect(moneyEpsilon).toBe(1e-9);
    const assertIssuerPoolPostings = (legs: readonly FxLedgerLeg[]): void => {
      for (const leg of legs) {
        const endpoint = leg.type === "FX_INPUT" ? leg.toAccount : leg.fromAccount;
        expect(endpoint.type).toBe("FX_POOL");
        if (endpoint.type !== "FX_POOL") throw new Error("Missing physical issuer pool");
        const pool = opening.monetaryAuthorities.get(endpoint.owningAuthorityId)
          ?.fxPools.get(endpoint.pairId);
        expect(pool, "FX journal must name a live issuer-owned pool").toBeDefined();
        expect(pool!.cash.has(leg.currencyId)).toBe(true);
      }
      for (const [authorityId, authority] of opening.monetaryAuthorities) {
        const nextAuthority = departed.world.monetaryAuthorities.get(authorityId);
        expect(nextAuthority).toBeDefined();
        for (const [pairId, pool] of authority.fxPools) {
          const nextPool = nextAuthority!.fxPools.get(pairId);
          expect(nextPool).toBeDefined();
          for (const [currencyId, balance] of pool.cash) {
            const posted = legs.reduce((sum, leg) => {
              const endpoint = leg.type === "FX_INPUT" ? leg.toAccount : leg.fromAccount;
              return endpoint.type === "FX_POOL" &&
                endpoint.owningAuthorityId === authorityId &&
                endpoint.pairId === pairId && leg.currencyId === currencyId
                ? sum + (leg.type === "FX_INPUT" ? leg.moneyAmount : -leg.moneyAmount)
                : sum;
            }, 0);
            const physicalDelta = nextPool!.cash.get(currencyId)! - balance;
            const mismatch = physicalDelta - posted;
            if (!Number.isFinite(mismatch) || Math.abs(mismatch) > moneyEpsilon) {
              throw new Error(
                "FX_POOL_POSTING_DELTA_MISMATCH " + authorityId + "/" + pairId + "/" +
                currencyId + ": physical=" + physicalDelta + ", posted=" + posted +
                ", tolerance=" + moneyEpsilon,
              );
            }
          }
        }
      }
    };
    const payouts = fxLegs.filter(leg => leg.type === "FX_OUTPUT");
    expect(payouts).toHaveLength(2);
    expect(payouts.every(leg => leg.fromAccount.type === "FX_POOL")).toBe(true);
    expect(new Set(payouts.map(leg => leg.fromAccount.type === "FX_POOL"
      ? leg.fromAccount.owningAuthorityId : "missing")).size).toBe(2);
    assertIssuerPoolPostings(fxLegs);
    // Non-vacuous negative control: keep every real pool/currency endpoint
    // valid and alter only one journal payout by 20 moneyEpsilon. The physical
    // reserves remain untouched, so ONLY the numeric delta oracle can reject
    // this forged posting (not the endpoint existence/currency checks).
    const forgedPosting = fxLegs.map(leg => leg === payouts[0]
      ? { ...leg, moneyAmount: leg.moneyAmount + 20 * moneyEpsilon } : leg);
    expect(forgedPosting.map(leg => [leg.fromAccount, leg.toAccount, leg.currencyId]))
      .toEqual(fxLegs.map(leg => [leg.fromAccount, leg.toAccount, leg.currencyId]));
    expect(forgedPosting.find(leg => leg.fxSettlementId === payouts[0]!.fxSettlementId &&
      leg.type === "FX_OUTPUT")!.moneyAmount - payouts[0]!.moneyAmount)
      .toBeGreaterThan(10 * moneyEpsilon);
    expect(() => assertIssuerPoolPostings(forgedPosting))
      .toThrow(/FX_POOL_POSTING_DELTA_MISMATCH/);
    // Separate malformed-endpoint negative control: misattribute one payout
    // to the other issuer, leaving payer/recipient, amounts and totals intact.
    // Here the disjoint four-currency fixture rejects unknown pool currency.
    const forgedIssuer = fxLegs.map(leg => leg === payouts[0]
      ? { ...leg, fromAccount: payouts[1]!.fromAccount } : leg);
    expect(forgedIssuer.map(leg => leg.moneyAmount))
      .toEqual(fxLegs.map(leg => leg.moneyAmount));
    expect(forgedIssuer.map(leg => leg.currencyId))
      .toEqual(fxLegs.map(leg => leg.currencyId));
    expect(() => assertIssuerPoolPostings(forgedIssuer)).toThrow();
    // Each paid cargo must have its *own* dispatch bundle and FX receipt.
    // Global counts and aggregated pool deltas alone let zero-value legs or
    // both conversions on one route masquerade as two funded settlements.
    const shipmentBundles = new Set<string>();
    const settlementIds = new Set<string>();
    const coveredBuyers = new Set<string>();
    for (const cargo of cargos) {
      expect(cargo.beneficialOwner.type).toBe("PRODUCTION_UNIT");
      if (cargo.beneficialOwner.type !== "PRODUCTION_UNIT") {
        throw new Error("The test fixture must deliver to a production unit");
      }
      expect(cargo.destinationInventoryBucket).toBe("INPUT");
      coveredBuyers.add(cargo.beneficialOwner.productionUnitId);
      const associated = dispatchTypes.filter(tx =>
        tx.goodId === cargo.goodId &&
        tx.sourceRegionId === cargo.originRegionId &&
        tx.destinationRegionId === cargo.destinationRegionId &&
        tx.quantity === cargo.quantity &&
        JSON.stringify(tx.source) === JSON.stringify(cargo.seller) &&
        JSON.stringify(tx.destination) === JSON.stringify(cargo.beneficialOwner));
      expect(associated).toHaveLength(1);
      const dispatch = associated[0]!;
      expect(dispatch.bundleId).toBeDefined();
      expect(cargo.fxSettlementId).toMatch(/^fxs:/);
      shipmentBundles.add(dispatch.bundleId!);
      settlementIds.add(cargo.fxSettlementId!);
      const inputs = fxInputs.filter(tx =>
        tx.bundleId === dispatch.bundleId && tx.fxSettlementId === cargo.fxSettlementId);
      const outputs = fxOutputs.filter(tx =>
        tx.bundleId === dispatch.bundleId && tx.fxSettlementId === cargo.fxSettlementId);
      expect(inputs).toHaveLength(1);
      expect(outputs).toHaveLength(1);
      expect(inputs[0]!.currencyId).toBe(cargo.buyerPaymentCurrencyId);
      expect(outputs[0]!.currencyId).toBe(cargo.invoiceCurrencyId);
      expect(inputs[0]!.source).toEqual(cargo.beneficialOwner);
      expect(outputs[0]!.destination).toEqual(cargo.seller);
      for (const leg of [inputs[0]!, outputs[0]!]) {
        expect(Number.isFinite(leg.moneyAmount)).toBe(true);
        expect(leg.moneyAmount).toBeGreaterThan(0);
      }
    }
    expect(shipmentBundles.size).toBe(2);
    expect(settlementIds.size).toBe(2);
    expect(coveredBuyers).toEqual(new Set([
      first.buyerB.productionUnitId, additionalUnits[2]!.productionUnitId,
    ]));
    expect(new Set([...fxInputs, ...fxOutputs].map(tx => tx.currencyId)))
      .toEqual(new Set(currencies));
    const afterDispatchPool = poolStocks(departed.world);
    for (const currency of currencies) {
      const posted = fxInputs.filter(tx => tx.currencyId === currency).reduce(
        (sum, tx) => sum + tx.moneyAmount!, 0,
      ) - fxOutputs.filter(tx => tx.currencyId === currency).reduce(
        (sum, tx) => sum + tx.moneyAmount!, 0,
      );
      expect(afterDispatchPool.get(currency)! - openingPoolCash.get(currency)!)
        .toBeCloseTo(posted, 7);
    }
    assertConserved(departed.world);
    expect(tick(opening, 7, true).context.transactions).toEqual(
      departed.context.transactions,
    );

    // New routes are forbidden after departure. Already-paid independent
    // cargos must arrive once, with no later FX, tax or dispatch legs.
    const forbidden = ["FX_INPUT", "FX_OUTPUT", "IMPORT_TARIFF", "SHIPMENT_DISPATCH"];
    let previous = departed.world;
    for (const nextTick of [8, 9, 10]) {
      const result = tick(previous, nextTick, false);
      expect(result.phaseBoundaryError).toBeUndefined();
      expect(result.reconciliationErrors).toBeNull();
      expect(result.context.transactions.filter(tx => forbidden.includes(tx.type)))
        .toHaveLength(0);
      const arrivals = result.context.transactions.filter(
        tx => tx.type === "SHIPMENT_DELIVERY",
      );
      expect(arrivals).toHaveLength(nextTick === 9 ? 2 : 0);
      expect(result.world.shipments?.size ?? 0).toBe(nextTick < 9 ? 2 : 0);
      if (nextTick === 9) {
        // Match each immutable cargo ID to *its* receipt and beneficiary.
        // A duplicate receipt for one route or two wrong recipients must fail.
        const deliveryIds = new Set<string>();
        for (const cargo of cargos) {
          if (cargo.beneficialOwner.type !== "PRODUCTION_UNIT") {
            throw new Error("The test fixture must deliver to a production unit");
          }
          const receipts = arrivals.filter(tx =>
            tx.reason === "IN_TRANSIT_TO_INPUT_STOCK:" + cargo.id);
          expect(receipts).toHaveLength(1);
          const receipt = receipts[0]!;
          deliveryIds.add(receipt.transactionId);
          expect(receipt.transactionId).toBe("tx:delivery:" + cargo.id);
          expect(receipt.destination).toEqual(cargo.beneficialOwner);
          expect(receipt.sourceRegionId).toBe(cargo.originRegionId);
          expect(receipt.destinationRegionId).toBe(cargo.destinationRegionId);
          expect(receipt.goodId).toBe(IRON);
          expect(receipt.quantity).toBeCloseTo(cargo.quantity, 8);
          const buyerId = cargo.beneficialOwner.productionUnitId;
          const before = previous.productionUnits.get(buyerId)!.inputInventory.get(IRON) ?? 0;
          expect(phase2InputByTick.get(9)?.get(buyerId))
            .toBeCloseTo(before + cargo.quantity, 8);
        }
        expect(deliveryIds.size).toBe(2);
      }
      for (const currency of currencies) {
        expect(poolStocks(result.world).get(currency))
          .toBeCloseTo(afterDispatchPool.get(currency)!, 7);
      }
      assertConserved(result.world);
      previous = result.world;
    }
    expect(opening.shipments?.size ?? 0).toBe(0);
  });


  it("caps scarce issuer-owned FX output and never partially posts an exhausted route", () => {
    const f = fixture();
    const sourceCurrency = f.source.settlementCurrencyId;
    const destinationCurrency = f.destination.settlementCurrencyId;
    const eligible = [...f.world.monetaryAuthorities].flatMap(([authorityId, authority]) =>
      [...authority.fxPools].filter(([, pool]) =>
        (pool.baseCurrencyId === sourceCurrency && pool.quoteCurrencyId === destinationCurrency) ||
        (pool.quoteCurrencyId === sourceCurrency && pool.baseCurrencyId === destinationCurrency),
      ).map(([poolId, pool]) => ({ authorityId, poolId, pool })),
    );
    expect(eligible).toHaveLength(1);
    const selected = eligible[0]!;
    const floor = selected.pool.baseCurrencyId === sourceCurrency
      ? selected.pool.minOperationalReserveBase
      : selected.pool.minOperationalReserveQuote;

    // Preserve every real owner, pair, input reserve and actor wallet. Only
    // reduce the *seller-invoice* output currency in the unique issuer pool.
    const withOutputBudget = (outputBudget: number): WorldState => ({
      ...f.world,
      monetaryAuthorities: new Map([...f.world.monetaryAuthorities].map(([id, authority]) =>
        [id, id === selected.authorityId
          ? {
            ...authority,
            fxPools: new Map(authority.fxPools).set(selected.poolId, {
              ...selected.pool,
              cash: new Map(selected.pool.cash).set(sourceCurrency, floor + outputBudget),
            }),
          }
          : authority] as const,
      )),
    });

    const ordinary = run(f);
    expect(ordinary.reconciliationErrors).toBeNull();
    const ordinaryCargo = [...(ordinary.world.shipments?.values() ?? [])];
    expect(ordinaryCargo).toHaveLength(1);
    const ordinaryOutput = ordinary.context.transactions.filter(tx =>
      tx.phase === 7 && tx.type === "FX_OUTPUT");
    expect(ordinaryOutput).toHaveLength(1);
    const originallyPaidOutput = ordinaryOutput[0]!.moneyAmount!;
    expect(originallyPaidOutput).toBeGreaterThan(0);

    // A strictly smaller available pool reserve must cause a smaller
    // re-quoted, fully paid physical lot, not the original unfunded cargo.
    const scarceOpening = withOutputBudget(originallyPaidOutput / 4);
    const phase7 = [] as { before: WorldState; after: WorldState }[];
    const scarce = run({ ...f, world: scarceOpening }, (phase, before, after) => {
      if (phase === 7) phase7.push({ before, after });
    });
    expect(scarce.phaseBoundaryError).toBeUndefined();
    expect(scarce.reconciliationErrors).toBeNull();
    expect(scarce.phaseTrace).toEqual([...Array(16).keys()]);
    const scarceCargo = [...(scarce.world.shipments?.values() ?? [])];
    expect(scarceCargo).toHaveLength(1);
    expect(scarceCargo[0]!.quantity).toBeGreaterThan(0);
    expect(scarceCargo[0]!.quantity).toBeLessThan(ordinaryCargo[0]!.quantity);
    // The FX-shortened quantity must be the ONLY physical debit from the
    // actual post-Phase-4 seller. Global iron conservation and shipment
    // count alone would miss over-debiting the seller and crediting another.
    expect(phase7).toHaveLength(1);
    const shipment = scarceCargo[0]!;
    expect(shipment.seller.type).toBe("PRODUCTION_UNIT");
    expect(shipment.beneficialOwner.type).toBe("PRODUCTION_UNIT");
    if (shipment.seller.type !== "PRODUCTION_UNIT" ||
        shipment.beneficialOwner.type !== "PRODUCTION_UNIT") {
      throw new Error("M5 scarcity fixture requires two production-unit owners");
    }
    const sellerId = shipment.seller.productionUnitId;
    const buyerId = shipment.beneficialOwner.productionUnitId;
    const { before, after } = phase7[0]!;
    const sellerBefore = before.productionUnits.get(sellerId)!;
    const sellerAfter = after.productionUnits.get(sellerId)!;
    const expectedSellerIron =
      (sellerBefore.inputInventory.get(IRON) ?? 0) - shipment.quantity;
    const assertActualSellerDebit = (state: WorldState): void => {
      const current = state.productionUnits.get(sellerId)!;
      expect(current.inputInventory.get(IRON) ?? 0).toBeCloseTo(expectedSellerIron, 7);
      expect(current.outputInventory).toEqual(sellerBefore.outputInventory);
      expect(current.investmentInventory).toEqual(sellerBefore.investmentInventory);
    };
    assertActualSellerDebit(after);
    expect((sellerBefore.inputInventory.get(IRON) ?? 0) -
      (sellerAfter.inputInventory.get(IRON) ?? 0)).toBeLessThan(ordinaryCargo[0]!.quantity);
    const buyerBefore = before.productionUnits.get(buyerId)!;
    const buyerAfter = after.productionUnits.get(buyerId)!;
    const paidGross = shipment.buyerGoodsPaymentAmount + shipment.transportFeeAmount +
      shipment.tariffAmount + shipment.consumptionTaxAmount;
    expect((buyerBefore.wallet.get(destinationCurrency) ?? 0) -
      (buyerAfter.wallet.get(destinationCurrency) ?? 0)).toBeCloseTo(paidGross, 6);
    expect((sellerAfter.wallet.get(sourceCurrency) ?? 0) -
      (sellerBefore.wallet.get(sourceCurrency) ?? 0))
      .toBeCloseTo(shipment.quantity * shipment.sellerNetUnitPrice, 6);

    // Balanced counterexample: take the *ordinary* full-lot quantity from
    // the scarce seller and hide the excess in another unit's INPUT bucket.
    // The global material stock and actual paid shipment are unchanged.
    const excessDebit = ordinaryCargo[0]!.quantity - shipment.quantity;
    expect(excessDebit).toBeGreaterThan(0);
    const otherId = [...after.productionUnits.keys()].find(id =>
      id !== sellerId)!;
    expect(otherId).toBeDefined();
    const other = after.productionUnits.get(otherId)!;
    const forgedUnits = new Map(after.productionUnits);
    forgedUnits.set(sellerId, {
      ...sellerAfter, inputInventory: new Map(sellerAfter.inputInventory).set(
        IRON, (sellerAfter.inputInventory.get(IRON) ?? 0) - excessDebit),
    });
    forgedUnits.set(otherId, {
      ...other, inputInventory: new Map(other.inputInventory).set(
        IRON, (other.inputInventory.get(IRON) ?? 0) + excessDebit),
    });
    const forged = { ...after, productionUnits: forgedUnits };
    expect(totalIron(forged)).toBeCloseTo(totalIron(after), 8);
    expect(() => assertActualSellerDebit(forged)).toThrow();
    const scarceFxInput = scarce.context.transactions.filter(tx =>
      tx.phase === 7 && tx.type === "FX_INPUT");
    const scarceFxOutput = scarce.context.transactions.filter(tx =>
      tx.phase === 7 && tx.type === "FX_OUTPUT");
    expect(scarceFxInput).toHaveLength(1);
    expect(scarceFxOutput).toHaveLength(1);
    expect(scarceFxOutput[0]!.moneyAmount).toBeGreaterThan(0);
    expect(scarceFxOutput[0]!.moneyAmount).toBeLessThan(originallyPaidOutput);
    const startingPool = scarceOpening.monetaryAuthorities.get(selected.authorityId)!
      .fxPools.get(selected.poolId)!;
    expect(scarceFxOutput[0]!.currencyId).toBe(sourceCurrency);
    expect(scarceFxInput[0]!.currencyId).toBe(destinationCurrency);
    expect(scarce.context.transactions.filter(tx =>
      tx.phase === 7 && tx.type === "SHIPMENT_DISPATCH")).toHaveLength(1);
    const scarcePool = scarce.world.monetaryAuthorities.get(selected.authorityId)!
      .fxPools.get(selected.poolId)!;
    expect(scarcePool.cash.get(sourceCurrency)! - startingPool.cash.get(sourceCurrency)!)
      .toBeCloseTo(-scarceFxOutput[0]!.moneyAmount!, 7);
    expect(scarcePool.cash.get(destinationCurrency)! - startingPool.cash.get(destinationCurrency)!)
      .toBeCloseTo(scarceFxInput[0]!.moneyAmount!, 7);
    expect(scarcePool.cash.get(sourceCurrency)!).toBeGreaterThanOrEqual(floor);
    expect(totalIron(scarce.world)).toBeCloseTo(totalIron(scarceOpening), 8);
    expect(run({ ...f, world: scarceOpening }).context.transactions)
      .toEqual(scarce.context.transactions);

    // At the exact reserve floor, no invoice can be funded. Phase-4 local
    // purchases remain live, but Phase-7 must publish zero dispatch, FX,
    // import tariff or tax and must not touch any cross-border ledger owner.
    const exhaustedOpening = withOutputBudget(0);
    const exhausted = run({ ...f, world: exhaustedOpening });
    const legallyClosed = run({
      ...f, world: exhaustedOpening,
      options: { ...f.options, phase1TradeLawProvider: () => undefined },
    });
    expect(exhausted.phaseBoundaryError).toBeUndefined();
    expect(exhausted.reconciliationErrors).toBeNull();
    expect(exhausted.phaseTrace).toEqual([...Array(16).keys()]);
    expect(exhausted.context.phase4MarketAllocations).toHaveLength(2);
    // Allocations alone are intentions: prove that local Phase-4 purchases
    // still paid and transferred goods despite the exhausted FX reserve.
    const paidLocalSales = exhausted.context.transactions.filter(tx =>
      tx.phase === 4 && tx.type === "MARKET_SALE");
    expect(paidLocalSales).toHaveLength(2);
    for (const sale of paidLocalSales) {
      expect(sale.moneyAmount).toBeGreaterThan(0);
      expect(sale.quantity).toBeGreaterThan(0);
    }
    expect(paidLocalSales).toEqual(legallyClosed.context.transactions.filter(tx =>
      tx.phase === 4 && tx.type === "MARKET_SALE"));
    // The *entire* potential route journal must be absent, including invoice
    // annotations and transport charges, not merely FX/tax/dispatch legs.
    expect(exhausted.context.transactions.filter(tx =>
      tx.phase === 7 && [
        "SHIPMENT_DISPATCH", "TRADE_GOODS_SALE", "TRANSPORT_FEE",
        "FX_INPUT", "FX_OUTPUT", "IMPORT_TARIFF", "CONSUMPTION_TAX",
      ].includes(tx.type))).toHaveLength(0);
    expect(exhausted.world.shipments?.size ?? 0).toBe(0);
    expect(exhausted.world.productionUnits).toEqual(legallyClosed.world.productionUnits);
    expect(exhausted.world.states).toEqual(legallyClosed.world.states);
    expect(exhausted.world.monetaryAuthorities).toEqual(exhaustedOpening.monetaryAuthorities);
    expect(totalIron(exhausted.world)).toBeCloseTo(totalIron(exhaustedOpening), 8);
    expect(exhaustedOpening.monetaryAuthorities.get(selected.authorityId)!
      .fxPools.get(selected.poolId)!.cash.get(sourceCurrency)).toBe(floor);
    // Running either scenario must not mutate the shared caller-owned fixture.
    expect(exhaustedOpening.productionUnits).toEqual(f.world.productionUnits);
    expect(f.world.monetaryAuthorities.get(selected.authorityId)!
      .fxPools.get(selected.poolId)).toEqual(selected.pool);
    expect(run({ ...f, world: exhaustedOpening }).context.transactions)
      .toEqual(exhausted.context.transactions);
  });


  it("spends one buyer's residual demand only once across paid Phase-4 and FX Phase-7", () => {
    const f = fixture();
    const phases = new Map<number, { before: WorldState; after: WorldState }>();
    const result = run(f, (phase, before, after) => {
      if (phase === 4 || phase === 7) phases.set(phase, { before, after });
    });
    expect(result.phaseBoundaryError).toBeUndefined();
    expect(result.reconciliationErrors).toBeNull();
    expect(result.phaseTrace).toEqual([...Array(16).keys()]);
    expect([...phases.keys()].sort((a, b) => a - b)).toEqual([4, 7]);

    // Buyer B has a real local supplier (small stock) and a separately paid
    // imported remainder. Both phases must consume its actual Phase-2 BUY.
    const buyerId = f.buyerB.productionUnitId;
    const buys = result.context.productionMarketIntents!.filter(intent =>
      intent.side === "BUY" && intent.goodId === IRON &&
      intent.actor.type === "PRODUCTION_UNIT" &&
      intent.actor.productionUnitId === buyerId);
    expect(buys.length).toBeGreaterThan(0);
    const buyIds = new Set(buys.map(intent => intent.id));
    const local = result.context.phase4MarketAllocations!.filter(allocation =>
      buyIds.has(allocation.buyerIntentId));
    const foreign = (result.context.phase7CommittedLots ?? []).filter(lot =>
      buyIds.has(lot.buyerIntentId));
    expect(local.length).toBeGreaterThan(0);
    expect(foreign.length).toBeGreaterThan(0);
    const q4 = local.reduce((sum, allocation) => sum + allocation.quantity, 0);
    const q7 = foreign.reduce((sum, lot) => sum + lot.dispatchedQuantity, 0);
    expect(q4).toBeGreaterThan(0);
    expect(q7).toBeGreaterThan(0);

    const residualById = new Map(result.context.phase7MainIntents!.map(
      intent => [intent.id, intent] as const,
    ));
    const assertBuyerResidual = (residuals: ReadonlyMap<ReturnType<typeof createMarketIntentId>, number>): void => {
      for (const original of buys) {
        const localQuantity = local.filter(allocation =>
          allocation.buyerIntentId === original.id).reduce(
          (sum, allocation) => sum + allocation.quantity, 0);
        const importQuantity = foreign.filter(lot =>
          lot.buyerIntentId === original.id).reduce(
          (sum, lot) => sum + lot.dispatchedQuantity, 0);
        const remaining = residuals.get(original.id);
        expect(remaining).toBeDefined();
        expect(remaining!).toBeCloseTo(
          original.desiredQuantity - localQuantity - importQuantity, 6);
        expect(localQuantity + importQuantity)
          .toBeLessThanOrEqual(original.desiredQuantity + 1e-8);
      }
    };
    assertBuyerResidual(new Map(buys.map(intent =>
      [intent.id, residualById.get(intent.id)!.desiredQuantity] as const)));

    const buyerInput = (world: WorldState) =>
      world.productionUnits.get(buyerId)!.inputInventory.get(IRON) ?? 0;
    const buyerWallet = (world: WorldState) =>
      world.productionUnits.get(buyerId)!.wallet.get(f.destination.settlementCurrencyId) ?? 0;
    const p4 = phases.get(4)!;
    const p7 = phases.get(7)!;
    // The local fill credits only the named buyer's stock. The paid import is
    // still in transit at Phase 7: it must not be credited a second time.
    expect(buyerInput(p4.after) - buyerInput(p4.before)).toBeCloseTo(q4, 7);
    expect(buyerInput(p7.after)).toBeCloseTo(buyerInput(p7.before), 7);
    expect(buyerWallet(p4.before) - buyerWallet(p4.after)).toBeGreaterThan(0);
    expect(buyerWallet(p7.before) - buyerWallet(p7.after)).toBeCloseTo(
      foreign.reduce((sum, lot) => sum + lot.buyerTotalDebitDest, 0), 6);
    const cargos = [...(result.world.shipments?.values() ?? [])].filter(
      cargo => cargo.beneficialOwner.type === "PRODUCTION_UNIT" &&
        cargo.beneficialOwner.productionUnitId === buyerId);
    expect(cargos).toHaveLength(foreign.length);
    expect(cargos.reduce((sum, cargo) => sum + cargo.quantity, 0))
      .toBeCloseTo(q7, 7);
    expect(totalIron(result.world)).toBeCloseTo(totalIron(f.world), 8);

    // Balanced negative control: lie about the buyer's remaining demand
    // without moving any goods, money, FX reserves or shipment receipts.
    // Aggregate accounting alone would miss the replayable extra BUY.
    const forgedResidual = new Map(buys.map(intent =>
      [intent.id, residualById.get(intent.id)!.desiredQuantity] as const));
    const victim = foreign[0]!.buyerIntentId;
    forgedResidual.set(victim, forgedResidual.get(victim)! +
      foreign[0]!.dispatchedQuantity / 2);
    expect(() => assertBuyerResidual(forgedResidual)).toThrow();
    expect(f.world.productionUnits.get(buyerId)!.inputInventory)
      .toEqual(f.buyerB.inputInventory);
    expect(run(f).context.transactions).toEqual(result.context.transactions);
  });


  it("shares one directed link and issuer FX output across two autonomous destination buyers", () => {
    const f = fixture();
    // Give the source-region buyer a real destination-region wallet and
    // address. Both distinct production units now seek the same imported iron
    // against ONE source seller, directed link and finite issuer-owned FX pool.
    const buyerTwo: ProductionUnitState = {
      ...f.buyerA,
      seed: { ...f.buyerA.seed, regionKey: f.destination.seed.key },
      wallet: new Map([[f.destination.settlementCurrencyId, 1_000_000]]),
    };
    const opening: WorldState = {
      ...f.world,
      // Both allocations remain paid cargo for two full ticks before Phase-1 arrival.
      transportLinks: new Map([[f.link.linkId, { ...f.link, travelTicks: 2 }]]),
      productionUnits: new Map(f.world.productionUnits).set(
        buyerTwo.productionUnitId, buyerTwo,
      ),
    };
    const tick = (world: WorldState, factor: number) => run({
      ...f, world,
      options: {
        ...f.options,
        infrastructureFactors: new Map([[f.link.linkId, factor]]),
      },
    });
    const full = tick(opening, 1);
    expect(full.phaseBoundaryError).toBeUndefined();
    expect(full.reconciliationErrors).toBeNull();
    const fullCargos = [...(full.world.shipments?.values() ?? [])];
    // Positive control: this is real competition between TWO paid actor
    // purchases. A single-buyer fixture cannot prove shared allocation.
    expect(fullCargos).toHaveLength(2);
    expect(new Set(fullCargos.map(cargo => cargo.transportLinkId)))
      .toEqual(new Set([f.link.linkId]));
    const buyers = new Set(fullCargos.map(cargo =>
      cargo.beneficialOwner.type === "PRODUCTION_UNIT"
        ? cargo.beneficialOwner.productionUnitId : "",
    ));
    expect(buyers).toEqual(new Set([
      f.buyerB.productionUnitId, buyerTwo.productionUnitId,
    ]));
    const fullFxOutput = full.context.transactions.filter(tx =>
      tx.phase === 7 && tx.type === "FX_OUTPUT").reduce(
      (sum, tx) => sum + tx.moneyAmount!, 0,
    );
    expect(fullFxOutput).toBeGreaterThan(0);
    const weight = opening.definitionRegistry.goods[IRON]!.cargoWeightPerUnit;
    const fullLinkUse = fullCargos.reduce(
      (sum, cargo) => sum + cargoCapacityUse(cargo.quantity, weight), 0,
    );
    const nominalCapacity = effectiveTransportLinkCapacity(f.link, 1);
    expect(fullLinkUse).toBeGreaterThan(0);
    expect(fullLinkUse).toBeLessThanOrEqual(
      nominalCapacity + opening.simulationConfig.numeric.quantityEpsilon!,
    );

    // Isolate physical capacity from FX scarcity, with positive routine loss.
    // Two simultaneous buyers must share the GROSS weight ceiling; surviving
    // cargo alone understates the capacity consumed by their paid invoices.
    const lossyOpening: WorldState = {
      ...opening,
      transportLinks: new Map([[f.link.linkId, {
        ...opening.transportLinks.get(f.link.linkId)!,
        seed: { ...f.link.seed, routinePhysicalLossRate: 0.25 },
      }]]),
    };
    const lossCap = fullLinkUse * 0.75;
    const lossFactor = lossCap / nominalCapacity;
    let lossBoundary: { before: WorldState; after: WorldState } | undefined;
    const lossy = run({
      ...f, world: lossyOpening,
      options: { ...f.options,
        infrastructureFactors: new Map([[f.link.linkId, lossFactor]]) },
    }, (phase, before, after) => {
      if (phase === 7) lossBoundary = { before, after };
    });
    expect(lossy.phaseBoundaryError).toBeUndefined();
    expect(lossy.reconciliationErrors).toBeNull();
    expect(lossy.phaseTrace).toEqual([...Array(16).keys()]);
    const lossyCargos = [...(lossy.world.shipments?.values() ?? [])];
    expect(lossyCargos).toHaveLength(2);
    expect(new Set(lossyCargos.map(cargo =>
      cargo.beneficialOwner.type === "PRODUCTION_UNIT"
        ? cargo.beneficialOwner.productionUnitId : "",
    ))).toEqual(buyers);
    expect(lossyCargos.every(cargo => cargo.transportLinkId === f.link.linkId &&
      cargo.goodId === IRON && cargo.quantity > 0 &&
      cargo.fxSettlementId !== undefined)).toBe(true);
    const invoices = lossy.context.transactions.filter(tx =>
      tx.phase === 7 && tx.type === "TRADE_GOODS_SALE");
    expect(invoices).toHaveLength(2);
    const gross = invoices.reduce((sum, invoice) => {
      expect(invoice.goodId).toBe(IRON);
      expect(invoice.quantity).toBeGreaterThan(0);
      expect(invoice.moneyAmount).toBeGreaterThan(0);
      return sum + invoice.quantity!;
    }, 0);
    const lost = lossy.context.transactions.filter(tx =>
      tx.phase === 7 && tx.type === "GOODS_TRANSPORT_LOSS")
      .reduce((sum, tx) => {
        expect(tx.goodId).toBe(IRON);
        return sum + tx.quantity!;
      }, 0);
    const surviving = lossyCargos.reduce((sum, cargo) => sum + cargo.quantity, 0);
    const assertGrossCap = (survivingQuantity: number, lostQuantity: number) =>
      expect((survivingQuantity + lostQuantity) * weight).toBeLessThanOrEqual(
        lossCap + opening.simulationConfig.numeric.quantityEpsilon!,
      );
    expect(lost).toBeGreaterThan(0);
    expect(lost).toBeCloseTo(gross * 0.25, 8);
    expect(surviving + lost).toBeCloseTo(gross, 8);
    assertGrossCap(surviving, lost);
    // A forged oversubscription can fit when inspecting surviving cargo
    // alone; the exact same gross-cap oracle must reject it.
    const forgedGross = lossCap / weight * 1.1;
    expect(forgedGross * 0.75 * weight).toBeLessThan(lossCap);
    expect(() => assertGrossCap(forgedGross * 0.75, forgedGross * 0.25)).toThrow();
    expect(lossBoundary).toBeDefined();
    const sellerIron = (world: WorldState) =>
      world.productionUnits.get(f.sellerA.productionUnitId)!.inputInventory.get(IRON) ?? 0;
    expect(sellerIron(lossBoundary!.before) - sellerIron(lossBoundary!.after))
      .toBeCloseTo(gross, 8);
    expect(totalIron(lossBoundary!.before) - totalIron(lossBoundary!.after))
      .toBeCloseTo(lost, 8);
    expect(lossy.context.transactions.filter(tx =>
      tx.phase === 7 && tx.type === "FX_OUTPUT")).toHaveLength(2);

    // Bind BOTH resources below the actual full-run usage. No guessed trade
    // volumes, magic extra cash or separate per-buyer "link capacity".
    const constrainedCapacity = fullLinkUse * 0.75;
    const factor = constrainedCapacity / nominalCapacity;
    const fxBudget = fullFxOutput * 0.75;
    expect(factor).toBeGreaterThan(0);
    expect(factor).toBeLessThan(1);
    const sourceCurrency = f.source.settlementCurrencyId;
    const destCurrency = f.destination.settlementCurrencyId;
    const candidates = [...opening.monetaryAuthorities].flatMap(([authorityId, authority]) =>
      [...authority.fxPools].filter(([, pool]) =>
        (pool.baseCurrencyId === sourceCurrency && pool.quoteCurrencyId === destCurrency) ||
        (pool.quoteCurrencyId === sourceCurrency && pool.baseCurrencyId === destCurrency),
      ).map(([pairId, pool]) => ({ authorityId, pairId, pool })),
    );
    expect(candidates).toHaveLength(1);
    const selected = candidates[0]!;
    const reserveFloor = selected.pool.baseCurrencyId === sourceCurrency
      ? selected.pool.minOperationalReserveBase
      : selected.pool.minOperationalReserveQuote;
    const limitedOpening: WorldState = {
      ...opening,
      monetaryAuthorities: new Map([...opening.monetaryAuthorities].map(([id, authority]) =>
        [id, id === selected.authorityId ? {
          ...authority,
          fxPools: new Map(authority.fxPools).set(selected.pairId, {
            ...selected.pool,
            cash: new Map(selected.pool.cash).set(sourceCurrency, reserveFloor + fxBudget),
          }),
        } : authority] as const,
      )),
    };
    const limited = tick(limitedOpening, factor);
    expect(limited.phaseBoundaryError).toBeUndefined();
    expect(limited.reconciliationErrors).toBeNull();
    expect(limited.phaseTrace).toEqual([...Array(16).keys()]);
    const paidCargos = [...(limited.world.shipments?.values() ?? [])];
    // The constrained dispatch itself must contain real, positive cargo for
    // BOTH buyers. The unconstrained control alone cannot prove this later
    // two-buyer transit/delivery lifecycle covers both beneficial owners.
    const assertBothPaidBuyers = (cargos: typeof paidCargos): void => {
      expect(cargos).toHaveLength(2);
      expect(cargos.every(cargo =>
        cargo.beneficialOwner.type === "PRODUCTION_UNIT" &&
        cargo.quantity > 0)).toBe(true);
      expect(new Set(cargos.map(cargo =>
        cargo.beneficialOwner.type === "PRODUCTION_UNIT"
          ? cargo.beneficialOwner.productionUnitId : "",
      ))).toEqual(new Set([
        f.buyerB.productionUnitId, buyerTwo.productionUnitId,
      ]));
    };
    assertBothPaidBuyers(paidCargos);
    // Negative control: a repeated owner must never masquerade as two buyers.
    expect(() => assertBothPaidBuyers([paidCargos[0]!, paidCargos[0]!])).toThrow();
    expect(paidCargos.every(cargo =>
      cargo.transportLinkId === f.link.linkId && cargo.quantity > 0)).toBe(true);
    const epsilon = opening.simulationConfig.numeric.quantityEpsilon!;
    const assertSharedCapacity = (cargos: typeof fullCargos): void => {
      const used = cargos.reduce(
        (sum, cargo) => sum + cargoCapacityUse(cargo.quantity, weight), 0,
      );
      expect(used).toBeLessThanOrEqual(
        effectiveTransportLinkCapacity(f.link, factor) + epsilon,
      );
    };
    assertSharedCapacity(paidCargos);
    // Negative control: both original, individually legitimate paid shipments
    // violate the now-shared directed-link budget when taken together.
    expect(() => assertSharedCapacity(fullCargos)).toThrow();
    const actualFxOutput = limited.context.transactions.filter(tx =>
      tx.phase === 7 && tx.type === "FX_OUTPUT").reduce(
      (sum, tx) => sum + tx.moneyAmount!, 0,
    );
    const moneyEpsilon = opening.simulationConfig.numeric.moneyEpsilon!;
    const assertFxBudget = (paid: number): void =>
      expect(paid).toBeLessThanOrEqual(fxBudget + moneyEpsilon);
    expect(actualFxOutput).toBeGreaterThan(0);
    assertFxBudget(actualFxOutput);
    expect(() => assertFxBudget(fullFxOutput)).toThrow();
    const endingPool = limited.world.monetaryAuthorities.get(selected.authorityId)!
      .fxPools.get(selected.pairId)!;
    expect(endingPool.cash.get(sourceCurrency)!).toBeGreaterThanOrEqual(
      reserveFloor - moneyEpsilon,
    );
    const totalDispatched = paidCargos.reduce((sum, cargo) => sum + cargo.quantity, 0);
    expect(limited.world.productionUnits.get(f.sellerA.productionUnitId)!
      .inputInventory.get(IRON)).toBeCloseTo(500 - totalDispatched, 8);
    expect(totalIron(limited.world)).toBeCloseTo(totalIron(limitedOpening), 8);
    expect(limited.context.transactions.filter(tx =>
      tx.phase === 4 && tx.type === "MARKET_SALE").length).toBeGreaterThan(0);

    // Registry iteration must not allocate link or pool budgets in a different
    // order. No input map is mutated by either execution.
    const shuffled: WorldState = {
      ...limitedOpening,
      regions: new Map([...limitedOpening.regions].reverse()),
      productionUnits: new Map([...limitedOpening.productionUnits].reverse()),
      markets: new Map([...limitedOpening.markets].reverse()),
      monetaryAuthorities: new Map([...limitedOpening.monetaryAuthorities].reverse()),
    };
    const replay = tick(shuffled, factor);
    expect(replay.phaseBoundaryError).toBeUndefined();
    expect(replay.reconciliationErrors).toBeNull();
    expect(replay.context.transactions).toEqual(limited.context.transactions);
    expect(replay.world.shipments).toEqual(limited.world.shipments);
    expect(opening.productionUnits.get(f.sellerA.productionUnitId)!
      .inputInventory.get(IRON)).toBe(500);
    expect(limitedOpening.monetaryAuthorities.get(selected.authorityId)!
      .fxPools.get(selected.pairId)!.cash.get(sourceCurrency))
      .toBe(reserveFloor + fxBudget);

    // The constrained shared budget must remain settled when both buyers'
    // in-transit goods face a later closed border, zero new-link capacity,
    // and a changed tariff. Delivery is a physical owner credit, not a sale.
    expect(paidCargos.every(cargo =>
      cargo.departureTick === 7 && cargo.arrivalTick === 9 &&
      cargo.status === "IN_TRANSIT")).toBe(true);
    const deliveredByBuyer = new Map<string, number>();
    for (const cargo of paidCargos) {
      expect(cargo.beneficialOwner.type).toBe("PRODUCTION_UNIT");
      if (cargo.beneficialOwner.type !== "PRODUCTION_UNIT") {
        throw new Error("M5 fixture requires production-unit ownership");
      }
      const owner = cargo.beneficialOwner.productionUnitId;
      deliveredByBuyer.set(owner, (deliveredByBuyer.get(owner) ?? 0) + cargo.quantity);
    }
    const observeStocks = new Map<number, ReadonlyMap<string, number>>();
    const observeHouseholds: PhaseHandler = (world, context, pending) => {
      if (context.phase === 2) {
        observeStocks.set(context.tick, new Map([...deliveredByBuyer.keys()].map(
          id => [id, world.productionUnits.get(id as typeof f.buyerB.productionUnitId)!
            .inputInventory.get(IRON) ?? 0] as const,
        )));
      }
      return households(world, context, pending);
    };
    const laterOptions: M5AutonomousRegionalTradeOptions = {
      ...f.options,
      phase1TradeLawProvider: () => undefined,
      phase1TariffLawProvider: () => 0.9,
      infrastructureFactors: new Map([[f.link.linkId, 0]]),
    };
    const advance = (world: WorldState, tickNumber: number) =>
      executeM5AutonomousRegionalTradeTick(
        world, tickNumber, observeHouseholds, (_phase, current) => current,
        laterOptions,
      );
    const prohibitNewSettlement = (journal: typeof limited.context.transactions): void => {
      expect(journal.filter(tx => [
        "FX_INPUT", "FX_OUTPUT", "IMPORT_TARIFF", "SHIPMENT_DISPATCH",
      ].includes(tx.type))).toHaveLength(0);
    };
    const assertFrozenPool = (world: WorldState): void => {
      expect(world.monetaryAuthorities.get(selected.authorityId)!
        .fxPools.get(selected.pairId)!.cash).toEqual(endingPool.cash);
    };
    const enRoute = advance(limited.world, 8);
    expect(enRoute.phaseBoundaryError).toBeUndefined();
    expect(enRoute.reconciliationErrors).toBeNull();
    prohibitNewSettlement(enRoute.context.transactions);
    expect([...enRoute.world.shipments!.keys()].sort())
      .toEqual([...limited.world.shipments!.keys()].sort());
    expect(enRoute.context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY"))
      .toHaveLength(0);
    assertFrozenPool(enRoute.world);
    expect(totalIron(enRoute.world)).toBeCloseTo(totalIron(limitedOpening), 8);

    const arrived = advance(enRoute.world, 9);
    expect(arrived.phaseBoundaryError).toBeUndefined();
    expect(arrived.reconciliationErrors).toBeNull();
    prohibitNewSettlement(arrived.context.transactions);
    for (const cargo of paidCargos) expect(arrived.world.shipments?.has(cargo.id)).toBe(false);
    const deliveries = arrived.context.transactions.filter(
      tx => tx.type === "SHIPMENT_DELIVERY",
    );
    const assertExactlyOnce = (journal: typeof deliveries): void => {
      expect(journal).toHaveLength(paidCargos.length);
      expect(journal.reduce((sum, tx) => sum + (tx.quantity ?? 0), 0))
        .toBeCloseTo(totalDispatched, 8);
    };
    assertExactlyOnce(deliveries);
    expect(deliveries.every(tx => tx.tick === 9 && tx.phase === 1 &&
      tx.moneyAmount === undefined)).toBe(true);
    // Negative control: an otherwise plausible duplicate arrival must fail.
    expect(() => assertExactlyOnce([...deliveries, deliveries[0]!])).toThrow();
    for (const [owner, quantity] of deliveredByBuyer) {
      const previous = enRoute.world.productionUnits.get(
        owner as typeof f.buyerB.productionUnitId,
      )!.inputInventory.get(IRON) ?? 0;
      expect(observeStocks.get(9)!.get(owner)).toBeCloseTo(previous + quantity, 7);
    }
    assertFrozenPool(arrived.world);
    expect(totalIron(arrived.world)).toBeCloseTo(totalIron(limitedOpening), 8);

    const afterArrival = advance(arrived.world, 10);
    expect(afterArrival.phaseBoundaryError).toBeUndefined();
    expect(afterArrival.reconciliationErrors).toBeNull();
    prohibitNewSettlement(afterArrival.context.transactions);
    expect(afterArrival.context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY"))
      .toHaveLength(0);
    for (const cargo of paidCargos) expect(afterArrival.world.shipments?.has(cargo.id)).toBe(false);
    assertFrozenPool(afterArrival.world);
    expect(totalIron(afterArrival.world)).toBeCloseTo(totalIron(limitedOpening), 8);
  });

  it("settles cross-State shared tender without reserving an FX pool", () => {
    const f = fixture();
    const currency = f.source.settlementCurrencyId;
    const betaId = f.destination.controllerStateId!;
    const beta = f.world.states.get(betaId)!;
    const alphaAuthorityId = f.world.currencies.get(currency)!.issuerAuthorityId!;
    const authority = f.world.monetaryAuthorities.get(alphaAuthorityId)!;
    const dest = {
      ...f.destination,
      settlementCurrencyId: currency,
      seed: {
        ...f.destination.seed,
        settlementCurrencyKey: f.source.seed.settlementCurrencyKey,
      },
    };
    // Two sovereign controllers retain their own tax receipts while sharing
    // one legal tender and its policy authority. This is not an intra-State route.
    expect(betaId).not.toBe(f.source.controllerStateId);
    const betaInUnion = {
      ...beta,
      effectiveCurrencyId: currency,
      memberAuthorityId: alphaAuthorityId,
      seed: {
        ...beta.seed,
        effectiveCurrencyRegime: {
          currencyKey: f.source.seed.settlementCurrencyKey,
          regimeType: "MONETARY_UNION" as const,
          policyAuthorityKey: authority.seed.key,
        },
      },
    };
    const redirectWallet = (unit: ProductionUnitState): ProductionUnitState => ({
      ...unit,
      wallet: new Map([[currency, unit.wallet.get(f.destination.settlementCurrencyId) ?? 0]]),
    });
    const world: WorldState = {
      ...f.world,
      regions: new Map(f.world.regions).set(dest.regionId, dest),
      states: new Map(f.world.states).set(betaId, betaInUnion),
      productionUnits: new Map(f.world.productionUnits)
        .set(f.buyerB.productionUnitId, redirectWallet(f.buyerB))
        .set(f.sellerB.productionUnitId, redirectWallet(f.sellerB)),
      monetaryAuthorities: new Map(f.world.monetaryAuthorities).set(
        alphaAuthorityId, {
          ...authority,
          memberStateIds: [...new Set([...authority.memberStateIds, betaId])],
        },
      ),
    };
    let phase7States: { before: WorldState; after: WorldState } | undefined;
    const result = run({ ...f, world, destination: dest }, (phase, before, after) => {
      if (phase === 7) phase7States = { before, after };
    });
    expect(result.phaseBoundaryError).toBeUndefined();
    expect(result.reconciliationErrors).toBeNull();
    const cargos = [...(result.world.shipments?.values() ?? [])];
    expect(cargos).toHaveLength(1);
    const cargo = cargos[0]!;
    expect(cargo.originRegionId).toBe(f.source.regionId);
    expect(cargo.destinationRegionId).toBe(dest.regionId);
    expect(cargo.quantity).toBeGreaterThan(0);
    expect(cargo.invoiceCurrencyId).toBe(currency);
    expect(cargo.buyerPaymentCurrencyId).toBe(currency);
    expect(cargo.fxSettlementId).toBeUndefined();
    expect(cargo.tariffAmount).toBeGreaterThan(0);
    expect(cargo.beneficialOwner).toEqual({
      type: "PRODUCTION_UNIT", productionUnitId: f.buyerB.productionUnitId,
    });
    const journal = result.context.transactions;
    const assertNoFx = (transactions: typeof journal): void => {
      expect(transactions.filter(tx =>
        tx.type === "FX_INPUT" || tx.type === "FX_OUTPUT")).toHaveLength(0);
    };
    assertNoFx(journal);
    // A forged FX leg must be caught even if the cargo itself looks valid.
    expect(() => assertNoFx([
      ...journal, { ...journal.find(tx => tx.type === "SHIPMENT_DISPATCH")!,
        type: "FX_INPUT" },
    ])).toThrow();
    expect(result.context.phase7FxReservations ?? []).toHaveLength(0);
    expect(journal.some(tx => tx.type === "SHIPMENT_DISPATCH")).toBe(true);
    expect(journal.filter(tx => tx.type === "IMPORT_TARIFF")).toHaveLength(1);
    // A monetary union does not merge its sovereign treasuries. The importer
    // receives BOTH Phase-7 tax legs, while the exporter receives neither.
    // Use Phase-7 boundaries to exclude unrelated Phase-4 local tax receipts.
    expect(phase7States).toBeDefined();
    const exporterId = f.source.controllerStateId!;
    const importerId = dest.controllerStateId!;
    const treasuryCash = (state: WorldState, owner: typeof importerId) =>
      state.states.get(owner)!.treasury.get(currency) ?? 0;
    const fiscalReceipts = journal.filter(tx => tx.phase === 7 &&
      (tx.type === "IMPORT_TARIFF" || tx.type === "CONSUMPTION_TAX"));
    expect(fiscalReceipts).toHaveLength(2);
    expect(fiscalReceipts.every(tx => tx.currencyId === currency &&
      tx.moneyAmount !== undefined && tx.moneyAmount > 0)).toBe(true);
    // The canonical border link also assigns its transport fee to Beta's
    // treasury. Tax-only accounting would mistake that legitimate fee for an
    // unexplained credit: reconcile ALL actual Phase-7 public receipts.
    expect(world.transportLinks.get(f.link.linkId)!.feeReceiver)
      .toEqual({ type: "STATE", stateId: importerId });
    const transportReceipts = journal.filter(tx =>
      tx.phase === 7 && tx.type === "TRANSPORT_FEE");
    expect(transportReceipts).toHaveLength(1);
    expect(transportReceipts[0]!.currencyId).toBe(currency);
    expect(transportReceipts[0]!.moneyAmount).toBeGreaterThan(0);
    const creditedAmount = [...fiscalReceipts, ...transportReceipts]
      .reduce((sum, tx) => sum + tx.moneyAmount!, 0);
    const moneyEpsilon = world.simulationConfig.numeric.moneyEpsilon!;
    const assertMoneyDelta = (actual: number, expected: number, owner: string): void => {
      const mismatch = actual - expected;
      if (!Number.isFinite(mismatch) || Math.abs(mismatch) > moneyEpsilon) {
        throw new Error("MONETARY_UNION_TAX_OWNER_MISMATCH " + owner +
          ": actual=" + actual + ", expected=" + expected);
      }
    };
    const assertSovereignTaxOwner = (after: WorldState): void => {
      assertMoneyDelta(treasuryCash(after, importerId) -
        treasuryCash(phase7States!.before, importerId), creditedAmount, "importer");
      assertMoneyDelta(treasuryCash(after, exporterId) -
        treasuryCash(phase7States!.before, exporterId), 0, "exporter");
    };
    assertSovereignTaxOwner(phase7States!.after);
    // Balanced fraud: shift an actual fiscal credit from importer to exporter.
    // Total currency is unchanged; only the sovereign-owner oracle catches it.
    const shift = fiscalReceipts[0]!.moneyAmount! / 2;
    const importState = phase7States!.after.states.get(importerId)!;
    const exportState = phase7States!.after.states.get(exporterId)!;
    const forged: WorldState = {
      ...phase7States!.after,
      states: new Map(phase7States!.after.states)
        .set(importerId, { ...importState, treasury: new Map(importState.treasury)
          .set(currency, treasuryCash(phase7States!.after, importerId) - shift) })
        .set(exporterId, { ...exportState, treasury: new Map(exportState.treasury)
          .set(currency, treasuryCash(phase7States!.after, exporterId) + shift) }),
    };
    expect(treasuryCash(forged, importerId) + treasuryCash(forged, exporterId))
      .toBeCloseTo(treasuryCash(phase7States!.after, importerId) +
        treasuryCash(phase7States!.after, exporterId), 8);
    expect(() => assertSovereignTaxOwner(forged)).toThrow(/MONETARY_UNION_TAX_OWNER_MISMATCH/);
    expect(result.world.monetaryAuthorities).toEqual(world.monetaryAuthorities);
    expect(totalIron(result.world)).toBeCloseTo(totalIron(world), 8);
    // Different registries must not change a same-currency route's payment order.
    const replay = run({ ...f, world: {
      ...world,
      states: new Map([...world.states].reverse()),
      productionUnits: new Map([...world.productionUnits].reverse()),
      regions: new Map([...world.regions].reverse()),
    }, destination: dest });
    expect(replay.phaseBoundaryError).toBeUndefined();
    expect(replay.reconciliationErrors).toBeNull();
    expect(replay.context.transactions).toEqual(journal);
    expect(replay.world.shipments).toEqual(result.world.shipments);

    // The first sovereign trade is already paid. Closing this border must not
    // revoke the buyer's property or make a shared-currency delivery taxable
    // again; Phase 1 is the only legal arrival/ownership transition.
    expect(cargo.arrivalTick).toBeGreaterThan(7);
    expect(cargo.arrivalTick).toBeLessThanOrEqual(12);
    const closedOptions: M5AutonomousRegionalTradeOptions = {
      ...f.options,
      phase1TradeLawProvider: () => undefined,
      phase1TariffLawProvider: () => 0.9,
      infrastructureFactors: new Map([[f.link.linkId, 0]]),
    };
    const reverseRegistries = (w: WorldState): WorldState => ({
      ...w,
      regions: new Map([...w.regions].reverse()),
      states: new Map([...w.states].reverse()),
      productionUnits: new Map([...w.productionUnits].reverse()),
      monetaryAuthorities: new Map([...w.monetaryAuthorities].reverse()),
      ...(w.shipments ? { shipments: new Map([...w.shipments].reverse()) } : {}),
    });
    const stock = (w: WorldState, id: typeof f.buyerB.productionUnitId) =>
      w.productionUnits.get(id)!.inputInventory.get(IRON) ?? 0;
    const assertPhase1Owner = (before: WorldState, after: WorldState, due: boolean): void => {
      expect(stock(after, f.buyerB.productionUnitId) -
        stock(before, f.buyerB.productionUnitId))
        .toBeCloseTo(due ? cargo.quantity : 0, 7);
      expect(stock(after, f.buyerA.productionUnitId) -
        stock(before, f.buyerA.productionUnitId)).toBeCloseTo(0, 7);
    };
    let normalWorld = result.world;
    let shuffledWorld = reverseRegistries(replay.world);
    let delivered = 0;
    for (let nextTick = 8; nextTick <= cargo.arrivalTick + 1; nextTick++) {
      let beforeArrival: WorldState | undefined;
      let afterArrival: WorldState | undefined;
      let replayBeforeArrival: WorldState | undefined;
      let replayAfterArrival: WorldState | undefined;
      const actual = executeM5AutonomousRegionalTradeTick(
        normalWorld, nextTick, households, (_phase, current) => current,
        closedOptions, (phase, before, after) => {
          if (phase === 1) {
            beforeArrival = before;
            afterArrival = after;
          }
        },
      );
      const orderedReplay = executeM5AutonomousRegionalTradeTick(
        shuffledWorld, nextTick, households, (_phase, current) => current,
        closedOptions, (phase, before, after) => {
          if (phase === 1) {
            replayBeforeArrival = before;
            replayAfterArrival = after;
          }
        },
      );
      for (const step of [actual, orderedReplay]) {
        expect(step.phaseTrace).toEqual([...Array(16).keys()]);
        expect(step.phaseBoundaryError).toBeUndefined();
        expect(step.reconciliationErrors).toBeNull();
        expect(step.context.phase7FxReservations ?? []).toHaveLength(0);
        expect(step.context.transactions.filter(tx =>
          tx.phase === 7 && [
            "SHIPMENT_DISPATCH", "FX_INPUT", "FX_OUTPUT",
            "IMPORT_TARIFF", "TRANSPORT_FEE", "CONSUMPTION_TAX",
          ].includes(tx.type))).toHaveLength(0);
      }
      expect(actual.context.transactions).toEqual(orderedReplay.context.transactions);
      expect(actual.world.shipments).toEqual(orderedReplay.world.shipments);
      expect(beforeArrival).toBeDefined();
      expect(afterArrival).toBeDefined();
      expect(replayBeforeArrival).toBeDefined();
      expect(replayAfterArrival).toBeDefined();
      // Cargo movement cannot charge either sovereign or touch issuer FX cash.
      for (const sovereign of [exporterId, importerId]) {
        expect(treasuryCash(afterArrival!, sovereign))
          .toBe(treasuryCash(beforeArrival!, sovereign));
      }
      expect(afterArrival!.monetaryAuthorities).toEqual(beforeArrival!.monetaryAuthorities);
      expect(totalIron(afterArrival!)).toBeCloseTo(totalIron(beforeArrival!), 8);
      const isDue = nextTick === cargo.arrivalTick;
      const receipts = actual.context.transactions.filter(tx =>
        tx.phase === 1 && tx.type === "SHIPMENT_DELIVERY");
      expect(receipts).toHaveLength(isDue ? 1 : 0);
      assertPhase1Owner(beforeArrival!, afterArrival!, isDue);
      // The shuffled-registry execution needs its OWN paid-owner oracle.
      // Equal journals and shipments alone cannot detect a wrong INPUT credit.
      assertPhase1Owner(replayBeforeArrival!, replayAfterArrival!, isDue);
      for (const buyerId of [f.buyerB.productionUnitId, f.buyerA.productionUnitId]) {
        expect(stock(replayBeforeArrival!, buyerId))
          .toBeCloseTo(stock(beforeArrival!, buyerId), 7);
        expect(stock(replayAfterArrival!, buyerId))
          .toBeCloseTo(stock(afterArrival!, buyerId), 7);
        // The full tick must not redistribute ownership after Phase 1 either.
        expect(stock(orderedReplay.world, buyerId))
          .toBeCloseTo(stock(actual.world, buyerId), 7);
      }
      if (isDue) {
        delivered++;
        expect(receipts[0]!.quantity).toBeCloseTo(cargo.quantity, 7);
        expect(receipts[0]!.moneyAmount).toBeUndefined();
        expect(receipts[0]!.destination).toEqual(cargo.beneficialOwner);
        // Negative control: conserve aggregate iron while stealing the
        // already-paid arrival from Beta's buyer into Alpha's other wallet.
        const transfer = cargo.quantity / 2;
        const paidBuyer = afterArrival!.productionUnits.get(f.buyerB.productionUnitId)!;
        const wrongBuyer = afterArrival!.productionUnits.get(f.buyerA.productionUnitId)!;
        const forged: WorldState = {
          ...afterArrival!,
          productionUnits: new Map(afterArrival!.productionUnits)
            .set(f.buyerB.productionUnitId, {
              ...paidBuyer, inputInventory: new Map(paidBuyer.inputInventory)
                .set(IRON, stock(afterArrival!, f.buyerB.productionUnitId) - transfer),
            })
            .set(f.buyerA.productionUnitId, {
              ...wrongBuyer, inputInventory: new Map(wrongBuyer.inputInventory)
                .set(IRON, stock(afterArrival!, f.buyerA.productionUnitId) + transfer),
            }),
        };
        expect(totalIron(forged)).toBeCloseTo(totalIron(afterArrival!), 8);
        expect(() => assertPhase1Owner(beforeArrival!, forged, true)).toThrow();
      }
      expect(actual.world.shipments?.has(cargo.id) ?? false).toBe(!isDue && nextTick < cargo.arrivalTick);
      normalWorld = actual.world;
      shuffledWorld = reverseRegistries(orderedReplay.world);
    }
    expect(delivered).toBe(1);
  });

});
