import { describe, expect, it } from "vitest";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { ActorRef } from "../domain/genesisLedger";
import type { GoodId, ShipmentId, StateId } from "../domain/id";
import { executeM5ShipmentDeliveryTick } from "./m5ShipmentDeliveryTick";
import { createTransactionId, type EconomicTransaction, type PhaseHandler } from "./tickOrchestrator";
import { validateTradeShipmentRegistry, type TradeShipmentState } from "./tradeShipmentState";
import { buildInitialWorld, type WorldState } from "./worldState";

const GOOD = "good:food" as GoodId;
const TICK = 8;

function setup(phase: 1 | 7, invalid: boolean) {
  const root = buildInitialWorld(
    baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 37,
  );
  const link = [...root.transportLinks.values()].find(route =>
    route.fromRegionId !== route.toRegionId && route.travelTicks !== undefined);
  const owners = [...root.states.values()];
  if (!link || owners.length < 2) throw new Error("Missing shipment fixture");
  const a = owners[0]!;
  const b = owners[1]!;
  const buyer: ActorRef = { type: "STATE", stateId: a.stateId };
  const seller: ActorRef = { type: "STATE", stateId: b.stateId };
  const invoice = root.regions.get(link.fromRegionId)!.settlementCurrencyId;
  const payment = root.regions.get(link.toRegionId)!.settlementCurrencyId;
  const travelTicks = phase === 1 ? 2 : 0;
  const cargo: TradeShipmentState = {
    id: "sh:atomicity:a" as ShipmentId,
    goodId: GOOD, quantity: 3, originRegionId: link.fromRegionId,
    destinationRegionId: link.toRegionId, seller, buyer, beneficialOwner: buyer,
    transportLinkId: link.linkId, routeLinkIds: [link.linkId],
    departureTick: TICK - travelTicks, arrivalTick: TICK, travelTicksAtDispatch: travelTicks,
    status: "IN_TRANSIT", invoiceCurrencyId: invoice, buyerPaymentCurrencyId: payment,
    sellerNetUnitPrice: 1, buyerGoodsPaymentAmount: 3, transportFeeAmount: 0,
    tariffAmount: 0, consumptionTaxAmount: 0,
    ...(invoice === payment ? {} : { fxSettlementId: "fxs:atomicity:a" }),
    destinationInventoryBucket: "GENERAL",
  };
  const later: TradeShipmentState = {
    ...cargo, id: "sh:atomicity:b" as ShipmentId, quantity: 2,
    buyer: seller, seller: buyer, beneficialOwner: seller, buyerGoodsPaymentAmount: 2,
    ...(invoice === payment ? {} : { fxSettlementId: "fxs:atomicity:b" }),
  };
  const world: WorldState = {
    ...root,
    transportLinks: new Map(root.transportLinks).set(link.linkId, { ...link, travelTicks }),
    states: new Map(root.states)
      .set(a.stateId, { ...a, publicInventory: new Map(a.publicInventory).set(GOOD, 0) })
      .set(b.stateId, { ...b, publicInventory: new Map(b.publicInventory)
        .set(GOOD, invalid ? Number.MAX_VALUE : 0) }),
  };
  return { world, cargo, later, a: a.stateId, b: b.stateId };
}

function stock(world: WorldState, owner: StateId): number {
  return world.states.get(owner)!.publicInventory.get(GOOD) ?? 0;
}

function prepareRun(phase: 1 | 7, world: WorldState,
  cargo: readonly TradeShipmentState[]) {
  // Phase 1 receives paid persisted cargo. Phase 7 uses a fixture transition
  // at dispatch close, not a second or simulated production dispatch engine.
  const staged: WorldState = {
    ...world, shipments: new Map(cargo.map(item => [item.id, item])),
  };
  validateTradeShipmentRegistry(staged);
  const opening = phase === 1 ? staged : world;
  const prior: EconomicTransaction[] = [{
    tick: TICK, phase: 0, type: "OTHER",
    transactionId: createTransactionId("tx:atomicity:prior"), amount: 1,
  }];
  const snapshots = {
    opening: structuredClone(opening),
    staged: structuredClone(staged),
    prior: structuredClone(prior),
  };
  const handlers: number[] = [];
  const observed: number[] = [];
  const observedDeliveries: string[] = [];
  const observations: { phase: number; world: WorldState; deliveries: EconomicTransaction[] }[] = [];
  const handler: PhaseHandler = (_world, context) => {
    handlers.push(context.phase);
    return context.phase === 0 ? { ...context, transactions: prior } : context;
  };
  const execute = () => executeM5ShipmentDeliveryTick(
    opening, TICK, handler,
    (p, current) => p === 7 && phase === 7 ? staged : current,
    (p, _before, after, context) => {
      observed.push(p);
      observations.push({ phase: p, world: structuredClone(after),
        deliveries: structuredClone(context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY")) });
      observedDeliveries.push(...context.transactions
        .filter(tx => tx.type === "SHIPMENT_DELIVERY").map(tx => tx.transactionId));
    },
  );
  const assertInputsUntouched = () => {
    expect(opening).toEqual(snapshots.opening);
    expect(staged).toEqual(snapshots.staged);
    expect(prior).toEqual(snapshots.prior);
  };
  return { execute, handlers, observed, observedDeliveries, observations, assertInputsUntouched, prior };
}

describe("M5 #1312 multi-owner arrival publication boundary", () => {
  for (const phase of [1, 7] as const) {
    it("does not publish a late physical credit refusal in phase " + phase, () => {
      const bad = setup(phase, true);
      // The first owner is genuinely creditable even when the second owner's
      // existing stock is huge. This isolates a late failure rather than an
      // invalid registry or a failure of the first credit.
      const first = prepareRun(phase, bad.world, [bad.cargo]);
      const firstResult = first.execute();
      expect(firstResult.reconciliationErrors).toBeNull();
      expect(stock(firstResult.world, bad.a)).toBe(3);
      expect(stock(firstResult.world, bad.b)).toBe(Number.MAX_VALUE);
      expect(firstResult.context.transactions.map(tx => tx.type))
        .toEqual(["OTHER", "SHIPMENT_DELIVERY"]);
      first.assertInputsUntouched();

      for (const order of [[bad.cargo, bad.later], [bad.later, bad.cargo]]) {
        const run = prepareRun(phase, bad.world, order);
        expect(() => run.execute()).toThrow(/destination goods credit loses quantity precision/);
        expect(run.handlers).toEqual(Array.from({ length: phase + 1 }, (_, i) => i));
        expect(run.observed).toEqual(Array.from({ length: phase }, (_, i) => i));
        expect(run.observedDeliveries).toEqual([]);
        run.assertInputsUntouched();
      }

      // Full positive control with the same IDs and opposite Map order.
      const good = setup(phase, false);
      const full = prepareRun(phase, good.world, [good.later, good.cargo]);
      const result = full.execute();
      expect(result.reconciliationErrors).toBeNull();
      expect(result.phaseTrace).toEqual(Array.from({ length: 16 }, (_, i) => i));
      expect(stock(result.world, good.a)).toBe(3);
      expect(stock(result.world, good.b)).toBe(2);
      expect(result.world.shipments?.size).toBe(0);
      expect(result.context.transactions.slice(0, 1)).toEqual(full.prior);
      expect(result.context.transactions.slice(1).map(tx => [tx.transactionId, tx.phase, tx.quantity]))
        .toEqual([
          ["tx:delivery:sh:atomicity:a", phase, 3],
          ["tx:delivery:sh:atomicity:b", phase, 2],
        ]);
      // A successful observer must see physical stocks and their receipts together,
      // at the actual arrival boundary, not a phase early or late.
      expect(full.observations.map(item => item.phase)).toEqual(result.phaseTrace);
      for (const item of full.observations) {
        const delivered = item.phase >= phase;
        expect(stock(item.world, good.a)).toBe(delivered ? 3 : 0);
        expect(stock(item.world, good.b)).toBe(delivered ? 2 : 0);
        expect(item.deliveries).toEqual(delivered ? result.context.transactions.slice(1) : []);
        expect(item.world.shipments?.size ?? 0).toBe(delivered || phase === 7 ? 0 : 2);
      }
      full.assertInputsUntouched();
    });
  }
});
