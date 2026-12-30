import { expect, it } from "vitest";
import { generateWorld } from "./geography";
import { createSimulation, project } from "./simulation";
import { advanceValley, cityOf, openValley, type Valley } from "./valley";

function checkBalances(world: Valley) {
  const homes = [...world.cohorts.values()];
  const units = [...world.productionUnits.values()];
  const states = [...world.states.values()];
  const wallets = [...homes, ...units].map(a => a.wallet);
  const treasuries = [...states, ...world.clans.values()].map(a => a.treasury);
  const cash = [...wallets, ...treasuries].flatMap(w => [...w.values()]);
  const inventories = [
    ...homes.map(h => h.householdInventory),
    ...units.flatMap(u => [u.inputInventory, u.outputInventory, u.investmentInventory]),
    ...states.map(s => s.publicInventory),
  ];
  const valid = (value: number) => Number.isFinite(value) && value >= 0;
  expect(cash.every(valid)).toBe(true);
  expect(inventories.every(inv => [...inv.values()].every(valid))).toBe(true);
  return cash.reduce((sum, value) => sum + value, 0);
}

it("replays 100 live turns of founding, migration and road construction on seed 42", () => {
  const land = generateWorld(42);
  let world = openValley(land);
  const initialCash = checkBalances(world);
  const replay = createSimulation(42);
  const seen = new Set<string>();
  let delivered = 0;

  for (let turn = 1; turn <= 100; turn++) {
    const step = advanceValley(world, turn, land);
    const frame = project(step);
    expect(frame).toEqual(replay());
    expect(checkBalances(step.world)).toBeCloseTo(initialCash, 5);
    for (const { kind, from, to, people } of frame.events) {
      seen.add(kind);
      if (kind === "founding") {
        expect(world.frontier.sites[to]!.state).toBe("wild");
        expect(frame.settlements[to]).toMatchObject({ state: "active", founded: turn, population: people });
      }
      if (kind === "migration" || kind === "founding") {
        expect(people).toBeGreaterThan(0);
        expect(frame.settlements[from]!.netMigration).toBe(-people);
        expect(frame.settlements[to]!.netMigration).toBe(people);
      }
      if (kind === "road") {
        const index = land.roads.findIndex(r =>
          (r.from === from && r.to === to) || (r.from === to && r.to === from));
        expect(world.frontier.roads[index]!.factor).toBe(0);
        expect(frame.roadCapacity[index]).toBeGreaterThan(0);
      }
    }
    expect(Object.values(frame.settlements).reduce((sum, town) => sum + town.netMigration, 0)).toBe(0);
    for (const [id, home] of world.cohorts) {
      const town = frame.settlements[cityOf(home.seed.regionKey)]!;
      expect(town.population).toBe(home.seed.population + town.growth + town.netMigration);
      expect(step.world.cohorts.get(id)!.seed.population).toBe(town.population);
    }
    const arrivals = step.context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY");
    expect(arrivals).toHaveLength(world.shipments!.size);
    for (const lot of world.shipments!.values()) {
      expect(lot.buyerGoodsPaymentAmount).toBeGreaterThan(0);
      const receipt = arrivals.find(tx => tx.bundleId === "tb:delivery:" + lot.id);
      expect(receipt).toMatchObject({ destination: lot.beneficialOwner, goodId: lot.goodId, quantity: lot.quantity });
      delivered++;
    }
    world = step.world;
  }
  for (const kind of ["founding", "migration", "road"]) expect(seen).toContain(kind);
  expect(delivered).toBeGreaterThan(0);
}, 60_000);
