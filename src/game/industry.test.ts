import { expect, it } from "vitest";
import { generateWorld } from "./geography";
import { advanceIndustry } from "./industry";
import { deliveries } from "./industryView";
import { addition, constructionWage, materials } from "./industrialCapital";
import { constructionTime, goods, type Frame } from "./model";
import { createSimulation } from "./simulation";
import { cityOf, goodId, openValley, pennies, type Valley } from "./valley";

const valid = (value: number) => Number.isFinite(value) && value >= 0;
const money = (unit: { wallet: ReadonlyMap<string, number> }) =>
  [...unit.wallet.values()].reduce((sum, n) => sum + n, 0) * pennies;

// Reconcile the unit's own wallet and equipment from the journal, before
// construction. Founders take a share of the post-trade balances with them.
function operatingClose(opening: Valley, { context, frame }: ReturnType<typeof advanceIndustry>) {
  const accounts = new Map([...opening.productionUnits].map(([id, u]) => [id, {
    cash: money(u), capital: u.installedCapital, revenue: 0, purchases: 0,
  }]));
  for (const tx of context.transactions) {
    if (!tx.moneyAmount) continue;
    const paid = tx.moneyAmount * pennies;
    if (tx.source?.type === "PRODUCTION_UNIT") {
      const source = accounts.get(tx.source.productionUnitId)!;
      source.cash -= paid;
      if (tx.type !== "WAGE_PAYMENT") source.purchases += paid;
    }
    if (tx.destination?.type === "PRODUCTION_UNIT") {
      const destination = accounts.get(tx.destination.productionUnitId)!;
      destination.cash += paid;
      destination.revenue += paid;
    }
  }
  for (const event of frame.events) {
    if (event.kind !== "founding") continue;
    const share = event.people / (frame.settlements[event.from]!.population + event.people);
    for (const [id, u] of opening.productionUnits) {
      if (cityOf(u.seed.regionKey) !== event.from) continue;
      const target = [...opening.productionUnits.values()].find(c =>
        cityOf(c.seed.regionKey) === event.to && c.seed.recipeId === u.seed.recipeId)!;
      const a = accounts.get(id)!, b = accounts.get(target.productionUnitId)!;
      b.cash += a.cash * share;
      b.capital += a.capital * share;
      a.cash *= 1-share;
      a.capital *= 1-share;
    }
  }
  return accounts;
}

function construction(city: string, { context, frame, world }: ReturnType<typeof advanceIndustry>, previous?: Frame) {
  const district = frame.industry![city]!;
  const finished = goods.filter(g => district.plants[g].event === "expanded");
  expect(finished.length).toBeLessThanOrEqual(1);
  const buyer = finished[0];
  if (buyer) {
    const order = previous?.industry?.[city]?.project;
    expect(order?.good).toBe(buyer);
    expect(frame.turn - order!.start).toBeGreaterThanOrEqual(constructionTime);
    expect(district.project).toBeUndefined();
  }
  if (district.project?.delay) expect(buyer).toBeUndefined();

  const sales = new Map<string, number>();
  let cost = buyer ? constructionWage * pennies : 0;
  for (const g of Object.keys(materials) as (keyof typeof materials)[]) {
    const market = frame.markets[city]![g];
    const id = goodId(g);
    const industrial = context.productionExecutions!.reduce((sum, run) =>
      cityOf(world.productionUnits.get(run.unitId)!.seed.regionKey) === city
        ? sum + (run.inputConsumedByGood[id] ?? 0) : sum, 0);
    const home = context.householdConsumptionExecutions!.find(h =>
      cityOf(world.cohorts.get(h.cohortId)!.seed.regionKey) === city);
    const otherUse = industrial + (home?.consumedByGood[id] ?? 0);
    // Builders consume self-supplied materials too, but never pay themselves.
    expect(market.used - otherUse).toBeCloseTo(buyer ? materials[g] : 0, 8);
    if (buyer && buyer !== g) {
      const paid = market.price * materials[g];
      sales.set(g, paid);
      cost += paid;
    }
  }
  return { buyer, cost, sales };
}

// Count each physical holding once, including goods still on a road and
// inventories in shuttered workshops. Never use displayed stocks as the oracle.
function balances(world: Valley) {
  const units = [...world.productionUnits.values()];
  const households = [...world.cohorts.values()];
  const states = [...world.states.values()];
  const wallets = [
    ...[...units, ...households].map(actor => actor.wallet),
    ...[...world.clans.values(), ...states].map(actor => actor.treasury),
  ];
  const cash = wallets.flatMap(wallet => [...wallet.values()]);
  expect(cash.every(valid)).toBe(true);
  const inventories = [
    ...units.flatMap(u => [u.inputInventory, u.outputInventory, u.investmentInventory]),
    ...households.map(h => h.householdInventory),
    ...states.map(s => s.publicInventory),
  ];
  expect(inventories.every(inv => [...inv.values()].every(valid))).toBe(true);
  const stock = goods.map(g => {
    const id = goodId(g);
    let total = inventories.reduce((sum, inv) => sum + (inv.get(id) ?? 0), 0);
    for (const lot of world.shipments!.values()) if (lot.goodId === id) total += lot.quantity;
    return total;
  });
  return { cash: cash.reduce((sum, amount) => sum + amount, 0), stock };
}

it("replays 100 turns of industry with real payroll, construction, settlement and delivery", () => {
  const land = generateWorld(42);
  let world = openValley(land);
  const { cash, stock } = balances(world);
  const replay = createSimulation(42, land, { industry: true });
  const baseline = createSimulation(42, land);
  const events = new Set<string>();
  let payroll = 0, deliveries = 0, investment = 0;
  let delayed = false, switched = false, changedOutput = false;
  let previous: Frame | undefined;

  for (let turn = 1; turn <= 100; turn++) {
    const result = advanceIndustry(world, turn, land);
    const { frame, context, world: next } = result;
    expect(frame.turn).toBe(turn);
    expect(frame).toEqual(replay());
    if (!changedOutput) {
      const ordinary = baseline();
      expect(ordinary.industry).toBeUndefined();
      if (turn <= 24) expect(frame.markets).toEqual(ordinary.markets);
      changedOutput = land.towns.some(({ id }) => goods.some(g =>
        frame.markets[id]![g].produced !== ordinary.markets[id]![g].produced));
    }
    const accounts = operatingClose(world, result);
    const builds = new Map<string, ReturnType<typeof construction>>();
    const after = balances(next);
    expect(after.cash).toBeCloseTo(cash, 5);
    const markets = Object.values(frame.markets);
    for (const [i, g] of goods.entries()) {
      // The atlas includes materials consumed on construction sites in use.
      // Perishable household stocks can also spoil without being consumed.
      const spoiled = context.householdConsumptionExecutions!.reduce(
        (sum, h) => sum + (h.spoiledByGood[goodId(g)] ?? 0), 0);
      stock[i] = stock[i]! + markets.reduce((sum, m) => sum + m[g].produced - m[g].used, 0) - spoiled;
      expect(after.stock[i], g + " at turn " + turn).toBeCloseTo(stock[i]!, 6);
    }

    expect(Object.values(frame.settlements).reduce((sum, s) => sum + s.netMigration, 0)).toBe(0);
    for (const [id, home] of world.cohorts) {
      const city = cityOf(home.seed.regionKey);
      const s = frame.settlements[city]!;
      expect(s.population).toBe(home.seed.population + s.growth + s.netMigration);
      expect(next.cohorts.get(id)!.seed.population).toBe(s.population);
      if (s.state === "active") {
        const district = frame.industry![city]!;
        expect(district.plants[district.specialty].active).toBe(true);
        const last = previous?.industry?.[city];
        if (last && last.specialty !== district.specialty) switched = true;
        if (district.project?.delay) delayed = true;
        builds.set(city, construction(city, result, previous));
      }
    }
    for (const [id, unit] of next.productionUnits) {
      const city = cityOf(unit.seed.regionKey);
      if (frame.settlements[city]!.state !== "active") continue;
      const good = goods.find(g => unit.seed.recipeId === "recipe:" + g)!;
      const plant = frame.industry![city]!.plants[good];
      const last = previous?.industry?.[city]?.plants[good];
      const account = accounts.get(id)!, build = builds.get(city)!;
      const sale = build.sales.get(good) ?? 0, bill = good === build.buyer ? build.cost : 0;
      expect(plant.investment).toBeCloseTo(bill, 8);
      expect(plant.revenue).toBeCloseTo(account.revenue + sale, 8);
      expect(plant.purchases).toBeCloseTo(account.purchases, 8);
      expect(money(unit)).toBeCloseTo(account.cash + sale - bill, 6);
      const equipment = plant.event === "contracted" ? account.capital * .95 :
        plant.event === "expanded" ? account.capital + addition : account.capital;
      expect(unit.installedCapital).toBeCloseTo(equipment, 8);
      if (plant.event === "closed" || plant.event === "reopened") {
        expect(plant.active).toBe(plant.event === "reopened");
        expect(last!.active).toBe(!plant.active);
      }
      if (last?.event === "closed") {
        expect(plant.workers).toBe(0);
        expect(frame.markets[city]![good].produced).toBe(0);
      }
      if (last?.event === "reopened") expect(plant.workers).toBeGreaterThan(0);
      expect(plant.active).toBe(unit.status === "ACTIVE");
      expect(plant.capital).toBeCloseTo(unit.installedCapital, 8);
      expect([plant.capital, plant.revenue, plant.purchases, plant.investment,
        plant.wages, plant.workers, plant.utilized].every(valid)).toBe(true);
      expect(plant.utilized).toBeLessThanOrEqual(1 + 1e-8);
      const wages = context.wageSettlements!.reduce((sum, w) => sum + (w.unitId === id ? w.grossWage : 0), 0);
      const workers = context.laborAllocations!.reduce((sum, a) => sum + (a.unitId === id ? a.workerEquivalents : 0), 0);
      expect(plant.wages).toBeCloseTo(wages * pennies, 6);
      expect(plant.workers).toBeCloseTo(workers, 6);
      payroll += plant.wages;
      investment += plant.investment;
      if (plant.event) events.add(plant.event);
    }

    const arrivals = context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY");
    expect(arrivals).toHaveLength(world.shipments!.size);
    for (const lot of world.shipments!.values()) {
      const receipt = arrivals.find(tx => tx.bundleId === "tb:delivery:" + lot.id);
      expect(receipt).toMatchObject({
        destination: lot.beneficialOwner, goodId: lot.goodId, quantity: lot.quantity,
        reason: "IN_TRANSIT_TO_" + lot.destinationInventoryBucket + "_STOCK:" + lot.id,
      });
      deliveries++;
    }
    previous = frame;
    world = next;
  }
  expect(deliveries).toBeGreaterThan(0);
  expect(payroll).toBeGreaterThan(0);
  expect(investment).toBeGreaterThan(0);
  expect(changedOutput).toBe(true);
  expect(switched).toBe(true);
  expect(delayed).toBe(true);
  for (const event of ["building", "expanded", "contracted", "closed", "reopened", "cancelled"]) {
    expect(events).toContain(event);
  }
}, 120_000);

it("counts arrivals once, omits cargo in flight and resets the trading interval at resettlement", () => {
  const step = createSimulation(42, undefined, { industry:true });
  const past = Array.from({ length: 15 }, step);
  for (const f of past) {
    f.markets.c0!.iron.produced = 5;
    f.cargo = [{ from:"c1", to:"c0", good:"iron", quantity:f.turn },
      { from:"c0", to:"c2", good:"iron", quantity:1 }];
  }
  const trade = deliveries(past,"c0","iron");
  expect(trade).toMatchObject({ turns:12, local:60, imported:102, exported:12 });
  expect(trade.received.get("c1")).toBe(14);
  expect(trade.sent.get("c2")).toBe(14);
  past[14]!.settlements.c0!.founded = 14;
  expect(deliveries(past,"c0","iron")).toMatchObject({ turns:1, local:5, imported:14, exported:1 });
});
