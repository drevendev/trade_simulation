export const cities = ["capital", "forest", "forge", "farm"] as const;
export const goods = ["food", "wood", "tools"] as const;
export type City = typeof cities[number];
export type Good = typeof goods[number];

const cityIds = new Map<string, City>([
  ["Capitalist", "capital"], ["Forresty", "forest"], ["Craftovo", "forge"], ["Farmland", "farm"],
]);
const goodIds = new Map<string, Good>([["Food", "food"], ["Wood", "wood"], ["Tools", "tools"]]);
const fields = [
  "price", "demand", "supply", "traded", "imported", "exported", "stock", "satisfaction", "city_money",
] as const;
export type Market = Record<typeof fields[number], number>;
export type Frame = { turn: number; markets: Record<City, Record<Good, Market>> };

// CsvLogger emits unquoted identifiers and invariant decimal values. Never
// coerce a blank cell to zero or fill missing observations from another turn.
export function parseRecording(raw: string): Frame[] {
  const rows = raw.trim().split(/\r?\n/);
  if (rows.shift() !== "turn,city,resource," + fields.join(",") || !rows.length) {
    throw new Error("Missing recording or invalid CSV header");
  }
  const frames: Frame[] = [];
  for (const [index, row] of rows.entries()) {
    const [turnText, cityName, resource, ...values] = row.split(",");
    const turn = Number(turnText);
    const city = cityIds.get(cityName ?? "");
    const good = goodIds.get(resource ?? "");
    if (!city || !good || !/^[1-9]\d*$/.test(turnText ?? "") ||
        values.length !== fields.length || values.some(v => !/^\d+(\.\d+)?$/.test(v) || !Number.isFinite(Number(v)))) {
      throw new Error(`Invalid CSV row ${index + 2}`);
    }

    let frame = frames.at(-1);
    if (frame?.turn !== turn) {
      if (turn !== frames.length + 1) throw new Error(`Unexpected turn ${turn}`);
      // Partial only while parsing. Check every city and good before returning.
      const markets = Object.fromEntries(cities.map(id => [id, {}])) as Frame["markets"];
      frame = { turn, markets };
      frames.push(frame);
    }
    if (frame.markets[city][good]) throw new Error(`Duplicate ${city} ${good} at turn ${turn}`);
    const market = Object.fromEntries(fields.map((key, i) => [key, Number(values[i])])) as Market;
    if (market.price === 0 || market.satisfaction > 1) throw new Error(`Invalid market at turn ${turn}`);
    frame.markets[city][good] = market;
  }
  for (const { turn, markets } of frames) {
    for (const city of cities) {
      const local = markets[city];
      if (goods.some(g => !local[g])) throw new Error(`Incomplete ${city} at turn ${turn}`);
      if (goods.some(g => local[g].city_money !== local.food.city_money)) {
        throw new Error(`Inconsistent balance for ${city} at turn ${turn}`);
      }
    }
  }
  return frames;
}

// Deal.Execute records units sold at destination and units bought at origin.
// For a province the sign identifies direction on its single road to the hub.
export function netImport(frame: Frame, city: City, good: Good): number {
  const { imported, exported } = frame.markets[city][good];
  return imported - exported;
}
