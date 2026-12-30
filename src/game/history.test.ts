import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { graph, spark } from "./history";
import type { Frame } from "./model";

function series(prices: number[], start = 1): Frame[] {
  return prices.map((price, i) => {
    const market = {
      price, traded: 0, stock: 0, produced: i, supply: 0, demand: 0,
      imported: 0, exported: 0, used: 0,
    };
    const town = { food: market, grain: market, wood: market, tools: market,
      iron: market, copper: market, cloth: market, stone: market };
    return {
      turn: start + i,
      markets: { capital: town, forest: town, forge: town, farm: town },
      settlements: {}, events: [], cargo: [], roadCapacity: [],
    };
  });
}

function chart(frames: Frame[], index: number) {
  const html = graph(frames, index, "forest", "wood", (n, p) => n.toFixed(p));
  expect(html).not.toMatch(/NaN|Infinity|undefined/);
  const plot = JSDOM.fragment(html);
  return {
    turns: Array.from(plot.querySelectorAll(".ticks span"), el => Number(el.textContent)),
    prices: Array.from(plot.querySelectorAll(".axis span"), el => Number(el.textContent)),
    cursor: plot.querySelector<HTMLElement>(".vertical")!.style.left,
    path: plot.querySelector(".series-line")!.getAttribute("d"),
  };
}

it("starts at one real point, then scales constant prices without inventing a trend", () => {
  const start = chart(series([2]), 0);
  expect(start.turns).toEqual([1]);
  expect(start.cursor).toBe("50%");
  expect(start.prices[0]).toBeGreaterThan(2);
  expect(start.prices[2]).toBeLessThan(2);
  const next = chart(series([2, 2]), 1);
  expect(next.turns).toEqual([1, 2]);
  expect(next.cursor).toBe("100%");
  expect(next.path).toMatch(/^M0\.00 ([\d.]+)L100\.00 \1$/);
});

it("keeps the cursor window-relative and labels absolute while the window rolls", () => {
  const frames = series([5000, 5010, 5005], 1917);
  const current = chart(frames, 1);
  expect(current.turns).toEqual([1917, 1918, 1919]);
  expect(current.cursor).toBe("50%");
  expect(current.prices[2]).toBeGreaterThan(4900);
  frames.shift();
  frames.push(...series([4900], 1920));
  const rolled = chart(frames, 0);
  expect(rolled.turns).toEqual([1918, 1919, 1920]);
  expect(rolled.cursor).toBe("0%");
  expect(rolled.prices[2]).toBeLessThan(4900);
  expect(rolled.path).not.toEqual(current.path);
});

it("shows only the last 30 observations ending at the inspected turn in each cell", () => {
  const frames = series([9000, ...Array<number>(30).fill(10), 8000]);
  const draw = (data: Frame[], i: number) => spark(data, i, "capital", "food", "price");
  expect(draw(frames, 0)).toEqual(draw(frames.slice(0, 1), 0));
  expect(draw(frames, 30)).toEqual(draw(frames.slice(1, 31), 29));
  const html = spark(frames, 30, "capital", "food", "produced");
  const points = JSDOM.fragment(html).querySelector("polyline")!.getAttribute("points")!.split(" ");
  expect(points).toHaveLength(30);
  expect(Number(points.at(-1)!.split(",")[1])).toBeLessThan(Number(points[0]!.split(",")[1]));
});
