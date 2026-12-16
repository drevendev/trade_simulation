import { describe, expect, it } from "vitest";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { GoodId } from "../domain/id";
import type { PhaseHandler } from "./tickOrchestrator";
import type { PhaseWorldTransition } from "./statefulTickOrchestrator";
import type { M4ClosedEconomyOptions } from "./m4ClosedEconomyOrchestrator";
import {
  executeM5AutonomousRegionalTradeTick, type M5AutonomousRegionalTradeOptions,
} from "./m5AutonomousRegionalTradeTick";
import {
  applyJurisdictionTransitionsAtPhase1, resolveEffectiveJurisdictionAtPhase1,
} from "./phase1JurisdictionTransition";
import {
  buildInitialWorld, type WorldState, type ProductionUnitState, type RegionState,
} from "./worldState";

const IRON = "good:iron" as GoodId;

// Same funded two-market fixture pattern as m5AutonomousRegionalTradeTick.test.ts.
// Kept local so the regression needs no production export or dependency on another suite.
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

const handler: PhaseHandler = (world, context) => {
  if (context.phase === 1) return {
    ...context,
    effectiveJurisdictionByRegion: resolveEffectiveJurisdictionAtPhase1(world, context.tick),
  };
  return context.phase === 2 ? { ...context, householdMarketIntents: [] } : context;
};
const transition: PhaseWorldTransition = (phase, world, context) =>
  phase === 1 ? applyJurisdictionTransitionsAtPhase1(world, context.tick) : world;

describe("M5 autonomous paid FX cargo across due destination jurisdiction activation", () => {
  it("publishes the due controller and physical-only delivery together before Phase 2", () => {
    const f = fixture();
    const previous = f.destination.controllerStateId;
    const next = f.source.controllerStateId;
    if (previous === null || next === null || previous === next) {
      throw new Error("fixture requires distinct controlled markets");
    }
    const opening: WorldState = {
      ...f.world,
      transportLinks: new Map([[f.link.linkId, { ...f.link, travelTicks: 2 }]]),
    };
    const queued: WorldState = {
      ...opening,
      pendingTransitions: { ...opening.pendingTransitions, jurisdictionChanges: [
        { regionId: f.destination.regionId, nextControllerStateId: next, activateTick: 9 },
      ] },
    };
    const openingSnapshot = structuredClone(opening);
    const queuedSnapshot = structuredClone(queued);
    const run = (world: WorldState, tick: number, options = f.options,
      observer?: Parameters<typeof executeM5AutonomousRegionalTradeTick>[5]) => {
      const result = executeM5AutonomousRegionalTradeTick(
        world, tick, handler, transition, options, observer,
      );
      expect(result.phaseBoundaryError).toBeUndefined();
      expect(result.reconciliationErrors).toBeNull();
      expect(result.phaseTrace).toEqual([...Array(16).keys()]);
      return result;
    };
    const controlDispatch = run(opening, 7);
    const departed = run(queued, 7);
    const cargo = [...(departed.world.shipments?.values() ?? [])];
    expect(cargo).toHaveLength(1);
    const shipment = cargo[0]!;
    expect(shipment).toMatchObject({
      departureTick: 7, arrivalTick: 9, status: "IN_TRANSIT",
      beneficialOwner: { type: "PRODUCTION_UNIT", productionUnitId: f.buyerB.productionUnitId },
      destinationInventoryBucket: "INPUT",
    });
    expect(shipment.quantity).toBeGreaterThan(0);
    expect(shipment.tariffAmount).toBeGreaterThan(0);
    expect(shipment.invoiceCurrencyId).not.toBe(shipment.buyerPaymentCurrencyId);
    expect(departed.world.shipments).toEqual(controlDispatch.world.shipments);
    expect(departed.context.transactions).toEqual(controlDispatch.context.transactions);
    for (const type of ["FX_INPUT", "FX_OUTPUT", "IMPORT_TARIFF", "SHIPMENT_DISPATCH"]) {
      expect(departed.context.transactions.filter(tx => tx.phase === 7 && tx.type === type))
        .toHaveLength(1);
    }
    // A leg's presence alone does not establish a paid currency conversion.
    for (const type of ["FX_INPUT", "FX_OUTPUT"]) {
      const leg = departed.context.transactions.find(tx => tx.phase === 7 && tx.type === type)!;
      expect(Number.isFinite(leg.moneyAmount)).toBe(true);
      expect(leg.moneyAmount).toBeGreaterThan(0);
    }
    const frozen = structuredClone(shipment);
    const paidJournal = structuredClone(departed.context.transactions);
    const departedSnapshot = structuredClone(departed.world);
    const closed = { ...f.options, phase1TradeLawProvider: () => undefined };
    const assertNoNewTrade = (result: ReturnType<typeof run>) => {
      expect(result.context.transactions.filter(tx =>
        tx.type === "FX_INPUT" || tx.type === "FX_OUTPUT" ||
        tx.type === "IMPORT_TARIFF" || tx.type === "SHIPMENT_DISPATCH",
      )).toHaveLength(0);
    };
    const enRoute = run(departed.world, 8, closed);
    assertNoNewTrade(enRoute);
    expect(enRoute.world.regions.get(f.destination.regionId)!.controllerStateId).toBe(previous);
    expect(enRoute.world.shipments?.get(shipment.id)).toEqual(frozen);
    expect(enRoute.world.pendingTransitions.jurisdictionChanges).toEqual(
      queuedSnapshot.pendingTransitions.jurisdictionChanges,
    );
    expect(enRoute.context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY"))
      .toHaveLength(0);

    const beforeArrival = structuredClone(enRoute.world);
    const buyer = beforeArrival.productionUnits.get(f.buyerB.productionUnitId)!;
    const stockBefore = buyer.inputInventory.get(IRON) ?? 0;
    const stockAfter = stockBefore + shipment.quantity;
    expect(stockAfter).toBeGreaterThan(stockBefore);
    const expectedUnits = new Map(beforeArrival.productionUnits).set(buyer.productionUnitId, {
      ...buyer, inputInventory: new Map(buyer.inputInventory).set(IRON, stockAfter),
    });
    const expectedShipments = new Map(beforeArrival.shipments);
    expect(expectedShipments.delete(shipment.id)).toBe(true);
    const controlOpening: WorldState = {
      ...beforeArrival,
      pendingTransitions: { ...beforeArrival.pendingTransitions, jurisdictionChanges: [] },
    };
    const expectedControl: WorldState = {
      ...controlOpening, productionUnits: expectedUnits, shipments: expectedShipments,
    };
    const expectedChanged: WorldState = {
      ...expectedControl,
      regions: new Map(beforeArrival.regions).set(f.destination.regionId, {
        ...beforeArrival.regions.get(f.destination.regionId)!, controllerStateId: next,
      }),
    };
    const controlSnapshot = structuredClone(controlOpening);
    const observed: number[] = [];
    const arrived = run(enRoute.world, 9, closed, (phase, _before, after, context) => {
      if (phase === 1) {
        observed.push(phase);
        // Full detached state: every other stock, wallet and FX pool is unchanged.
        expect(after).toEqual(expectedChanged);
        expect(context.effectiveJurisdictionByRegion?.get(f.destination.regionId)).toBe(next);
        expect(context.transactions).toEqual([expect.objectContaining({
          type: "SHIPMENT_DELIVERY", tick: 9, phase: 1, goodId: IRON,
          quantity: shipment.quantity, destination: shipment.beneficialOwner,
        })]);
        expect(context.transactions[0]!.moneyAmount).toBeUndefined();
        expect(context.transactions[0]!.currencyId).toBeUndefined();
      }
      if (phase === 2) {
        observed.push(phase);
        expect(after.regions.get(f.destination.regionId)!.controllerStateId).toBe(next);
        expect(after.productionUnits.get(buyer.productionUnitId)!.inputInventory.get(IRON))
          .toBe(stockAfter);
        expect(after.shipments?.has(shipment.id)).toBe(false);
      }
    });
    expect(observed).toEqual([1, 2]);
    let controlObserved = false;
    const controlArrival = run(controlOpening, 9, closed, (phase, _before, after) => {
      if (phase === 1) {
        controlObserved = true;
        expect(after).toEqual(expectedControl);
      }
    });
    expect(controlObserved).toBe(true);
    const receipts = (result: ReturnType<typeof run>) =>
      result.context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY");
    expect(receipts(arrived)).toHaveLength(1);
    expect(receipts(arrived)).toEqual(receipts(controlArrival));
    assertNoNewTrade(arrived);
    assertNoNewTrade(controlArrival);
    const arrivedSnapshot = structuredClone(arrived.world);
    const replayOpeningStock = arrivedSnapshot.productionUnits.get(buyer.productionUnitId)!
      .inputInventory;
    let replayObserved = false;
    const replay = run(arrived.world, 10, closed, (phase, _before, after, context) => {
      if (phase === 1) {
        replayObserved = true;
        // The next tick may consume goods later; isolate the arrival boundary.
        expect(after.productionUnits.get(buyer.productionUnitId)!.inputInventory)
          .toEqual(replayOpeningStock);
        expect(after.regions.get(f.destination.regionId)!.controllerStateId).toBe(next);
        expect(after.shipments?.has(shipment.id)).toBe(false);
        expect(context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY"))
          .toHaveLength(0);
      }
    });
    expect(replayObserved).toBe(true);
    expect(receipts(replay)).toHaveLength(0);
    expect(replay.world.shipments?.has(shipment.id)).toBe(false);
    assertNoNewTrade(replay);
    expect(arrived.world).toEqual(arrivedSnapshot);
    expect(controlOpening).toEqual(controlSnapshot);
    expect(enRoute.world).toEqual(beforeArrival);
    expect(departed.world).toEqual(departedSnapshot);
    expect(departed.context.transactions).toEqual(paidJournal);
    expect(queued).toEqual(queuedSnapshot);
    expect(opening).toEqual(openingSnapshot);
  });
});
