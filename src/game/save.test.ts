import { describe, expect, it } from "vitest";
import { advance, dispatch, lastDay, newGame } from "./economy";
import { decode, encode } from "./save";

describe("trade game replay", () => {
  const first = [1, "farm", "capital", "grain", 2];
  const save = (day: number, orders: unknown[]) => JSON.stringify({ version: 1, day, orders });

  it("saves only the day and ordered dispatches, including duplicates", () => {
    let game = newGame();
    expect(decode(encode(game))).toEqual(game);
    game = dispatch(game, "farm", "capital", "grain", 2);
    game = dispatch(game, "farm", "capital", "grain", 2);
    game = dispatch(game, "forest", "forge", "wood", 3);
    expect(encode(game)).toBe(save(1, [first, first, [1, "forest", "forge", "wood", 3]]));
    expect(decode(encode(game))).toEqual(game);
    game = advance(game);
    expect(game.trips[0]?.revenue).toBeGreaterThan(0);
    expect(game.trips[2]?.revenue).toBeNull();
    expect(decode(encode(game))).toEqual(game);
    game = dispatch(game, "capital", "farm", "tools", 1);
    expect(game.trips).toHaveLength(4);
    expect(advance(decode(encode(game)))).toEqual(advance(game));
  });

  it("replays idle days and deliveries on the final day", () => {
    let game = newGame();
    while (game.day < lastDay - 1) game = advance(game);
    expect(decode(encode(game))).toEqual(game);
    game = advance(dispatch(game, "farm", "capital", "grain", 1));
    expect(game.trips[0]?.revenue).toBeGreaterThan(0);
    expect(decode(encode(game))).toEqual(game);
  });

  it("rejects malformed or unsupported saves, including extra state", () => {
    for (const value of [
      "{", "null", "[]", "{}", '{"version":2,"day":1,"orders":[]}',
      '{"version":1,"day":1,"orders":[],"cash":9999}',
      '{"version":1,"day":1,"orders":{}}',
      save(0, []), save(1.5, []), save(lastDay + 1, []), save(1, [null]),
      save(1, [[...first, 0]]), save(1, [[1, "constructor", "capital", "grain", 1]]),
      save(1, [[1, "farm", "port", "grain", 1]]), save(1, [[1, "farm", "capital", "iron", 1]]),
    ]) expect(() => decode(value)).toThrow();
  });

  it("rejects impossible dates, chronology, capacity, routes and loads", () => {
    for (const orders of [
      [[0, ...first.slice(1)]], [[1.5, ...first.slice(1)]], [[3, ...first.slice(1)]],
      [[2, ...first.slice(1)], first], [first, first, first, first],
      [[1, "farm", "farm", "grain", 1]],
      ...[0, -1, 0.5, "1", null, 51].map(qty => [[1, "farm", "capital", "grain", qty]]),
    ]) expect(() => decode(save(2, orders))).toThrow();
    expect(() => decode(save(lastDay, [[lastDay, ...first.slice(1)]]))).toThrow();
  });
});
