import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cities, goods, netImport, parseRecording } from "./recording";

const csv = readFileSync(new URL("../../docs/run.csv", import.meta.url), "utf8");
const frames = parseRecording(csv);
const opening = csv.trim().split(/\r?\n/).slice(0, 13).join("\r\n");

describe("recorded four-city economy", () => {
  it("preserves all 300 turns, including zero balances and the final market", () => {
    expect(frames).toHaveLength(300);
    for (const [i, frame] of frames.entries()) {
      expect(frame.turn).toBe(i + 1);
      // The balance repeats for each good. Four F4 rows can round by 0.0002.
      const money = cities.reduce((total, c) => total + frame.markets[c].food.city_money, 0);
      expect(Math.abs(money - 4500)).toBeLessThan(0.00021);
    }
    expect(frames[222]!.markets.forest.wood.city_money).toBe(0);
    expect(frames.at(-1)!.markets.forge.tools).toEqual({
      price: 2.3972, demand: 17.9742, supply: 16.2997, traded: 5.8635, imported: 0,
      exported: 8.1499, stock: 8.5911, satisfaction: 0.7297, city_money: 168.1678,
    });
  });

  it("reports net units at the specified endpoint, including simultaneous hub traffic", () => {
    const first = frames[0]!;
    expect(netImport(first, "farm", "food")).toBe(-50);
    expect(netImport(first, "forest", "food")).toBe(48.5109);
    expect(netImport(first, "farm", "wood")).toBe(0);
    expect(netImport(first, "capital", "food")).toBeCloseTo(47.5 - 79.49, 4);
  });

  it("accounts for each road's direction, 5% transit loss and possible unsold goods", () => {
    const provinces = cities.filter(c => c !== "capital");
    const unsold: string[] = [];
    for (const { turn, markets } of frames) {
      for (const good of goods) {
        const hub = markets.capital[good];
        let sent = 0, received = 0;
        for (const city of provinces) {
          const market = markets[city][good];
          expect(Math.min(market.imported, market.exported)).toBe(0);
          sent += market.exported;
          received += market.imported;
        }
        expect(Math.abs(sent * 0.95 - hub.imported)).toBeLessThan(0.00021);
        const remainder = hub.exported * 0.95 - received;
        expect(remainder).toBeGreaterThan(-0.00021);
        if (remainder > 0.00021) unsold.push(`${turn} ${good}`);
      }
    }
    expect(unsold).toEqual(["162 food", "173 food"]);
  });

  it("accepts CRLF and rejects missing, duplicate or inconsistent observations", () => {
    expect(parseRecording(opening)).toEqual([frames[0]]);
    for (const invalid of [
      "", opening.replace("price", "amount"), opening.slice(0, opening.lastIndexOf("\r\n")),
      opening.replace("1,Capitalist", "2,Capitalist"), opening.replace("Forresty", "Nowhere"),
      opening.replace("Wood", "Food"), opening.replace("Tools", "Iron"),
      opening.replace("1603.4169", "42.0000"), opening.replace("0.7558", "1.1"),
      ...["", "0", "-1", "Infinity", "0x12", "NaN", "1,23"].map(v => opening.replace("1.9718", v)),
    ]) expect(() => parseRecording(invalid)).toThrow();
  });
});
