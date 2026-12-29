import { repriceGoodInPhase6 } from "../simulation/marketPricing";
import { ZERO_EXPECTATION } from "../simulation/phase6MarketPriceFormation";

export const cities = ["capital", "forest", "forge", "farm"] as const;
export const goods = ["grain", "wood", "tools"] as const;
export type City = typeof cities[number];
export type Good = typeof goods[number];
export const goal = 2000;
export const lastDay = 30;
export const capacity = 3;
const wagonLimit = 50;

type Market = { price: number; stock: number; demand: number; history: number[] };
type ByMarket<T> = Record<City, Record<Good, T>>;

export type Trip = {
  from: City;
  to: City;
  good: Good;
  qty: number;
  depart: number;
  arrival: number;
  cost: number;
  revenue: number | null;
  estimate: number;
};

export type Game = { day: number; cash: number; markets: ByMarket<Market>; trips: Trip[] };

type Quote = {
  cost: number;
  freight: number;
  estimate: number;
  days: number;
  max: number;
  reason: "same" | "stock" | "funds" | "full" | "late" | "quantity" | null;
};

// Prototype scenario. Local costs and typical daily consumption drive production.
// The only cash account simulated here is the player's trading company.
const profile: ByMarket<[unitCost: number, dailyUse: number]> = {
  capital: { grain: [13, 31], wood: [16, 27], tools: [23, 17] },
  forest:  { grain: [12, 18], wood: [12, 24], tools: [23, 14] },
  forge:   { grain: [13, 22], wood: [16, 24], tools: [18, 18] },
  farm:    { grain: [9, 29], wood: [15, 18], tools: [22, 16] },
};

function eachMarket<T>(value: (city: City, good: Good) => T): ByMarket<T> {
  return Object.fromEntries(cities.map(city => [
    city, Object.fromEntries(goods.map(good => [good, value(city, good)])),
  ])) as ByMarket<T>;
}

export function newGame(): Game {
  // Run ten actual market days before opening so charts use the same pricing as play.
  const markets = eachMarket((city, good) => {
    const [price, demand] = profile[city][good];
    return { price, demand, stock: 2 * demand, history: [price] };
  });
  let game: Game = { day: -9, cash: 1000, markets, trips: [] };
  while (game.day < 1) game = advance(game);
  return game;
}

const daysToCapital = { capital: 0, forest: 1, forge: 2, farm: 1 };

export function duration(from: City, to: City): number {
  return from === to ? 0 : daysToCapital[from] + daysToCapital[to];
}

export function quote(game: Game, from: City, to: City, good: Good, qty: number): Quote {
  const days = duration(from, to);
  const source = game.markets[from][good];
  const rate = 1 + days;
  const affordable = Math.floor(game.cash / (source.price + rate));
  const max = Math.min(wagonLimit, source.stock, affordable);
  const valid = Number.isInteger(qty) && qty > 0 && qty <= wagonLimit;
  const freight = valid ? rate * qty : 0;
  const cost = valid ? source.price * qty + freight : 0;
  const estimate = valid ? game.markets[to][good].price * qty : 0;
  let reason: Quote["reason"] = null;
  if (from === to) reason = "same";
  else if (game.day + days > lastDay) reason = "late";
  else if (game.trips.filter(t => t.revenue === null).length >= capacity) reason = "full";
  else if (!valid) reason = "quantity";
  else if (qty > source.stock) reason = "stock";
  else if (qty > affordable) reason = "funds";
  return { cost, freight, estimate, days, max, reason };
}

export function dispatch(game: Game, from: City, to: City, good: Good, qty: number): Game {
  const { cost, estimate, days, reason } = quote(game, from, to, good, qty);
  if (reason) return game;
  const source = game.markets[from];
  const market = { ...source[good], stock: source[good].stock - qty };
  const trip: Trip = {
    from, to, good, qty, depart: game.day, arrival: game.day + days, cost, estimate, revenue: null,
  };
  return {
    ...game,
    cash: game.cash - cost,
    markets: { ...game.markets, [from]: { ...source, [good]: market } },
    trips: [...game.trips, trip],
  };
}

// Stagger the demand cycle across markets. Producers respond to yesterday's
// price and a separate supply cycle. Quantities and posted prices are whole units.
const cycle = [0, 10, 18, 8, -8, -16, -12, -4, 8, 14, -10, -12];
function nextMarket(market: Market, city: City, good: Good, day: number, imports: number): Market {
  const [unitCost, dailyUse] = profile[city][good];
  const phase = day + cycle.length + 3 * cities.indexOf(city) + 2 * goods.indexOf(good);
  const variation = (offset: number) => cycle[(phase + offset) % cycle.length]! / 100;
  const demand = Math.round(dailyUse * (1 + variation(0)));
  const production = Math.max(0, Math.round(
    dailyUse * (1 + 1.35 * (market.price / unitCost - 1) + variation(4)),
  ));
  const supply = production + imports;
  const stock = Math.max(0, market.stock + supply - demand);
  // Use today's demand as the inventory coverage baseline (no stored EMA).
  const price = Math.round(repriceGoodInPhase6(
    market.price, demand, supply, stock, ZERO_EXPECTATION, 1e-9, {
      shortageSignalWeight: 0.4,
      inventorySignalWeight: 0.6,
      basePriceAdjustmentSpeed: 0.27,
      maxAbsoluteLogPriceMovePerTick: 0.24,
      targetInventoryCoverageTicks: 2,
      minimumPrice: unitCost * 0.55,
      maximumPrice: unitCost * 1.6,
    },
  ));
  return { price, stock, demand, history: [...market.history, price] };
}

export function advance(game: Game): Game {
  if (game.day >= lastDay) return game;
  const day = game.day + 1;
  // Pool deliveries before setting prices so simultaneous wagons settle equally.
  const imports = eachMarket(() => 0);
  for (const trip of game.trips) {
    if (trip.arrival === day && trip.revenue === null) imports[trip.to][trip.good] += trip.qty;
  }
  const markets = eachMarket((city, good) =>
    nextMarket(game.markets[city][good], city, good, day, imports[city][good]));
  let cash = game.cash;
  const trips = game.trips.map(trip => {
    if (trip.arrival !== day || trip.revenue !== null) return trip;
    const revenue = trip.qty * markets[trip.to][trip.good].price;
    cash += revenue;
    return { ...trip, revenue };
  });
  return { day, cash, markets, trips };
}
