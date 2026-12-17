import { describe, expect, it } from "vitest";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { GoodId } from "../domain/id";
import { createMarketIntentId, type MarketIntent } from "./marketIntent";
import {
  applyJurisdictionTransitionsAtPhase1,
  resolveEffectiveJurisdictionAtPhase1,
} from "./phase1JurisdictionTransition";
import {
  capturePhase7DirectedTradePermissionsAtPhase1,
  discoverPhase7DirectedTradeOpportunities,
} from "./phase7AuthorizedRouteDiscovery";
import { capturePhase7ImportTariffsAtPhase1 } from "./phase7Phase1TariffCapture";
import {
  derivePhase7Phase1ImportTariffs, phase7ImportTariffKey,
  type Phase7LiveQuoteWithoutMarketNetPrices,
} from "./phase7LiveWorldPlan";
import { buildInitialWorld, type WorldState } from "./worldState";

const FOOD = "good:food" as GoodId;

describe("REQ-MARKET-006 Phase-1 activation to Phase-7 border law", () => {
  it("keeps a queued controller change inert until the next Phase 1", () => {
    const initial = buildInitialWorld(
      baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 71,
    );
    const link = [...initial.transportLinks.values()].find(candidate => {
      const origin = initial.regions.get(candidate.fromRegionId)!;
      const destination = initial.regions.get(candidate.toRegionId)!;
      return origin.controllerStateId !== null &&
        destination.controllerStateId !== null &&
        origin.controllerStateId !== destination.controllerStateId &&
        candidate.seed.baseCapacity > 1 && candidate.seed.condition > 0.05 &&
        [...initial.cohorts.values()].some(c => c.seed.regionKey === origin.seed.key) &&
        [...initial.cohorts.values()].some(c => c.seed.regionKey === destination.seed.key);
    });
    if (!link) throw new Error("baseline needs a usable cohort-to-cohort border");
    const origin = initial.regions.get(link.fromRegionId)!;
    const destination = initial.regions.get(link.toRegionId)!;
    const seller = [...initial.cohorts.values()].find(c => c.seed.regionKey === origin.seed.key)!;
    const buyer = [...initial.cohorts.values()].find(c => c.seed.regionKey === destination.seed.key)!;
    const sell: MarketIntent = {
      id: createMarketIntentId("mi:m5:border:seller"),
      actor: { type: "COHORT", cohortId: seller.cohortId },
      regionId: origin.regionId, goodId: FOOD, side: "SELL",
      purpose: "INVENTORY_REBALANCE", desiredQuantity: 6, minimumReserveQuantity: 0,
      sourcePlanId: "m5:border:seller",
    };
    const buy: MarketIntent = {
      id: createMarketIntentId("mi:m5:border:buyer"),
      actor: { type: "COHORT", cohortId: buyer.cohortId },
      regionId: destination.regionId, goodId: FOOD, side: "BUY",
      purpose: "CONSUMPTION", desiredQuantity: 5, maxSpend: 100,
      sourcePlanId: "m5:border:buyer",
    };
    const residuals = [
      { intent: sell, residualQuantity: 6 },
      { intent: buy, residualQuantity: 5, remainingBuyerSpend: 80 },
    ];
    const quote: Phase7LiveQuoteWithoutMarketNetPrices = {
      planId: "plan:m5:border", linkId: link.linkId,
      originRegionId: origin.regionId, destinationRegionId: destination.regionId,
      goodId: FOOD, authorizedAtPhase1: true,
      cargoWeightPerUnit: 1, destinationReferenceGrossUnitPrice: 10,
      landedGrossUnitCostDest: 8, estimatedTransportUnitCostDest: 1,
      estimatedTariffRate: 0, estimatedFxInputPerSourceCurrency: 1,
      shortageRateDestination: 0.1,
    };
    // Isolate this route so its removal also removes the only tariff query.
    const world: WorldState = {
      ...initial, transportLinks: new Map([[link.linkId, link]]),
    };
    const queued: WorldState = {
      ...world,
      pendingTransitions: {
        ...world.pendingTransitions,
        jurisdictionChanges: [{
          regionId: destination.regionId,
          nextControllerStateId: origin.controllerStateId,
          activateTick: 18,
        }],
      },
    };
    function observe(opening: WorldState, tick: number) {
      const active = applyJurisdictionTransitionsAtPhase1(opening, tick);
      const effectiveJurisdictionByRegion = resolveEffectiveJurisdictionAtPhase1(opening, tick);
      const phase1 = { tick, phase: 1 as const, effectiveJurisdictionByRegion };
      const tariffs = capturePhase7ImportTariffsAtPhase1(active, phase1, () => 0.125);
      // Explicit test-only law permits FOOD on international links only.
      const permissions = capturePhase7DirectedTradePermissionsAtPhase1(
        active, phase1, q => q.goodId === FOOD &&
          q.originControllerStateId !== q.destinationControllerStateId ? null : undefined,
      );
      const phase7 = {
        ...phase1, phase: 7 as const, marketPrices: new Map<string, number>(),
        phase1ImportTariffs: tariffs,
      };
      const opportunities = discoverPhase7DirectedTradeOpportunities(
        active, phase7, residuals, permissions, new Map([[link!.linkId, 1]]),
      );
      const priced = derivePhase7Phase1ImportTariffs(active, phase7, [quote]);
      return { active, phase7, tariffs, permissions, opportunities, priced };
    }

    const noQueue = observe(world, 17);
    const before = observe(queued, 17);
    expect(before.active).toBe(queued);
    expect(before.opportunities).toHaveLength(1);
    expect(before.opportunities[0]!.physicalQuantityCap).toBeGreaterThan(0);
    expect(before.opportunities).toEqual(noQueue.opportunities);
    expect(before.permissions).toEqual(noQueue.permissions);
    expect(before.tariffs).toEqual(noQueue.tariffs);
    expect(before.priced).toEqual(noQueue.priced);
    expect(before.priced[0]!.estimatedTariffRate).toBe(0.125);
    expect(before.tariffs.ratesByDestinationStateGood.get(
      phase7ImportTariffKey(destination.controllerStateId!, FOOD),
    )).toBe(0.125);

    const after = observe(before.active, 18);
    expect(after.active.regions.get(destination.regionId)!.controllerStateId)
      .toBe(origin.controllerStateId);
    expect(after.active.pendingTransitions.jurisdictionChanges).toEqual([]);
    expect(after.permissions.permittedGoodsByDirectedLink.size).toBe(0);
    expect(after.tariffs.ratesByDestinationStateGood.size).toBe(0);
    expect(after.opportunities).toEqual([]);
    expect(after.priced[0]!.estimatedTariffRate).toBe(0);
    expect(() => derivePhase7Phase1ImportTariffs(after.active, {
      ...after.phase7, effectiveJurisdictionByRegion: before.phase7.effectiveJurisdictionByRegion,
    }, [quote])).toThrow("disagrees with activated Phase-1 jurisdiction");
    expect(queued.regions.get(destination.regionId)!.controllerStateId)
      .toBe(destination.controllerStateId);
    expect(queued.pendingTransitions.jurisdictionChanges).toHaveLength(1);
    expect(after.active.cohorts).toBe(queued.cohorts);
    expect(after.active.shipments).toBe(queued.shipments);
    expect(quote.estimatedTariffRate).toBe(0);
  });
});
