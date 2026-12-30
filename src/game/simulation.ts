import { marketPriceKey } from "../simulation/phase6MarketPriceFormation";
import { generateWorld } from "./geography";
import { goods, type Cargo, type Frame } from "./model";
import { advanceValley, cityOf, goodId, openValley, pennies, type Land } from "./valley";

// Only the worker keeps the authoritative world. The atlas receives
// current-turn receipts and closing balances, never forecasts.
export function project({ world, context, settlements, roadCapacity, events }: ReturnType<typeof advanceValley>): Frame {
  const markets: Frame["markets"] = {};
  for (const local of world.markets.values()) {
    const city = cityOf(local.seed.regionKey);
    markets[city] = Object.fromEntries(goods.map(g => {
      const id = goodId(g);
      const totals = context.marketClearingAggregates.get(marketPriceKey(local.marketId, id));
      return [g, {
        price: local.priceByGood.get(id)! * pennies,
        supply: totals?.offeredQuantity ?? 0, demand: totals?.effectiveDemandQuantity ?? 0,
        traded: totals?.clearedQuantity ?? 0, produced: 0, stock: 0, used: 0,
        imported: 0, exported: 0,
      }];
    })) as Frame["markets"][string];
  }

  for (const output of context.productionExecutions!) {
    const unit = world.productionUnits.get(output.unitId)!;
    const local = markets[cityOf(unit.seed.regionKey)]!;
    const good = goods.find(g => goodId(g) === output.outputGoodId)!;
    local[good].produced += output.outputProducedQuantity;
    for (const g of goods) {
      const id = goodId(g);
      local[g].stock += (unit.outputInventory.get(id) ?? 0) + (unit.inputInventory.get(id) ?? 0);
      local[g].used += output.inputConsumedByGood[id] ?? 0;
    }
  }
  for (const execution of context.householdConsumptionExecutions!) {
    const household = world.cohorts.get(execution.cohortId)!;
    const local = markets[cityOf(household.seed.regionKey)]!;
    for (const g of goods) {
      local[g].used += execution.consumedByGood[goodId(g)] ?? 0;
    }
  }
  // Settlers carry their goods with them when a new cohort starts after
  // Phase 9. Stocks belong to the closing household, use to the consumer.
  for (const household of world.cohorts.values()) {
    const local = markets[cityOf(household.seed.regionKey)]!;
    for (const g of goods) local[g].stock += household.householdInventory.get(goodId(g)) ?? 0;
  }
  const cargo: Cargo[] = [];
  for (const shipment of world.shipments?.values() ?? []) {
    const good = goods.find(g => goodId(g) === shipment.goodId)!;
    const from = cityOf(world.regions.get(shipment.originRegionId)!.seed.key);
    const to = cityOf(world.regions.get(shipment.destinationRegionId)!.seed.key);
    markets[from]![good].exported += shipment.quantity;
    markets[to]![good].imported += shipment.quantity;
    cargo.push({ from, to, good, quantity: shipment.quantity });
  }
  return { turn: context.tick, markets, settlements, cargo, roadCapacity, events };
}

export function createSimulation(seed: number, land: Land = generateWorld(seed)) {
  let world = openValley(land);
  let turn = 0;
  return (): Frame => {
    const result = advanceValley(world, turn + 1, land);
    world = result.world;
    turn += 1;
    return project(result);
  };
}
