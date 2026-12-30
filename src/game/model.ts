export const cities = ["capital", "forest", "forge", "farm"] as const;
export const goods = ["food", "wood", "tools"] as const;
export type City = typeof cities[number];
export type Good = typeof goods[number];

export interface Market {
  price: number;
  supply: number;
  demand: number;
  traded: number;
  produced: number;
  stock: number;
  satisfaction: number;
  imported: number;
  exported: number;
}

export interface Frame {
  turn: number;
  markets: Record<City, Record<Good, Market>>;
  cash: Record<City, number>;
}

export const historyLimit = 180;
export const maxSeed = 4_294_967_295;

export function parseSeed(value: string) {
  const clean = value.trim();
  return /^\d{1,10}$/.test(clean) && Number(clean) <= maxSeed ? Number(clean) : undefined;
}
