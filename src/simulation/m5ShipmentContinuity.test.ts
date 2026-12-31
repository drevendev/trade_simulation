import { describe, expect, it } from "vitest";
import { createM5PreviewScenario } from "../diagnostics/m5PreviewScenario";
import type { ShipmentId } from "../domain/id";
import { executeM5AutonomousRegionalTradeTick } from "./m5AutonomousRegionalTradeTick";
import type { PhaseWorldTransition, PhaseWorldTransitionObserver } from "./statefulTickOrchestrator";
import type { PhaseHandler } from "./tickOrchestrator";
import type { WorldState } from "./worldState";

const upstream: PhaseHandler = (world, context) =>
  context.phase === 1 ? {
    ...context,
    effectiveJurisdictionByRegion: new Map([...world.regions].map(
      ([id, region]) => [id, region.controllerStateId] as const,
    )),
  } : context.phase === 2 ? { ...context, householdMarketIntents: [] } : context;

function run(
  world: WorldState, tick: number,
  transition: PhaseWorldTransition = (_, w) => w,
  observe?: PhaseWorldTransitionObserver,
) {
  const { options } = createM5PreviewScenario();
  return executeM5AutonomousRegionalTradeTick(world, tick, upstream, transition, options, observe);
}

describe("M5 #1395 continuity of paid shipments across phase transitions", () => {
  it("carries paid iron to the original input bucket exactly once without charging on arrival", () => {
    const paid = run(createM5PreviewScenario().opening, 7);
    expect(paid.reconciliationErrors).toBeNull();
    const [lot] = paid.context.phase7DispatchedShipments!;
    if (lot?.buyer.type !== "PRODUCTION_UNIT") throw new Error("Missing paid workshop order");
    const buyer = lot.buyer.productionUnitId;
    expect(lot.destinationInventoryBucket).toBe("INPUT");
    expect(lot.quantity).toBe(127.5);
    expect(paid.world.shipments).toEqual(new Map([[lot.id, lot]]));
    const before = paid.world.productionUnits.get(buyer)!;
    expect(before.inputInventory.get(lot.goodId)).toBe(2);
    const arrived = run(paid.world, 8, undefined, (phase, _, after) => {
      if (phase !== 1) return;
      const recipient = after.productionUnits.get(buyer)!;
      expect(recipient.inputInventory.get(lot.goodId)).toBe(129.5);
      expect(recipient.outputInventory).toEqual(before.outputInventory);
      expect(recipient.wallet).toEqual(before.wallet);
    });
    expect(arrived.reconciliationErrors).toBeNull();
    expect(arrived.world.shipments?.has(lot.id)).toBe(false);
    expect(arrived.context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY")).toEqual([
      expect.objectContaining({ phase: 1, transactionId: "tx:delivery:" + lot.id,
        quantity: lot.quantity, destination: lot.buyer }),
    ]);
  });

  it.each(["drop", "redirect", "duplicate", "rekey", "change owner", "clear in place"])(
    "rejects a Phase-10 attempt to %s before the next phase observes the result", fault => {
      const { opening } = createM5PreviewScenario();
      const reached: number[] = [];
      expect(() => run(opening, 7, (phase, world) => {
        if (phase !== 10) return world;
        const [lot] = [...world.shipments!.values()];
        if (!lot) throw new Error("Missing paid lot");
        if (fault === "clear in place") {
          if (world.shipments instanceof Map) world.shipments.clear();
          return world;
        }
        const shipments = new Map(world.shipments);
        const id = "sh:replacement" as ShipmentId;
        if (fault === "drop" || fault === "rekey") shipments.delete(lot.id);
        if (fault === "rekey" || fault === "duplicate") shipments.set(id, { ...lot, id });
        if (fault === "redirect") shipments.set(lot.id, { ...lot, destinationInventoryBucket: "OUTPUT" });
        if (fault === "change owner") shipments.set(lot.id, { ...lot, beneficialOwner: lot.seller });
        return { ...world, shipments };
      }, phase => reached.push(phase))).toThrow(/M5 shipment/);
      expect(reached.at(-1)).toBe(9);
      expect(opening.shipments?.size).toBe(0);
    },
  );

  it("isolates pending cargo from a destructive callback before Phase-1 delivery", () => {
    const paid = run(createM5PreviewScenario().opening, 7);
    expect(() => run(paid.world, 8, (phase, world) => {
      if (phase === 1 && world.shipments instanceof Map) world.shipments.clear();
      return world;
    })).toThrow(/shipment registry/);
    expect([...paid.world.shipments!.values()]).toEqual(paid.context.phase7DispatchedShipments);
    expect(run(paid.world, 8).reconciliationErrors).toBeNull();
  });

  it("accepts a replacement registry if every shipment is identical by value", () => {
    const { opening } = createM5PreviewScenario();
    const copied = run(opening, 7, (phase, world) => phase === 10
      ? { ...world, shipments: structuredClone(world.shipments!) } : world);
    expect(copied.reconciliationErrors).toBeNull();
    expect(copied.world.shipments).toEqual(run(opening, 7).world.shipments);
  });

  it("checks the last observer and requires proof of a legitimate exit", () => {
    const { opening } = createM5PreviewScenario();
    expect(() => run(opening, 7, undefined, (phase, _, world) => {
      if (phase === 15 && world.shipments instanceof Map) world.shipments.clear();
    })).toThrow(/shipment registry/);
    const paid = run(opening, 7);
    expect(() => run(paid.world, 8, undefined, (phase, _, _after, context) => {
      if (phase === 15) Object.assign(context, {
        transactions: context.transactions.filter(tx => tx.type !== "SHIPMENT_DELIVERY"),
      });
    })).toThrow(/delivery evidence changed/);
  });
});
