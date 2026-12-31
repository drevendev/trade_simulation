import type { WorldState } from "../simulation/worldState";
import type { City, MoveEvidence, Settlement, WorldEvent } from "./model";
import type { Land, Valley } from "./valley";

// Only the decisions that bridge turns live here. The engine's actor
// registries remain the sole owners of people, money, capital and goods.
interface Site {
  state: Settlement["state"];
  founded: number;
  distress: number;
  mobility: number;
  lastWorks: number;
  draining: boolean;
  exitDecision?: MoveEvidence;
}

export interface Frontier {
  readonly sites: Record<City, Site>;
  readonly roads: { factor: number; work: number }[];
}

export const initialWorks = (capacity: number) => .1 + .26 * (capacity - 78) / 67;

export function initialFrontier({ towns, roads }: Land): Frontier {
  const sites: Frontier["sites"] = {};
  for (const t of towns) {
    sites[t.id] = { state: t.frontier ? "wild" : "active", founded: 0,
      distress: 0, mobility: 0, lastWorks: t.frontier ? 0 : initialWorks(t.population), draining: false };
  }
  return { sites, roads: roads.map(({ from, to, distance }) => ({
    factor: sites[from]!.state === "active" && sites[to]!.state === "active"
      ? Math.max(.4, .8 - distance / 2200) : 0,
    work: 0,
  })) };
}

// Split each existing stock exactly once. A final departure moves the
// entire balance, including the last fraction of a unit.
export function splitStock<K>(from: ReadonlyMap<K, number>, to: ReadonlyMap<K, number>, fraction: number) {
  const left = new Map(from), right = new Map(to);
  for (const [k, balance] of from) {
    const carried = balance * fraction;
    left.set(k, balance - carried);
    right.set(k, (to.get(k) ?? 0) + carried);
  }
  return [left, right] as const;
}

const building = (s: Settlement) => Math.min(s.coverage.stone, s.coverage.tools);
const empty = (site: Site): Settlement => ({
  state: site.state, founded: site.founded, population: 0, cash: 0, netMigration: 0,
  prosperity: 0, works: 0, stage: 0, growth: 0,
  coverage: { food: 0, stone: 0, tools: 0, cloth: 0 },
});

// Run at close, after the canonical tick has delivered old orders, settled
// current sales and consumed household supplies. Never repoint a shipment
// or move an actor's ID to a new region.
export function advanceFrontier(world: WorldState, previous: Frontier, land: Land,
  towns: Record<City, Settlement>, tick: number) {
  const sites = Object.fromEntries(Object.entries(previous.sites).map(([id, site]) => [id, { ...site }]));
  const roads = previous.roads.map(road => ({ ...road }));
  const cohorts = new Map(world.cohorts), regions = new Map(world.regions);
  const productionUnits = new Map(world.productionUnits);
  const events: WorldEvent[] = [];
  const plots = new Map(land.towns.map(t => [t.id, t]));
  const region = (id: City) => "region:" + id;
  const homes = new Map([...world.cohorts.values()].map(c => [c.seed.regionKey, c]));
  const active = (id: City) => sites[id]!.state === "active";
  const prices = new Map([...world.markets.values()].map(m => [m.seed.regionKey, m.priceByGood]));
  const shipments = [...world.shipments?.values() ?? []].map(s => ({
    from: world.regions.get(s.originRegionId)!.seed.key,
    to: world.regions.get(s.destinationRegionId)!.seed.key, quantity: s.quantity,
  }));
  const occupied = new Set<City>();
  const score = (id: City) => {
    const s = towns[id]!;
    return s.prosperity + .4 * s.works - .25 * s.population / plots.get(id)!.population;
  };
  for (const { id } of land.towns) {
    const site = sites[id]!;
    const s = towns[id] ??= empty(site);
    if (!active(id)) continue;
    // Healthy settlements can pay off earlier periods of neglect.
    site.distress = Math.max(0, site.distress + .78 - s.prosperity + .24 * (.15 - s.works));
    if (Math.abs(site.lastWorks - s.works) >= .2) {
      events.push({ kind: s.works > site.lastWorks ? "growth" : "decline", from: id, to: id,
        people: 0, reason: s.works > site.lastWorks ? "supply" : "upkeep" });
      site.lastWorks = s.works;
    }
  }

  // Carry household property pro rata. When founding, local owners also
  // transfer part of each workshop to the new site, including its inputs.
  // Abandoned workshops remain the owners of their frozen inventories.
  function move(from: City, to: City, people: number, reason: WorldEvent["reason"], decision?: MoveEvidence) {
    const a = towns[from]!, b = towns[to]!;
    const leaving = people === a.population, settling = b.population === 0;
    const founding = b.state === "wild";
    const share = people / a.population;
    const source = homes.get(region(from))!, target = homes.get(region(to))!;
    const [wallet, arrivingCash] = splitStock(source.wallet, target.wallet, share);
    const [inventory, arrivingGoods] = splitStock(source.householdInventory, target.householdInventory, share);
    cohorts.set(source.cohortId, { ...source, wallet, householdInventory: inventory });
    cohorts.set(target.cohortId, { ...target, wallet: arrivingCash, householdInventory: arrivingGoods });
    events.push({ from, to, people, reason, ...(decision && { decision }), kind: leaving ? "abandonment" :
      !settling ? "migration" : founding ? "founding" : "return" });
    occupied.add(from);
    occupied.add(to);
    a.netMigration -= people;
    b.netMigration += people;
    b.prosperity = (b.prosperity * b.population + a.prosperity * people) / (b.population + people);
    a.population -= people;
    b.population += people;
    if (leaving) {
      delete sites[from]!.exitDecision;
      sites[from] = { ...sites[from]!, state: "ruins", distress: 0, mobility: 0, lastWorks: 0, draining: false };
      towns[from] = { ...empty(sites[from]!), netMigration: -people, growth: a.growth };
    }
    if (settling) {
      b.state = "active";
      b.founded = tick;
      sites[to] = { ...sites[to]!, state: "active", founded: tick };
    }
    if (!settling && !leaving) return;
    for (const [id, unit] of productionUnits) {
      if (unit.seed.regionKey !== region(from)) continue;
      if (leaving) {
        productionUnits.set(id, { ...unit, status: "MOTHBALLED" });
        continue;
      }
      const newUnit = [...productionUnits.values()].find(u =>
        u.seed.regionKey === region(to) && u.seed.recipeId === unit.seed.recipeId)!;
      if (!founding) {
        // A returning population reopens the existing plant only.
        productionUnits.set(newUnit.productionUnitId, { ...newUnit, status: "ACTIVE" });
        continue;
      }
      const [oldCash, newCash] = splitStock(unit.wallet, newUnit.wallet, share);
      const [oldInputs, newInputs] = splitStock(unit.inputInventory, newUnit.inputInventory, share);
      const [oldOutputs, newOutputs] = splitStock(unit.outputInventory, newUnit.outputInventory, share);
      const capital = unit.installedCapital * share;
      productionUnits.set(id, { ...unit, wallet: oldCash, inputInventory: oldInputs, outputInventory: oldOutputs,
        installedCapital: unit.installedCapital - capital });
      productionUnits.set(newUnit.productionUnitId, { ...newUnit, status: "ACTIVE", wallet: newCash,
        inputInventory: newInputs, outputInventory: newOutputs, installedCapital: newUnit.installedCapital + capital });
    }
  }

  // A persistent difference in prospects attracts families. Keep a
  // departing settlement addressable until every paid shipment has arrived.
  for (const { id } of land.towns) {
    if (!active(id) || occupied.has(id)) continue;
    const site = sites[id]!, s = towns[id]!;
    const neighbours = land.roads.flatMap((r,i) => !roads[i]!.factor ? [] : r.from === id ? [r.to] : r.to === id ? [r.from] : [])
      .filter(c => active(c) && !occupied.has(c) && !sites[c]!.draining)
      .sort((a,b) => score(b) - score(a));
    const to = neighbours[0];
    if (!to) { site.draining = false; delete site.exitDecision; continue; }
    const gap = score(to) - score(id);
    const failing = site.distress > 9 && s.works < .08 && s.population < plots.get(id)!.population * .8;
    if (site.draining || (failing && gap > .08) || s.population < 12) {
      // Final deliveries can postpone departure. Keep the original trigger
      // even if the town's circumstances change before those goods arrive.
      if (!site.draining) site.exitDecision = {
        trigger: s.population < 12 ? "population" : "distress",
        turn: tick, distress: site.distress, works: s.works, population: s.population, gap,
      };
      site.draining = true;
      if (!shipments.some(lot => lot.from === region(id) || lot.to === region(id))) {
        move(id, to, s.population, "upkeep", site.exitDecision);
      }
      continue;
    }
    site.mobility = Math.max(0, site.mobility + gap - .14);
    if (site.mobility >= 3 && gap > .14) {
      move(id, to, Math.max(2, Math.round(.06 * s.population)), s.coverage.food < .8 ? "supply" : "jobs", {
        trigger: "prospects", gap, mobility: site.mobility,
        fromProsperity: s.prosperity, toProsperity: towns[to]!.prosperity,
      });
      site.mobility = 0;
    }
  }

  // Road building competes for local maintenance effort. A feeder track
  // into unsettled land requires both families and building supplies.
  land.roads.forEach(({ from, to, distance }, i) => {
    const road = roads[i]!;
    const a = towns[from]!, b = towns[to]!;
    if (!active(from) || !active(to)) {
      if (road.factor) {
        events.push({ kind: "disuse", from, to, people: 0, reason: "upkeep" });
        road.factor = road.work = 0;
      }
      if (active(from) === active(to) || occupied.has(from) || occupied.has(to)) return;
      const source = active(from) ? from : to, target = source === from ? to : from;
      const home = towns[source]!, plot = plots.get(target)!;
      if (sites[source]!.draining || home.population < 65) return;
      const advantage = Math.max(...Object.values(plot.resources));
      const crowding = home.population / plots.get(source)!.population;
      const pressure = Math.max(0, crowding - .7 + .6 * advantage - distance / 1600);
      road.work += pressure * building(home);
      if (road.work < 18) return;
      move(source, target, Math.round(home.population * .3), advantage > .65 ? "resources" : "land");
      road.factor = .4;
      road.work = 0;
      events.push({ kind: "road", from: source, to: target, people: 0, reason: "land" });
      return;
    }
    const volume = shipments.reduce((sum, lot) => sum + (
      lot.from === region(from) && lot.to === region(to) || lot.from === region(to) && lot.to === region(from)
        ? lot.quantity : 0), 0);
    const effort = (building(a) + building(b)) / 2;
    if (!road.factor) {
      const spread = Math.max(...[...prices.get(region(from))!].map(([g, p]) =>
        Math.abs(Math.log(p / prices.get(region(to))!.get(g)!))));
      road.work += effort * Math.min(1, spread);
      if (road.work > distance / 35) {
        road.factor = .4;
        road.work = 0;
        events.push({ kind: "road", from, to, people: 0, reason: "trade" });
      }
    } else {
      const target = .4 + .25 * (a.works + b.works) + .2 * Math.min(1, volume / 5) + .2 * effort - distance / 2400;
      road.factor = Math.min(1, Math.max(.4, road.factor + .045 * (target - road.factor)));
      road.work = volume > 0 ? 0 : road.work + (1 - effort);
      if (road.work > 24) {
        road.factor = road.work = 0;
        events.push({ kind: "disuse", from, to, people: 0, reason: "trade" });
      }
    }
  });

  for (const [id, cohort] of cohorts) {
    const s = towns[cohort.seed.regionKey.slice("region:".length)]!;
    cohorts.set(id, { ...cohort, seed: { ...cohort.seed, population: s.population, prosperityEma: s.prosperity } });
  }
  for (const [id, site] of regions) {
    const s = towns[site.seed.key.slice("region:".length)]!;
    regions.set(id, { ...site, seed: { ...site.seed, settlementLevel: s.works } });
  }
  const next: Valley = { ...world, cohorts, regions, productionUnits, frontier: { sites, roads } };
  return { world: next, events };
}
