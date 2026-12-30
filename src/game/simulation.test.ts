import { expect, it } from "vitest";
import { cities, goods, maxSeed, parseSeed } from "./model";
import { createSimulation } from "./simulation";
import { advanceValley, goodId, openValley } from "./valley";
import type { WorldState } from "../simulation/worldState";

it("accepts whole 32-bit seeds including zero, rejecting ambiguous inputs", () => {
  expect(parseSeed(" 0000 ")).toBe(0);
  expect(parseSeed(String(maxSeed))).toBe(maxSeed);
  for (const invalid of ["", " ", "2.5", "-1", "1e9", "0xff", "4294967296", "NaN"]) {
    expect(parseSeed(invalid)).toBeUndefined();
  }
});

it("restarts a complete sequence from the seed and links both ends of in-flight cargo", () => {
  const a = createSimulation(0);
  const b = createSimulation(0);
  const other = createSimulation(maxSeed);
  for (let turn = 1; turn <= 12; turn++) {
    const frame = a();
    expect(frame.turn).toBe(turn);
    expect(frame).toEqual(b());
    expect(frame.markets).not.toEqual(other().markets);
    for (const good of goods) {
      const reports = cities.map(city => frame.markets[city][good]);
      expect(reports.reduce((net, r) => net + r.imported - r.exported, 0)).toBeCloseTo(0, 8);
      for (const report of reports) {
        expect(report.satisfaction).toBeLessThanOrEqual(1);
        expect(Object.values(report).every(v => Number.isFinite(v) && v >= 0)).toBe(true);
      }
    }
  }
}, 30_000);

function balances(world: WorldState) {
  const actors = [...world.productionUnits.values(), ...world.cohorts.values()];
  const wallets = [...actors.map(a => a.wallet), ...[...world.states.values()].map(s => s.treasury),
    ...[...world.clans.values()].map(c => c.treasury)];
  const amounts = wallets.flatMap(w => [...w.values()]);
  expect(Math.min(...amounts)).toBeGreaterThanOrEqual(0);
  const inventories = [
    ...[...world.productionUnits.values()].flatMap(u => [u.outputInventory, u.inputInventory, u.investmentInventory]),
    ...[...world.cohorts.values()].map(c => c.householdInventory),
    ...[...world.states.values()].map(s => s.publicInventory),
  ];
  const stock = goods.map(g => {
    const id = goodId(g);
    const quantities = inventories.map(inv => inv.get(id) ?? 0);
    for (const cargo of world.shipments?.values() ?? []) {
      if (cargo.goodId === id) quantities.push(cargo.quantity);
    }
    expect(Math.min(...quantities)).toBeGreaterThanOrEqual(0);
    return quantities.reduce((a,b) => a+b, 0);
  });
  return { cash: amounts.reduce((a,b) => a+b, 0), stock };
}

it("conserves cash and physical goods across paid dispatch, arrival, production and consumption past turn 300", () => {
  let world = openValley(42);
  const { cash, stock } = balances(world);
  const prices = new Set<number>();
  const sources = new Set<string>();
  for (let tick = 1; tick <= 360; tick++) {
    const result = advanceValley(world, tick);
    const { context } = result;
    world = result.world;
    const after = balances(world);
    expect(after.cash).toBeCloseTo(cash, 5);
    for (const [i, g] of goods.entries()) {
      const id = goodId(g);
      const output = context.productionExecutions!.filter(u => u.outputGoodId === id)
        .reduce((n, u) => n + u.outputProducedQuantity, 0);
      const used = context.householdConsumptionExecutions!.reduce((n, h) =>
        n + (h.consumedByGood[id] ?? 0) + (h.spoiledByGood[id] ?? 0), 0);
      stock[i] = stock[i]! + output - used;
      expect(after.stock[i]).toBeCloseTo(stock[i]!, 6);
      if (tick > 300) {
        expect(output).toBeGreaterThan(0);
        expect(used).toBeGreaterThan(0);
      }
    }
    if (tick > 300) {
      const market = [...world.markets.values()].find(m => m.seed.regionKey === "region:capital")!;
      prices.add(market.priceByGood.get(goodId("food"))!);
      for (const shipment of world.shipments?.values() ?? []) {
        if (shipment.goodId === goodId("food")) sources.add(shipment.originRegionId);
      }
    }
  }
  expect(prices.size).toBeGreaterThan(30);
  expect(sources.size).toBeGreaterThan(1);
}, 60_000);
