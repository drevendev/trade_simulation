import { expect, it } from "vitest";
import { generateWorld } from "./geography";
import { goods, inputs, maxSeed, minerals, parseSeed } from "./model";
import { createSimulation } from "./simulation";
import { advanceValley, develop, goodId, openValley } from "./valley";
import type { WorldState } from "../simulation/worldState";

it("accepts whole 32-bit seeds including zero, rejecting ambiguous inputs", () => {
  expect(parseSeed(" 0000 ")).toBe(0);
  expect(parseSeed(String(maxSeed))).toBe(maxSeed);
  for (const invalid of ["", " ", "2.5", "-1", "1e9", "0xff", "4294967296", "NaN"]) {
    expect(parseSeed(invalid)).toBeUndefined();
  }
});

it("restarts a complete sequence from the seed and links both ends of in-flight cargo", () => {
  const land = generateWorld(0);
  const a = createSimulation(0, land);
  const b = createSimulation(0);
  const other = createSimulation(maxSeed);
  for (let turn = 1; turn <= 12; turn++) {
    const frame = a();
    expect(frame.turn).toBe(turn);
    expect(frame).toEqual(b());
    expect(frame.markets).not.toEqual(other().markets);
    expect(frame.roadCapacity).toHaveLength(land.roads.length);
    for (const { from, to } of frame.cargo) {
      expect(land.roads.some(r =>
        (r.from === from && r.to === to) || (r.to === from && r.from === to))).toBe(true);
    }
    for (const { id } of land.towns) {
      const settlement = frame.settlements[id]!;
      expect(settlement.population).toBeGreaterThan(0);
      expect(Object.values(settlement.coverage).every(v => v >= 0 && v <= 1)).toBe(true);
      for (const good of goods) {
        const report = frame.markets[id]![good];
        expect(Object.values(report).every(v => Number.isFinite(v) && v >= 0)).toBe(true);
        const lots = frame.cargo.filter(c => c.good === good);
        expect(report.imported).toBeCloseTo(lots.reduce((n, c) => n + (c.to === id ? c.quantity : 0), 0), 8);
        expect(report.exported).toBeCloseTo(lots.reduce((n, c) => n + (c.from === id ? c.quantity : 0), 0), 8);
      }
    }
  }
}, 30_000);

it("requires both stone and tools for development, with food and cloth supporting welfare", () => {
  const land = generateWorld(42);
  const town = land.towns[0]!;
  const supplied = { food: 1, cloth: 1, tools: 1, stone: 1 };
  const update = (coverage: typeof supplied) => develop(town, town.population, .5, .8, coverage, 12);
  const full = update(supplied);
  expect(full.works).toBeGreaterThan(.5);
  for (const good of ["tools", "stone"]) {
    const scarce = update({ ...supplied, [good]: 0 });
    expect(scarce.works).toBeLessThan(.5);
    expect(scarce.prosperity).toBeLessThan(full.prosperity);
  }
  for (const good of ["food", "cloth"]) {
    expect(update({ ...supplied, [good]: 0 }).prosperity).toBeLessThan(full.prosperity);
  }
  const opening = openValley(land);
  const { world, settlements } = advanceValley(opening, 1, land);
  const region = [...opening.regions.values()].find(r => r.seed.key === "region:" + town.id)!;
  const household = [...opening.cohorts.values()].find(c => c.seed.regionKey === region.seed.key)!;
  const expected = develop(town, town.population, region.seed.settlementLevel, household.seed.prosperityEma,
    settlements[town.id]!.coverage, 1);
  expect(settlements[town.id]).toMatchObject(expected);
  expect(world.regions.get(region.regionId)!.seed.settlementLevel).toBe(expected.works);
  expect(world.cohorts.get(household.cohortId)!.seed.prosperityEma).toBe(expected.prosperity);
});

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
  const land = generateWorld(1);
  let world = openValley(land);
  const { cash, stock } = balances(world);
  const prices = new Set<string>();
  const sources = new Set<string>();
  const paid = new Set<string>();
  const delivered = new Set<string>();
  const produced = new Set<string>();
  const used = new Set<string>();
  const processed = new Set<string>();
  const extracted = new Set<string>();
  for (let tick = 1; tick <= 360; tick++) {
    const result = advanceValley(world, tick, land);
    const { context } = result;
    for (const execution of context.productionExecutions!) {
      const mine = execution.resourceConsumption;
      if (!mine) continue;
      const { regionId, outputGoodId } = execution;
      const before = world.regions.get(regionId)!.resourceDeposits.get(mine.resourceId)!;
      const remaining = result.world.regions.get(regionId)!.resourceDeposits.get(mine.resourceId)!;
      expect(remaining).toBeGreaterThanOrEqual(0);
      expect(before - remaining).toBeCloseTo(mine.quantity, 6);
      if (mine.quantity > 0) extracted.add(outputGoodId);
    }
    world = result.world;
    const after = balances(world);
    expect(after.cash).toBeCloseTo(cash, 5);
    for (const tx of context.transactions) {
      if (!tx.goodId || (tx.quantity ?? 0) <= 0) continue;
      if (tx.type === "TRADE_GOODS_SALE" && (tx.moneyAmount ?? 0) > 0) paid.add(tx.goodId);
      if (tx.type === "SHIPMENT_DELIVERY") delivered.add(tx.goodId);
    }
    for (const [i, g] of goods.entries()) {
      const id = goodId(g);
      const output = context.productionExecutions!.filter(u => u.outputGoodId === id)
        .reduce((n, u) => n + u.outputProducedQuantity, 0);
      const industrial = context.productionExecutions!.reduce((n, u) => n + (u.inputConsumedByGood[id] ?? 0), 0);
      const consumed = context.householdConsumptionExecutions!.reduce((n, h) => n + (h.consumedByGood[id] ?? 0), 0);
      const spoiled = context.householdConsumptionExecutions!.reduce((n, h) => n + (h.spoiledByGood[id] ?? 0), 0);
      stock[i] = stock[i]! + output - industrial - consumed - spoiled;
      expect(after.stock[i]).toBeCloseTo(stock[i]!, 6);
      if (tick > 300) {
        if (output > 0) produced.add(id);
        if (industrial + consumed > 0) used.add(id);
        if (industrial > 0) processed.add(g);
      }
    }
    if (tick > 300) {
      prices.add([...world.markets.values()].map(m => m.priceByGood.get(goodId("food"))).join(","));
      for (const shipment of world.shipments?.values() ?? []) {
        if (shipment.goodId === goodId("food")) sources.add(shipment.originRegionId);
      }
    }
  }
  const allGoods = new Set(goods.map(goodId));
  expect(produced).toEqual(allGoods);
  expect(used).toEqual(allGoods);
  expect(processed).toEqual(new Set(Object.values(inputs).flatMap(recipe => Object.keys(recipe))));
  expect(extracted).toEqual(new Set(minerals.map(goodId)));
  expect(paid).toEqual(allGoods);
  expect(delivered).toEqual(allGoods);
  expect(prices.size).toBeGreaterThan(30);
  expect(sources.size).toBeGreaterThan(1);
}, 60_000);
