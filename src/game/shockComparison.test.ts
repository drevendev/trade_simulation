import { expect, it } from "vitest";
import { generateWorld } from "./geography";
import type { Frame, Market, Settlement } from "./model";
import { project } from "./projection";
import { compareSupplyShockFrames, createSupplyShockComparison } from "./shockComparison";
import { advanceValley, openValley, type SupplyShock } from "./valley";

const shock: SupplyShock = { city: "c0", good: "grain", startTurn: 12, endTurnExclusive: 24, capacityFactor: .1 };

it("projects matched actual trajectories and the exclusive expiry boundary", () => {
  const land = generateWorld(42);
  const settings = { ...shock, city: land.towns.find(t => !t.frontier)!.id };
  const next = createSupplyShockComparison(land, settings);
  let control = openValley(land), experiment = openValley(land);
  let changed = false;
  for (let turn = 1; turn <= 25; turn++) {
    const normal = advanceValley(control, turn, land);
    const disturbed = advanceValley(experiment, turn, land, settings);
    const row = next();
    expect(row.turn).toBe(turn);
    expect(row.phase).toBe(turn < 12 ? "before" : turn < 24 ? "shock" : "after");
    for (const [actual, frame] of [[row.control, project(normal)], [row.experiment, project(disturbed)]] as const) {
      const town = frame.settlements[settings.city]!;
      const market = frame.markets[settings.city]!.grain;
      expect(actual).toMatchObject({
        active: town.state === "active",
        price: town.state === "active" ? market.price : null,
        produced: market.produced,
        imported: market.imported,
        exported: market.exported,
        population: town.population,
        netMigration: town.netMigration,
      });
    }
    if (turn < 12) expect(row.control).toEqual(row.experiment);
    if (turn >= 12 && turn < 24) changed ||= row.control.produced !== row.experiment.produced;
    control = normal.world;
    experiment = disturbed.world;
  }
  expect(changed).toBe(true);
}, 120_000);

it("distinguishes a missing market price from zero and observes only the chosen good's partners", () => {
  const market: Market = { price: 2, produced: 3, imported: 4, exported: 5, supply: 0, demand: 0, traded: 0, stock: 0, used: 0 };
  const town: Settlement = {
    state: "active", founded: 0, netMigration: -2, population: 10, cash: 0, prosperity: 1,
    works: 1, stage: 0, growth: 0, coverage: { food: 1, cloth: 1, stone: 1, tools: 1 },
  };
  const markets = { c0: Object.fromEntries(["food", "grain", "wood", "stone", "iron", "copper", "tools", "cloth"].map(g => [g, market])) as Frame["markets"][string] };
  const control: Frame = {
    turn: 24, settlements: { c0: town }, markets, events: [], roadCapacity: [],
    cargo: [
      { from: "c2", to: "c0", good: "grain", quantity: 4 },
      { from: "c0", to: "c1", good: "grain", quantity: 3 },
      { from: "c0", to: "c1", good: "grain", quantity: 2 },
      { from: "c3", to: "c0", good: "food", quantity: 1 },
      { from: "c4", to: "c5", good: "grain", quantity: 1 },
    ],
  };
  const experiment: Frame = { ...control, settlements: { c0: { ...town, state: "ruins", population: 0 } } };
  const row = compareSupplyShockFrames(control, experiment, shock);
  expect(row.phase).toBe("after");
  expect(row.control).toEqual({ active: true, price: 2, produced: 3, imported: 4, exported: 5, partners: ["c1", "c2"], netMigration: -2, population: 10 });
  expect(row.experiment).toMatchObject({ active: false, price: null, population: 0 });
  expect(() => compareSupplyShockFrames(control, { ...control, turn: 23 }, shock)).toThrow(RangeError);
  expect(() => compareSupplyShockFrames(control, { ...control, settlements: {} }, shock)).toThrow(RangeError);
});
