import { describe, expect, it } from "vitest";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { GoodId, ShipmentId } from "../domain/id";
import type { ActorRef } from "../domain/genesisLedger";
import { readActorWallet, readMarketActorInventory } from "./marketSettlementTransition";
import {
  applyJurisdictionTransitionsAtPhase1,
  resolveEffectiveJurisdictionAtPhase1,
} from "./phase1JurisdictionTransition";
import { capturePhase7DirectedTradePermissionsAtPhase1 } from "./phase7AuthorizedRouteDiscovery";
import { capturePhase7ImportTariffsAtPhase1 } from "./phase7Phase1TariffCapture";
import {
  derivePhase7Phase1ImportTariffs, type Phase7LiveQuoteWithoutMarketNetPrices,
} from "./phase7LiveWorldPlan";
import {
  settleSameCurrencyTradeDispatch, type SameCurrencyDispatchRequest,
} from "./phase7SameCurrencyDispatch";
import { createTransactionBundleId } from "./tickOrchestrator";
import { validateTradeShipmentRegistry } from "./tradeShipmentState";
import { buildInitialWorld, type WorldState } from "./worldState";

const FOOD = "good:food" as GoodId;

describe("REQ-MARKET-007 paid tariffs across due jurisdiction activation", () => {
  it("charges only the current border and preserves previously paid cargo", () => {
    const root = buildInitialWorld(
      baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 37,
    );
    const cohorts = [...root.cohorts.values()];
    const link = [...root.transportLinks.values()].find(candidate => {
      const from = root.regions.get(candidate.fromRegionId)!;
      const to = root.regions.get(candidate.toRegionId)!;
      return from.controllerStateId !== null &&
        from.controllerStateId === to.controllerStateId &&
        from.settlementCurrencyId === to.settlementCurrencyId &&
        cohorts.some(c => c.seed.regionKey === from.seed.key) &&
        cohorts.some(c => c.seed.regionKey === to.seed.key);
    });
    if (!link) throw new Error("baseline needs a shared-currency domestic route");
    const origin = root.regions.get(link.fromRegionId)!;
    const destination = root.regions.get(link.toRegionId)!;
    const home = destination.controllerStateId!;
    const foreign = [...root.states.keys()].find(id => id !== home);
    if (!foreign) throw new Error("baseline needs another State");
    const source = cohorts.find(c => c.seed.regionKey === origin.seed.key)!;
    const target = cohorts.find(c => c.seed.regionKey === destination.seed.key)!;
    const seller: ActorRef = { type: "COHORT", cohortId: source.cohortId };
    const buyer: ActorRef = { type: "COHORT", cohortId: target.cohortId };
    const treasury: ActorRef = { type: "STATE", stateId: home };
    const otherTreasury: ActorRef = { type: "STATE", stateId: foreign };
    const currency = destination.settlementCurrencyId;
    const opening: WorldState = {
      ...root,
      cohorts: new Map(root.cohorts)
        .set(source.cohortId, { ...source,
          householdInventory: new Map(source.householdInventory).set(FOOD, 10),
          wallet: new Map(source.wallet).set(currency, 5) })
        .set(target.cohortId, { ...target,
          wallet: new Map(target.wallet).set(currency, 100) }),
      transportLinks: new Map([[link.linkId, { ...link, travelTicks: 3,
        seed: { ...link.seed, routinePhysicalLossRate: 0 } }]]),
      pendingTransitions: { ...root.pendingTransitions, jurisdictionChanges: [
        { regionId: origin.regionId, nextControllerStateId: foreign, activateTick: 16 },
      ] },
    };
    const border = applyJurisdictionTransitionsAtPhase1(opening, 16);
    expect(border.regions.get(origin.regionId)!.controllerStateId).toBe(foreign);
    const queued: WorldState = {
      ...border,
      pendingTransitions: { ...border.pendingTransitions, jurisdictionChanges: [
        { regionId: origin.regionId, nextControllerStateId: home, activateTick: 18 },
      ] },
    };
    const cash = (world: WorldState, actor: ActorRef) =>
      readActorWallet(world, actor).get(currency) ?? 0;
    const stock = (world: WorldState) =>
      readMarketActorInventory(world, seller, "GENERAL").get(FOOD);
    const snapshot = (world: WorldState) => structuredClone({
      cohorts: world.cohorts, states: world.states, shipments: world.shipments,
      regions: world.regions, pendingTransitions: world.pendingTransitions,
      links: world.transportLinks, monetaryAuthorities: world.monetaryAuthorities,
    });

    function prepare(world: WorldState, tick: number) {
      const active = applyJurisdictionTransitionsAtPhase1(world, tick);
      const effectiveJurisdictionByRegion = resolveEffectiveJurisdictionAtPhase1(world, tick);
      const phase1 = { tick, phase: 1 as const, effectiveJurisdictionByRegion };
      const tariffs = capturePhase7ImportTariffsAtPhase1(active, phase1, () => 0.125);
      // Explicit test-only permission permits FOOD both across and within States.
      const permissions = capturePhase7DirectedTradePermissionsAtPhase1(
        active, phase1, q => q.goodId === FOOD ? null : undefined,
      );
      expect(permissions.permittedGoodsByDirectedLink.get(link!.linkId)?.get(FOOD))
        .toBeNull();
      const quote: Phase7LiveQuoteWithoutMarketNetPrices = {
        planId: "plan:paid-border", linkId: link!.linkId,
        originRegionId: origin.regionId, destinationRegionId: destination.regionId,
        goodId: FOOD, authorizedAtPhase1: true,
        cargoWeightPerUnit: 1, destinationReferenceGrossUnitPrice: 10,
        landedGrossUnitCostDest: 4, estimatedTransportUnitCostDest: 0,
        estimatedTariffRate: 0, estimatedFxInputPerSourceCurrency: 1,
        shortageRateDestination: 0.1,
      };
      const rate = derivePhase7Phase1ImportTariffs(active, {
        ...phase1, phase: 7, marketPrices: new Map<string, number>(),
        phase1ImportTariffs: tariffs,
      }, [quote])[0]!.estimatedTariffRate;
      const request: SameCurrencyDispatchRequest = {
        tick, bundleId: createTransactionBundleId("tb:paid-border:" + tick),
        shipment: {
          id: ("sh:paid-border:" + tick) as ShipmentId, goodId: FOOD,
          quantity: 2, originRegionId: origin.regionId,
          destinationRegionId: destination.regionId, seller, buyer, beneficialOwner: buyer,
          transportLinkId: link!.linkId, routeLinkIds: [link!.linkId],
          departureTick: tick, arrivalTick: tick + 3, status: "IN_TRANSIT",
          invoiceCurrencyId: currency, buyerPaymentCurrencyId: currency,
          sellerNetUnitPrice: 3, buyerGoodsPaymentAmount: 6,
          transportFeeAmount: 0, tariffAmount: 6 * rate, consumptionTaxAmount: 0.5,
          destinationInventoryBucket: "GENERAL",
        },
        sellerInventoryBucket: "GENERAL", cargoWeightPerUnit: 1,
        phase1EligibleDirectedLinkIds: new Set(permissions.permittedGoodsByDirectedLink.keys()),
        remainingCargoWeightByLink: new Map([[link!.linkId, 50]]),
        effectiveJurisdictionByRegion, priorTransactions: [],
      };
      return { active, request, rate };
    }

    const queuedBefore = snapshot(queued);
    const control = prepare(border, 17);
    const pending = prepare(queued, 17);
    expect(pending.rate).toBe(0.125);
    expect(pending.request).toEqual(control.request);
    const reference = settleSameCurrencyTradeDispatch(control.active, control.request);
    const first = settleSameCurrencyTradeDispatch(pending.active, pending.request);
    expect(first.transactions).toEqual(reference.transactions);
    expect(first.newTransactions.filter(tx => tx.type === "IMPORT_TARIFF"))
      .toEqual([expect.objectContaining({ destination: treasury, moneyAmount: 0.75 })]);
    expect(cash(first.world, treasury)).toBe(cash(queued, treasury) + 1.25);
    expect(cash(first.world, otherTreasury)).toBe(cash(queued, otherTreasury));
    expect(cash(first.world, seller)).toBe(11);
    expect(cash(first.world, buyer)).toBe(92.75);
    expect(stock(first.world)).toBe(8);
    expect(first.remainingCargoWeightByLink.get(link.linkId)).toBe(48);

    const next = prepare(first.world, 18);
    expect(next.active.regions.get(origin.regionId)!.controllerStateId).toBe(home);
    expect(next.active.pendingTransitions.jurisdictionChanges).toEqual([]);
    expect(next.rate).toBe(0);
    const nextBefore = snapshot(next.active);
    const oldCargo = structuredClone(first.world.shipments!.get(pending.request.shipment.id));
    expect(oldCargo).toMatchObject({ tariffAmount: 0.75, quantity: 2, arrivalTick: 20 });
    expect(() => settleSameCurrencyTradeDispatch(next.active, {
      ...next.request, shipment: { ...next.request.shipment, tariffAmount: 0.75 },
    })).toThrow(/same-State route cannot charge an import tariff/);
    expect(snapshot(next.active)).toEqual(nextBefore);

    const second = settleSameCurrencyTradeDispatch(next.active, next.request);
    expect(second.newTransactions.filter(tx => tx.type === "IMPORT_TARIFF")).toEqual([]);
    expect(second.newTransactions.every(tx => tx.fxSettlementId === undefined)).toBe(true);
    expect(cash(second.world, treasury)).toBe(cash(first.world, treasury) + 0.5);
    expect(cash(second.world, otherTreasury)).toBe(cash(first.world, otherTreasury));
    expect(cash(second.world, seller)).toBe(17);
    expect(cash(second.world, buyer)).toBe(86.25);
    expect(stock(second.world)).toBe(6);
    expect(second.world.shipments!.get(pending.request.shipment.id)).toEqual(oldCargo);
    expect(second.world.shipments!.get(next.request.shipment.id))
      .toMatchObject({ tariffAmount: 0, quantity: 2, arrivalTick: 21 });
    expect(() => validateTradeShipmentRegistry(second.world)).not.toThrow();
    expect(snapshot(next.active)).toEqual(nextBefore);
    expect(snapshot(queued)).toEqual(queuedBefore);
  });
});
