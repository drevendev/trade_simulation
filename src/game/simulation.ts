import { marketPriceKey } from "../simulation/phase6MarketPriceFormation";
import { cities, goods, type Frame } from "./model";
import { advanceValley, cityOf, goodId, openValley } from "./valley";

// One-way view of the committed turn. No projected number feeds back into the
// economy. Only the worker retains the authoritative world for the next turn.
function project({ world, context }: ReturnType<typeof advanceValley>): Frame {
  const cash = { capital: 0, forest: 0, forge: 0, farm: 0 };
  const markets = Object.fromEntries(cities.map(c => [c, {}])) as Frame["markets"];
  for (const local of world.markets.values()) {
    const city = cityOf(local.seed.regionKey);
    for (const g of goods) {
      const id = goodId(g);
      const totals = context.marketClearingAggregates.get(marketPriceKey(local.marketId, id));
      markets[city][g] = {
        price: local.priceByGood.get(id)!,
        supply: totals?.offeredQuantity ?? 0, demand: totals?.effectiveDemandQuantity ?? 0,
        traded: totals?.clearedQuantity ?? 0, produced: 0, stock: 0, satisfaction: 0,
        imported: 0, exported: 0,
      };
    }
  }

  for (const output of context.productionExecutions!) {
    const unit = world.productionUnits.get(output.unitId)!;
    const city = cityOf(unit.seed.regionKey);
    const good = goods.find(g => goodId(g) === output.outputGoodId)!;
    const market = markets[city][good];
    market.produced += output.outputProducedQuantity;
    market.stock += unit.outputInventory.get(output.outputGoodId) ?? 0;
  }
  // One household cohort in each city, one settlement currency.
  for (const consumption of context.householdConsumptionExecutions!) {
    const household = world.cohorts.get(consumption.cohortId)!;
    const city = cityOf(household.seed.regionKey);
    cash[city] = [...household.wallet.values()].reduce((a, b) => a + b, 0) / household.seed.population;
    for (const g of goods) {
      const category = world.definitionRegistry.goods[goodId(g)]!.consumerNeedCategory;
      markets[city][g].satisfaction = consumption.categories.find(c => c.categoryId === category)!.coverage;
    }
  }
  // Both ends count this turn's paid dispatch. Cargo arrives on the next turn.
  for (const shipment of world.shipments?.values() ?? []) {
    const good = goods.find(g => goodId(g) === shipment.goodId)!;
    const from = cityOf(world.regions.get(shipment.originRegionId)!.seed.key);
    const to = cityOf(world.regions.get(shipment.destinationRegionId)!.seed.key);
    markets[from][good].exported += shipment.quantity;
    markets[to][good].imported += shipment.quantity;
  }
  return { turn: context.tick, markets, cash };
}

export function createSimulation(seed: number) {
  let world = openValley(seed);
  let turn = 0;
  return (): Frame => {
    const result = advanceValley(world, turn + 1);
    world = result.world;
    turn += 1;
    return project(result);
  };
}
