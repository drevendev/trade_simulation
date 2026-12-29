import { describe, expect, it } from "vitest";
import {
  advance, capacity, cities, dispatch, duration, goal, goods, lastDay, newGame, quote,
  type Game,
} from "./economy";

describe("four-city merchant game", () => {
  it("opens on reproducible markets with historical prices and local specialties", () => {
    const game = newGame();
    expect(game).toEqual(newGame());
    expect(game).toMatchObject({ day: 1, cash: 1000, trips: [] });
    const specialists = { grain: "farm", wood: "forest", tools: "forge" } as const;
    for (const good of goods) {
      for (const city of cities) {
        const { price, history } = game.markets[city][good];
        expect(history.length).toBeGreaterThanOrEqual(10);
        expect(new Set(history).size).toBeGreaterThan(1);
        expect(history.at(-1)).toBe(price);
        if (city !== specialists[good]) {
          expect(price).toBeGreaterThan(game.markets[specialists[good]][good].price);
        }
      }
    }
  });

  it("debits freight and load once, then credits the actual arrival price", () => {
    const start = newGame();
    const offer = quote(start, "farm", "capital", "grain", 20);
    expect(offer).toEqual({ cost: 200, freight: 40, estimate: 260, days: 1, max: 50, reason: null });
    const loaded = dispatch(start, "farm", "capital", "grain", 20);
    expect(start).toEqual(newGame());
    expect(loaded.cash).toBe(start.cash - offer.cost);
    expect(loaded.markets.farm.grain.stock).toBe(start.markets.farm.grain.stock - 20);
    expect(loaded.trips[0]).toMatchObject({ depart: 1, arrival: 2, revenue: null, estimate: 260 });
    const sold = advance(loaded);
    expect(loaded.trips[0]?.revenue).toBeNull();
    expect(sold.trips[0]?.revenue).toBe(20 * sold.markets.capital.grain.price);
    expect(sold.cash).toBe(1080);
    expect(advance(sold).cash).toBe(sold.cash);
  });

  it("prices incoming loads together, reacting to both the source shortage and destination surplus", () => {
    const start = newGame();
    const idle = advance(start);
    const single = advance(dispatch(start, "farm", "capital", "grain", 50));
    const split = advance(dispatch(dispatch(start, "farm", "capital", "grain", 10),
      "farm", "capital", "grain", 40));
    expect(single.markets).toEqual(split.markets);
    expect(single.cash).toBe(split.cash);
    expect(split.trips.map(t => t.revenue)).toEqual([10, 40].map(n => n * split.markets.capital.grain.price));
    const { farm, capital } = single.markets;
    expect(farm.grain.price).toBeGreaterThan(idle.markets.farm.grain.price);
    expect(capital.grain.price).toBeLessThan(idle.markets.capital.grain.price);
    expect(farm.grain.stock).toBe(idle.markets.farm.grain.stock - 50);
    expect(capital.grain.stock).toBe(idle.markets.capital.grain.stock + 50);
  });

  it("rejects invalid quantities, empty routes and unavailable stock or money atomically", () => {
    const game = newGame();
    for (const qty of [-1, 0, 0.1, 51, NaN, Infinity]) {
      expect(quote(game, "farm", "capital", "grain", qty).reason).toBe("quantity");
      expect(dispatch(game, "farm", "capital", "grain", qty)).toBe(game);
    }
    expect(quote(game, "farm", "farm", "grain", 1).reason).toBe("same");
    expect(dispatch(game, "farm", "farm", "grain", 1)).toBe(game);
    const lowFunds = { ...game, cash: 199 };
    expect(quote(lowFunds, "farm", "capital", "grain", 20)).toMatchObject({ max: 19, reason: "funds" });
    expect(dispatch(lowFunds, "farm", "capital", "grain", 20)).toBe(lowFunds);
    const lowStock = dispatch(game, "farm", "capital", "grain", 50);
    expect(quote(lowStock, "farm", "capital", "grain", 20)).toMatchObject({ max: 18, reason: "stock" });
    expect(dispatch(lowStock, "farm", "capital", "grain", 20)).toBe(lowStock);
  });

  it("occupies each wagon until its arrival and allows delivery on the final day", () => {
    expect(duration("forest", "forge")).toBe(3);
    let game = newGame();
    while (game.day < lastDay - 3) game = advance(game);
    for (let i = 0; i < capacity; i++) game = dispatch(game, "forest", "forge", "wood", 1);
    expect(quote(game, "farm", "capital", "grain", 1).reason).toBe("full");
    expect(dispatch(game, "farm", "capital", "grain", 1)).toBe(game);
    const next = advance(game);
    expect(next.cash).toBe(game.cash);
    expect(quote(next, "forest", "forge", "wood", 1).reason).toBe("late");
    expect(dispatch(next, "forest", "forge", "wood", 1)).toBe(next);
    const end = advance(advance(next));
    expect(end.day).toBe(lastDay);
    expect(end.trips.every(trip => trip.revenue !== null)).toBe(true);
    expect(advance(end)).toBe(end);
  });

  it("can win with one wagon choosing the best visible estimated return per day", () => {
    let game: Game = newGame();
    while (game.day < lastDay) {
      if (game.trips.every(t => t.revenue !== null)) {
        let best = 0;
        let chosen = game;
        for (const from of cities) for (const to of cities) for (const good of goods) {
          const offer = quote(game, from, to, good, 20);
          if (offer.reason) continue;
          const dailyProfit = (offer.estimate - offer.cost) / offer.days;
          if (dailyProfit > best) {
            best = dailyProfit;
            chosen = dispatch(game, from, to, good, 20);
          }
        }
        game = chosen;
      }
      game = advance(game);
      expect(game.cash).toBe(1000 + game.trips.reduce((sum, t) => sum + (t.revenue ?? 0) - t.cost, 0));
      expect(game.cash).toBeGreaterThanOrEqual(0);
      for (const city of cities) for (const good of goods) {
        const market = game.markets[city][good];
        expect(market.stock).toBeGreaterThanOrEqual(0);
        expect(market.price).toBeGreaterThan(0);
        expect(market.history.at(-1)).toBe(market.price);
      }
    }
    expect(game.cash).toBeGreaterThanOrEqual(goal);
  });
});
