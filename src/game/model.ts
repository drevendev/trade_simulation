export const goods = ["food", "grain", "wood", "stone", "iron", "copper", "tools", "cloth"] as const;
export type Good = typeof goods[number];
export type City = string;
export const minerals = ["stone", "iron", "copper"] as const;
export const natural = ["grain", "wood", ...minerals] as const;
export const inputs: Record<Good, Partial<Record<Good, number>>> = {
  food: { grain: 32 }, grain: {}, wood: {}, stone: {},
  iron: { wood: 12 }, copper: {}, tools: { iron: 8, copper: 4 }, cloth: {},
};

export interface Market {
  price: number;
  supply: number;
  demand: number;
  traded: number;
  produced: number;
  stock: number;
  used: number;
  imported: number;
  exported: number;
}

// Record the decision before migration blends the two towns' prosperity
// or abandonment empties the originating settlement.
export type MoveEvidence =
  | { trigger: "prospects"; gap: number; mobility: number; fromProsperity: number; toProsperity: number }
  | { trigger: "distress" | "population"; turn: number; distress: number; works: number; population: number; gap: number };

export interface WorldEvent {
  kind: "founding" | "migration" | "abandonment" | "return" | "road" | "disuse" | "growth" | "decline";
  from: City;
  to: City;
  people: number;
  reason: "land" | "jobs" | "supply" | "trade" | "upkeep" | "resources";
  decision?: MoveEvidence;
}

export interface Settlement {
  state: "wild" | "active" | "ruins";
  founded: number;
  netMigration: number;
  population: number;
  cash: number;
  prosperity: number;
  works: number;
  stage: number;
  growth: number;
  coverage: Record<"food" | "cloth" | "stone" | "tools", number>;
}

export interface Cargo {
  from: City;
  to: City;
  good: Good;
  quantity: number;
}

export interface Frame {
  turn: number;
  markets: Record<City, Record<Good, Market>>;
  settlements: Record<City, Settlement>;
  cargo: Cargo[];
  events: WorldEvent[];
  roadCapacity: number[];
}

export const historyLimit = 180;
export const maxSeed = 4_294_967_295;

export function parseSeed(value: string) {
  const clean = value.trim();
  return /^\d{1,10}$/.test(clean) && Number(clean) <= maxSeed ? Number(clean) : undefined;
}
