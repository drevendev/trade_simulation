import type { ProductionUnitId } from "../domain/id";
import type { ProductionUnitState as Unit } from "../simulation/worldState";
import { buildWorkshops, materials } from "./industrialCapital";
import { constructionTime, goods, inputs, type District, type Frame, type Good, type Plant } from "./model";
import { project } from "./projection";
import { advanceValley, cityOf, goodId, pennies, type Land, type Valley } from "./valley";

type Result = ReturnType<typeof advanceValley>;
type Project = NonNullable<District["project"]>;

interface Signal {
  margin: number;
  strength: number;
  shortage: number;
  losses: number;
  changed: number;
}

// Only the latest signals survive. Inventories, payroll, wallets and equipment
// belong to the existing actors, including while a workshop is suspended.
interface Council {
  leader: Good;
  signals: Record<Good, Signal>;
  project?: Project;
}

type State = Valley & { councils?: Record<string, Council> };
const byGood = <T>(read: (g: Good) => T) => Object.fromEntries(goods.map(g => [g, read(g)])) as Record<Good,T>;

function operatingAccounts({ world, context }: Result) {
  const accounts = new Map<ProductionUnitId, Plant>();
  for (const [id, u] of world.productionUnits) {
    accounts.set(id, { active: u.status === "ACTIVE", capital: u.installedCapital, workers: 0,
      utilized: 0, revenue: 0, purchases: 0, wages: 0, investment: 0 });
  }
  for (const run of context.productionExecutions!) {
    const p = accounts.get(run.unitId)!;
    p.workers = run.allocatedWorkerEquivalents;
    p.utilized = run.capitalBoundBatches ? run.realizedBatches / run.capitalBoundBatches : 0;
    if (run.realizedBatches + 1e-8 < run.plannedBatches) {
      if (run.realizedBatches === run.inputBoundBatches) p.limit = "inputs";
      else if (run.realizedBatches === run.laborBoundBatches) p.limit = "labour";
      else if (run.realizedBatches === run.resourceBoundBatches) p.limit = "deposit";
    }
  }
  for (const w of context.wageSettlements!) accounts.get(w.unitId)!.wages += w.grossWage * pennies;
  for (const tx of context.transactions) {
    if (tx.type !== "MARKET_SALE" && tx.type !== "TRADE_GOODS_SALE") continue;
    const paid = tx.moneyAmount! * pennies;
    if (tx.destination?.type === "PRODUCTION_UNIT") accounts.get(tx.destination.productionUnitId)!.revenue += paid;
    if (tx.source?.type === "PRODUCTION_UNIT") accounts.get(tx.source.productionUnitId)!.purchases += paid;
  }
  return accounts;
}

// A two-season observation period protects new settlements. Surplus and
// sustained unmet demand compete for a single local building site.
function propose(plants: District["plants"], signals: Council["signals"], tick: number) {
  let best = 0;
  let order: Project | undefined;
  for (const good of goods) {
    const p = plants[good], s = signals[good];
    if (!p.active || tick - s.changed < 12 || p.utilized < .55) continue;
    const pressure = s.shortage >= 4 ? Math.min(.6, s.shortage / 14) : 0;
    if (s.margin < .08 && !pressure) continue;
    const score = p.utilized * (Math.max(0, s.margin) + pressure);
    if (score <= best) continue;
    best = score;
    order = { good, start: tick, reason: pressure > s.margin ? "demand" : "surplus" };
  }
  return order;
}

export function advanceIndustry(previous: State, tick: number, land: Land) {
  const result = advanceValley(previous, tick, land);
  const frame = project(result);
  const accounts = operatingAccounts(result);
  const councils: Record<string, Council> = {};
  const districts: Record<string, District> = frame.industry = {};
  const orders = new Map<string, Good>();
  const units = new Map(result.world.productionUnits);
  const active = byGood(() => 0);
  const local = new Map<string, Record<Good, Unit>>();
  for (const unit of units.values()) {
    const city = cityOf(unit.seed.regionKey);
    const good = unit.seed.recipeId.slice("recipe:".length) as Good;
    if (!local.has(city)) local.set(city, {} as Record<Good, Unit>);
    local.get(city)![good] = unit;
    if (unit.status === "ACTIVE") active[good]++;
  }

  // Compare each town's per-capita output against the same industry across
  // the valley. Shipment shares distinguish export centres from local mills.
  const occupied = land.towns.filter(t => frame.settlements[t.id]!.state === "active");
  const population = occupied.reduce((n,t) => n + frame.settlements[t.id]!.population, 0);
  const output = byGood(g => occupied.reduce((n,t) => n + frame.markets[t.id]![g].produced, 0));
  for (const { id } of occupied) {
    const home = frame.settlements[id]!;
    const shops = local.get(id)!;
    const markets = frame.markets[id]!;
    const old = previous.councils?.[id];
    const plants = byGood(g => accounts.get(shops[g].productionUnitId)!);
    const signals = byGood(g => {
      const p = plants[g], m = markets[g], last = old?.signals[g];
      const costs = p.wages + p.purchases;
      const margin = (p.revenue - costs) / Math.max(1, costs, p.revenue);
      const relative = output[g] ? m.produced * population / (home.population * output[g]) : 0;
      const strength = relative + .65 * m.exported / Math.max(1, m.produced);
      const shortage = m.demand > m.traded * 1.08 + .01 || m.imported > .15 * m.produced + .01;
      const unsold = shops[g].outputInventory.get(goodId(g)) ?? 0;
      const loss = p.active && margin < -.12 && unsold > Math.max(.25, m.produced * .45);
      return {
        margin: last ? last.margin * .82 + margin * .18 : margin,
        strength: last ? last.strength * .87 + strength * .13 : strength,
        losses: loss ? (last?.losses ?? 0) + 1 : 0,
        shortage: shortage ? (last?.shortage ?? 0) + 1 : 0,
        changed: last?.changed ?? tick,
      };
    });
    const age = tick - home.founded;
    const stable = !result.world.frontier.sites[id]!.draining;
    let order = stable ? old?.project : undefined;
    if (order && tick - order.start >= constructionTime + 24) {
      plants[order.good].event = "cancelled";
      signals[order.good].changed = tick;
      order = undefined;
    }
    if (stable && !order && age >= 24 && age % 6 === 0) {
      order = propose(plants, signals, tick);
      if (order) plants[order.good].event = "building";
    }
    if (order && tick - order.start >= constructionTime) orders.set(id, order.good);

    // Decisions at close affect the next opening. Do not strand paid cargo
    // or suspend the last producer of a good. A town keeps at least six
    // workshops, and can mothball at most one at a review.
    if (stable && age >= 32 && age % 4 === 0) {
      let canClose = goods.filter(g => plants[g].active).length > 6;
      for (const g of goods) {
        const unit = shops[g], p = plants[g], s = signals[g];
        const waiting = tick - s.changed;
        if (!p.active) {
          if (waiting < 8 || s.shortage < 3) continue;
          p.active = true;
          active[g]++;
          p.event = "reopened";
          s.changed = tick;
        } else if (waiting >= 12 && order?.good !== g && s.losses >= 4 && s.margin < -.18 &&
            !frame.cargo.some(c => c.to === id && c.good in inputs[g])) {
          if (canClose && active[g] > 1 && s.losses >= 8) {
            p.active = false;
            active[g]--;
            canClose = false;
            p.event = "closed";
          } else if (p.capital > .25) {
            // Retire worn equipment without converting it back to stock.
            p.capital *= .95;
            p.event = "contracted";
          }
          if (p.event) s.changed = tick;
        }
        // Compete in the engine's next labour auction with bounded bids.
        const wageOffer = (.15 + s.margin * .072) * .35 + unit.wageOffer * .65;
        units.set(unit.productionUnitId, { ...unit, wageOffer, installedCapital: p.capital,
          status: p.active ? "ACTIVE" : "MOTHBALLED" });
      }
    }

    let leader = old?.leader ?? goods.reduce((a,b) => plants[a].capital >= plants[b].capital ? a : b);
    for (const g of goods) {
      if (plants[g].active && (!plants[leader].active || signals[g].strength > signals[leader].strength * 1.18)) leader = g;
    }
    councils[id] = { signals, leader };
    districts[id] = { plants, specialty: leader };
    if (order) councils[id]!.project = districts[id]!.project = order;
  }

  const built = buildWorkshops({ ...result.world, productionUnits: units }, tick, orders);
  for (const [id, receipt] of built.receipts) {
    const district = districts[id]!, council = councils[id]!;
    if (receipt.blocked) {
      council.project = district.project = { ...district.project!, delay: receipt.blocked };
      continue;
    }
    const p = district.plants[receipt.good];
    const unit = local.get(id)![receipt.good];
    p.capital = built.world.productionUnits.get(unit.productionUnitId)!.installedCapital;
    p.event = "expanded";
    p.investment = receipt.paid * pennies;
    council.signals[receipt.good].changed = tick;
    delete district.project;
    delete council.project;
    for (const g of Object.keys(materials) as (keyof typeof materials)[]) {
      const market = frame.markets[id]![g];
      market.stock -= materials[g];
      market.used += materials[g];
      district.plants[g].revenue += (receipt.sales[g] ?? 0) * pennies;
    }
    const home = [...built.world.cohorts.values()].find(c => cityOf(c.seed.regionKey) === id)!;
    frame.settlements[id]!.cash = [...home.wallet.values()].reduce((a,b) => a+b, 0) * pennies / home.seed.population;
  }
  const world: State = { ...built.world, councils };
  return { world, context: result.context, frame };
}
