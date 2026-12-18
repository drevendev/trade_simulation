import { describe, expect, it } from "vitest";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { GoodId, ShipmentId } from "../domain/id";
import type { ActorRef } from "../domain/genesisLedger";
import { readActorWallet } from "./marketSettlementTransition";
import {
  applyJurisdictionTransitionsAtPhase1,
  resolveEffectiveJurisdictionAtPhase1,
} from "./phase1JurisdictionTransition";
import { settleSameCurrencyTradeDispatch } from "./phase7SameCurrencyDispatch";
import { createTransactionBundleId } from "./tickOrchestrator";
import { deliverDueTradeShipments } from "./tradeShipmentDelivery";
import { validateTradeShipmentRegistry } from "./tradeShipmentState";
import { buildInitialWorld, type WorldState } from "./worldState";

const FOOD = "good:food" as GoodId;

describe("REQ-MARKET-008 paid cargo across destination controller activation", () => {
  it("delivers once to the dispatch-frozen buyer without recharging any money", () => {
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
    const currency = destination.settlementCurrencyId;
    const opening: WorldState = {
      ...root,
      cohorts: new Map(root.cohorts)
        .set(source.cohortId, { ...source,
          householdInventory: new Map(source.householdInventory).set(FOOD, 10),
          wallet: new Map(source.wallet).set(currency, 5) })
        .set(target.cohortId, { ...target,
          householdInventory: new Map(target.householdInventory).set(FOOD, 0),
          wallet: new Map(target.wallet).set(currency, 100) }),
      transportLinks: new Map([[link.linkId, { ...link, travelTicks: 3,
        seed: { ...link.seed, routinePhysicalLossRate: 0 } }]]),
      pendingTransitions: { ...root.pendingTransitions, jurisdictionChanges: [
        { regionId: origin.regionId, nextControllerStateId: foreign, activateTick: 16 },
      ] },
    };
    const border = applyJurisdictionTransitionsAtPhase1(opening, 16);
    const effectiveJurisdictionByRegion = resolveEffectiveJurisdictionAtPhase1(border, 17);
    expect(effectiveJurisdictionByRegion.get(origin.regionId)).toBe(foreign);
    expect(effectiveJurisdictionByRegion.get(destination.regionId)).toBe(home);
    const snapshot = (world: WorldState) => structuredClone(world);
    const stock = (world: WorldState, id: typeof source.cohortId) =>
      world.cohorts.get(id)!.householdInventory.get(FOOD) ?? 0;
    const cash = (world: WorldState, actor: ActorRef) =>
      readActorWallet(world, actor).get(currency) ?? 0;
    const before = snapshot(border);
    // Prepriced authorized lot; the actual settlement boundary posts the tax.
    const shipmentId = "sh:paid-destination-transition" as ShipmentId;
    const paid = settleSameCurrencyTradeDispatch(border, {
      tick: 17, bundleId: createTransactionBundleId("tb:paid-destination-transition"),
      shipment: {
        id: shipmentId, goodId: FOOD, quantity: 2,
        originRegionId: origin.regionId, destinationRegionId: destination.regionId,
        seller, buyer, beneficialOwner: buyer, transportLinkId: link.linkId,
        routeLinkIds: [link.linkId], departureTick: 17, arrivalTick: 20,
        status: "IN_TRANSIT", invoiceCurrencyId: currency, buyerPaymentCurrencyId: currency,
        sellerNetUnitPrice: 3, buyerGoodsPaymentAmount: 6, transportFeeAmount: 0,
        tariffAmount: 0.75, consumptionTaxAmount: 0.5, destinationInventoryBucket: "GENERAL",
      },
      sellerInventoryBucket: "GENERAL", cargoWeightPerUnit: 1,
      phase1EligibleDirectedLinkIds: new Set([link.linkId]),
      remainingCargoWeightByLink: new Map([[link.linkId, 50]]),
      effectiveJurisdictionByRegion, priorTransactions: [],
    });
    expect(stock(paid.world, source.cohortId)).toBe(8);
    expect(stock(paid.world, target.cohortId)).toBe(0);
    expect(cash(paid.world, seller)).toBe(11);
    expect(cash(paid.world, buyer)).toBe(92.75);
    expect(cash(paid.world, treasury)).toBe(cash(border, treasury) + 1.25);
    expect(paid.newTransactions.filter(tx => tx.type === "IMPORT_TARIFF"))
      .toEqual([expect.objectContaining({ destination: treasury, moneyAmount: 0.75 })]);
    const frozen = structuredClone(paid.world.shipments!.get(shipmentId));
    expect(frozen).toMatchObject({
      beneficialOwner: buyer, quantity: 2, arrivalTick: 20,
      destinationInventoryBucket: "GENERAL", tariffAmount: 0.75,
    });
    const paidJournal = structuredClone(paid.transactions);
    const paidBefore = snapshot(paid.world);
    const queued: WorldState = {
      ...paid.world,
      pendingTransitions: { ...paid.world.pendingTransitions, jurisdictionChanges: [
        { regionId: destination.regionId, nextControllerStateId: foreign, activateTick: 18 },
      ] },
    };
    const queuedBefore = snapshot(queued);
    // Non-retroactivity and a stale-transition refusal are real Phase-1 controls.
    expect(applyJurisdictionTransitionsAtPhase1(queued, 17)).toBe(queued);
    expect(() => applyJurisdictionTransitionsAtPhase1(queued, 19))
      .toThrow(/Stale Phase-1 jurisdiction change/);
    expect(queued).toEqual(queuedBefore);
    const changed = applyJurisdictionTransitionsAtPhase1(queued, 18);
    expect(changed.regions.get(destination.regionId)!.controllerStateId).toBe(foreign);
    expect(changed).toEqual({
      ...queuedBefore,
      regions: new Map(queuedBefore.regions).set(destination.regionId, {
        ...queuedBefore.regions.get(destination.regionId)!, controllerStateId: foreign,
      }),
      pendingTransitions: { ...queuedBefore.pendingTransitions, jurisdictionChanges: [] },
    });
    expect(changed.pendingTransitions.jurisdictionChanges).toEqual([]);
    expect(changed.shipments!.get(shipmentId)).toEqual(frozen);
    expect(() => validateTradeShipmentRegistry(changed)).not.toThrow();
    const request = (tick: number) => ({ tick, phase: 1 as const,
      priorTransactions: paid.transactions });
    for (const tick of [18, 19]) {
      const early = deliverDueTradeShipments(changed, request(tick));
      expect(early.world).toBe(changed);
      expect(early.newTransactions).toEqual([]);
      expect(early.transactions).toEqual(paidJournal);
    }

    const changedBefore = snapshot(changed);
    const control = deliverDueTradeShipments(paid.world, request(20));
    const arrived = deliverDueTradeShipments(changed, request(20));
    expect(arrived.deliveredShipmentIds).toEqual([shipmentId]);
    expect(arrived.newTransactions).toEqual(control.newTransactions);
    expect(arrived.newTransactions).toEqual([expect.objectContaining({
      type: "SHIPMENT_DELIVERY", tick: 20, phase: 1,
      destination: buyer, quantity: 2, amount: 2,
    })]);
    expect(arrived.newTransactions[0]!.moneyAmount).toBeUndefined();
    expect(arrived.newTransactions[0]!.currencyId).toBeUndefined();
    expect(arrived.transactions).toEqual([...paidJournal, ...arrived.newTransactions]);
    expect(arrived.world.shipments!.size).toBe(0);
    expect(stock(arrived.world, source.cohortId)).toBe(8);
    expect(stock(arrived.world, target.cohortId)).toBe(2);

    // All persistent state other than the paid buyer's named inventory and
    // shipment removal must match the pre-arrival world, including every wallet.
    const receiver = changedBefore.cohorts.get(target.cohortId)!;
    expect(arrived.world).toEqual({
      ...changedBefore,
      cohorts: new Map(changedBefore.cohorts).set(target.cohortId, {
        ...receiver, householdInventory: new Map(receiver.householdInventory).set(FOOD, 2),
      }),
      shipments: new Map(),
    });
    // Across the control and transition paths only the destination controller
    // differs; no other persistent field may depend on the new jurisdiction.
    expect(arrived.world).toEqual({
      ...control.world,
      regions: new Map(control.world.regions).set(destination.regionId, {
        ...control.world.regions.get(destination.regionId)!, controllerStateId: foreign,
      }),
    });
    const arrivedBefore = snapshot(arrived.world);
    const replay = deliverDueTradeShipments(arrived.world, {
      ...request(20), priorTransactions: arrived.transactions,
    });
    expect(replay.world).toBe(arrived.world);
    expect(replay.newTransactions).toEqual([]);
    expect(replay.transactions).toEqual(arrived.transactions);
    expect(arrived.world).toEqual(arrivedBefore);
    expect(snapshot(changed)).toEqual(changedBefore);
    expect(snapshot(queued)).toEqual(queuedBefore);
    expect(snapshot(paid.world)).toEqual(paidBefore);
    expect(paid.transactions).toEqual(paidJournal);
    expect(snapshot(border)).toEqual(before);
  });
});
