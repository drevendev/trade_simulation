import { advance, capacity, cities, dispatch, goods, lastDay, newGame, type Game } from "./economy";

// Bump this when the scenario or replay rules change, even if the shape stays the same.
const version = 1;

export function encode(game: Game): string {
  const orders = game.trips.map(({ depart, from, to, good, qty }) => [depart, from, to, good, qty]);
  return JSON.stringify({ version, day: game.day, orders });
}

export function decode(value: string): Game {
  const save: unknown = JSON.parse(value);
  if (
    !save || typeof save !== "object" || Object.keys(save).length !== 3 ||
    !("version" in save) || save.version !== version ||
    !("day" in save) || typeof save.day !== "number" || !Number.isInteger(save.day) ||
    save.day < 1 || save.day > lastDay ||
    !("orders" in save) || !Array.isArray(save.orders) || save.orders.length > capacity * save.day
  ) throw new Error("Invalid game save");

  let game = newGame();
  for (const order of save.orders) {
    if (!Array.isArray(order) || order.length !== 5) throw new Error("Invalid order");
    const [depart, from, to, good, qty] = order;
    if (
      !Number.isInteger(depart) || depart < game.day || depart > save.day ||
      !cities.includes(from) || !cities.includes(to) || !goods.includes(good)
    ) throw new Error("Invalid order");

    while (game.day < depart) game = advance(game);
    // Let the same rules as live play validate quantity, funds, stock and arrival.
    const next = dispatch(game, from, to, good, qty);
    if (next === game) throw new Error("Impossible order");
    game = next;
  }
  while (game.day < save.day) game = advance(game);
  return game;
}
