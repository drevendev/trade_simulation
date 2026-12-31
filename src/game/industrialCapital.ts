import type { GoodId, ProductionUnitId } from "../domain/id";
import { applyCapitalFormationTransition, planCapitalFormationPhase12 } from "../simulation/capitalFormation";
import {
  applyConservingTradeMoneyLegs, sumObservableTradeMoneyAmounts, type Phase7TradeMoneyLeg,
} from "../simulation/phase7TradeMoneyLegs";
import type { Good } from "./model";
import type { Valley } from "./valley";

export const addition = .125;
export const materials = { wood: .5, stone: .25, tools: .125 } as const;
export const constructionWage = .075;
type Material = keyof typeof materials;
const bundle = (Object.keys(materials) as Material[]).map(good => ({
  good, id: ("good:" + good) as GoodId, quantity: materials[good],
}));
const coefficients = Object.fromEntries(bundle.map(({ id, quantity }) => [id, quantity / addition]));

export interface BuildReceipt {
  good: Good;
  paid: number;
  blocked?: "cash" | Material;
  sales: Partial<Record<Good, number>>;
}

// One order per city. Only the local workshops' unsold OUTPUT is available.
// No buyer, supplier or household participates in another city's order.
export function buildWorkshops(world: Valley, tick: number, orders: ReadonlyMap<string, Good>) {
  const receipts = new Map<string, BuildReceipt>();
  const payments: Phase7TradeMoneyLeg[] = [];
  const builders = new Set<ProductionUnitId>();
  const units = new Map(world.productionUnits);
  const epsilon = world.simulationConfig.numeric.quantityEpsilon ?? 1e-9;
  const changedStock = (before: number, delta: number) => {
    const after = before + delta;
    if (!Number.isFinite(after) || after < 0 || before === after || Math.abs(after - before - delta) > epsilon) {
      throw new Error("Unrepresentable construction stock transfer");
    }
    return after;
  };
  for (const [city, good] of orders) {
    const site = world.frontier.sites[city];
    if (site?.state !== "active" || site.draining) continue;
    const key = "region:" + city;
    const home = [...world.cohorts.values()].find(c => c.seed.regionKey === key)!;
    const market = [...world.markets.values()].find(m => m.seed.regionKey === key)!;
    const currencyId = [...world.regions.values()].find(r => r.seed.key === key)!.settlementCurrencyId;
    const local = [...world.productionUnits.values()].filter(u => u.seed.regionKey === key);
    const shop = (g: Good) => local.find(u => u.seed.recipeId === "recipe:" + g)!;
    const buyer = shop(good);
    if (buyer.status !== "ACTIVE" || !home.seed.population) continue;
    const sources = bundle.map(item => ({ ...item, seller: shop(item.good) }));
    const missing = sources.find(({ seller, id, quantity }) =>
      seller.status !== "ACTIVE" || (seller.outputInventory.get(id) ?? 0) < quantity);
    if (missing) {
      receipts.set(city, { good, paid: 0, sales: {}, blocked: missing.good });
      continue;
    }

    const from = { type: "PRODUCTION_UNIT" as const, productionUnitId: buyer.productionUnitId };
    const sales: BuildReceipt["sales"] = {};
    const legs: Phase7TradeMoneyLeg[] = [{
      legId: city + ":labor", from, to: { type: "COHORT", cohortId: home.cohortId },
      currencyId, amount: constructionWage,
    }];
    for (const { good: material, id, seller, quantity } of sources) {
      if (seller === buyer) continue;
      const amount = quantity * market.priceByGood.get(id)!;
      sales[material] = amount;
      legs.push({ legId: city + ":" + material, from, amount, currencyId,
        to: { type: "PRODUCTION_UNIT", productionUnitId: seller.productionUnitId } });
    }
    const paid = sumObservableTradeMoneyAmounts(legs.map(l => l.amount),
      world.simulationConfig.numeric.moneyEpsilon ?? 1e-9);
    if ((buyer.wallet.get(currencyId) ?? 0) < paid) {
      receipts.set(city, { good, paid: 0, sales: {}, blocked: "cash" });
      continue;
    }

    const investmentInventory = new Map(buyer.investmentInventory);
    for (const { id, seller, quantity } of sources) {
      const outputInventory = new Map(seller.outputInventory);
      outputInventory.set(id, changedStock(outputInventory.get(id)!, -quantity));
      units.set(seller.productionUnitId, { ...seller, outputInventory });
      investmentInventory.set(id, changedStock(investmentInventory.get(id) ?? 0, quantity));
    }
    // Read back the current unit so a self-supplier retains its OUTPUT debit.
    units.set(buyer.productionUnitId, { ...units.get(buyer.productionUnitId)!, investmentInventory });
    builders.add(buyer.productionUnitId);
    payments.push(...legs);
    receipts.set(city, { good, paid, sales });
  }
  if (!builders.size) return { world, receipts };

  // Conversion rates apply solely to completed projects. Keep the opening
  // recipe registry for planning, which must not order the bundle again.
  const recipes = Object.fromEntries(Object.entries(world.definitionRegistry.recipes)
    .map(([id, recipe]) => [id, { ...recipe, investmentGoodsPerCapitalUnit: coefficients }]));
  const paid = applyConservingTradeMoneyLegs({ ...world, productionUnits: units }, payments);
  const staged = { ...paid, definitionRegistry: { ...world.definitionRegistry, recipes } };
  const { executions } = planCapitalFormationPhase12({ world: staged, tick });
  const formed = applyCapitalFormationTransition(staged, executions, tick);
  const productionUnits = new Map(paid.productionUnits);
  for (const execution of executions) {
    const building = builders.has(execution.unitId);
    if (execution.capitalBuilt !== (building ? addition : 0) || execution.depreciationUnits !== 0) {
      throw new Error("Unexpected capital change in " + execution.unitId);
    }
    if (building) {
      const expected = changedStock(execution.openingInstalledCapital, addition);
      if (execution.installedCapitalNext !== expected) throw new Error("Construction addition mismatch");
      productionUnits.set(execution.unitId, formed.productionUnits.get(execution.unitId)!);
    }
  }
  return { world: { ...world, productionUnits, cohorts: paid.cohorts,
    lastCapitalFormationTransitionTick: formed.lastCapitalFormationTransitionTick }, receipts };
}
