import { expect, it } from "vitest";
import { investigate } from "./enquiry";
import { chronicle } from "./chronicle";
import { generateWorld } from "./geography";
import { createSimulation } from "./simulation";
import { historyLimit, type Frame } from "./model";

it("follows Stonegate through hardship, departure and resettlement without showing later events", () => {
  const land = generateWorld(42);
  const town = land.towns.find(t => t.name.en === "Stonegate")!;
  const frames = Array.from({ length: 239 }, createSimulation(42, land));
  const inspect = (turn: number, ru = false) => investigate(
    frames.slice(Math.max(0, turn-historyLimit), turn), town,
    Object.fromEntries(land.towns.map(t => [t.id, ru ? t.name.ru : t.name.en])), ru,
  );
  expect(inspect(31)).toEqual([]);
  expect(inspect(32).map(item => item.kind)).toEqual(["people", "trade"]);
  expect(inspect(32)[0]!.title).toContain("founded");
  const history = inspect(220);
  expect(history.every((item,i) => item.turn <= (history[i-1]?.turn ?? 220))).toBe(true);
  expect(history.filter(item => item.turn === 220 && item.kind === "trade")).toHaveLength(3);
  expect(history[0]).toMatchObject({ title: expect.stringContaining("Last residents"), detail: expect.stringContaining("Turn 219") });
  const exit = frames[219]!.events.find(e => e.kind === "abandonment")!.decision;
  if (exit?.trigger !== "distress") throw new Error("Missing abandonment decision");
  expect(exit.turn).toBe(219);
  expect(exit.distress).toBeGreaterThan(9);
  expect(exit.works).toBe(frames[218]!.settlements[town.id]!.works);
  expect(history[0]!.detail).toContain("last deliveries");
  // The abandonment frame retains the trigger even without the preceding frame.
  const names = Object.fromEntries(land.towns.map(t => [t.id, t.name.en]));
  expect(investigate([frames[219]!], town, names, false)[0]).toEqual(history[0]);
  expect(history).toContainEqual(expect.objectContaining({ turn: 215, kind: "supply", good: "food" }));
  const move = history.find(item => item.turn === 217 && item.kind === "people")!;
  expect(move.title).toContain("Birchwood");
  expect(move.detail).toContain("crowding");
  expect(move.detail).not.toMatch(/jobs|employment/i);
  // #1414. Both food-based labels accompany the same migration rule.
  for (const turn of [98, 110, 217]) {
    const frame = frames[turn-1]!;
    const event = frame.events.find(e => e.kind === "migration")!;
    const d = event.decision;
    if (d?.trigger !== "prospects") throw new Error("Missing comparison before migration");
    const a = frame.settlements[event.from]!, b = frame.settlements[event.to]!;
    expect(d.mobility).toBeGreaterThanOrEqual(3);
    expect(d.gap).toBeGreaterThan(.14);
    expect(d.fromProsperity).toBe(a.prosperity);
    expect(b.prosperity).toBeCloseTo((d.toProsperity * (b.population-event.people) +
      d.fromProsperity * event.people) / b.population, 10);
    const en = chronicle([frame], 0, names, false), ru = chronicle([frame], 0, names, true);
    expect(en).toContain("Prosperity, infrastructure and crowding");
    expect(ru).toContain("Достаток, инфраструктура и плотность населения");
    expect(en + ru).not.toMatch(/employment|работа/i);
  }
  expect(history).not.toContainEqual(expect.objectContaining({ title: expect.stringContaining("resettled") }));
  expect(inspect(239)[0]!.title).toContain("resettled");
  const ru = inspect(239, true);
  expect(ru[0]!.title).toContain("возвращение");
  expect(ru.find(item => item.turn === 215 && item.kind === "supply")!.detail).toContain("Достаток");
  expect(ru.map(({ turn, kind }) => [turn, kind])).toEqual(inspect(239).map(({ turn, kind }) => [turn, kind]));
}, 60_000);

it("counts arrivals once, excludes cargo still on the road and skips comparisons across gaps", () => {
  const land = generateWorld(42);
  const [town, supplier] = land.towns;
  const id = town!.id, from = supplier!.id;
  const base = createSimulation(42, land)();
  const market = base.markets[id]!;
  const frames: Frame[] = Array.from({ length: 13 }, (_, i) => {
    // At turn 24 six shipments have arrived. A further large lot is still on the road.
    const imported = i === 12 ? 90 : i >= 6 ? 3 : 0;
    return {
      ...base, turn: 12 + i, events: [],
      markets: { ...base.markets, [id]: {
        ...market, food: { ...market.food, imported, produced: 1, price: i === 12 ? 2 : 1, supply: 0, demand: 1 },
      } },
      cargo: imported ? [{ from, to: id, quantity: imported, good: "food" }] : [],
    };
  });
  const inspect = (past: Frame[]) => investigate(past, town!, { [from]: supplier!.name.en }, false);
  expect(inspect([frames[0]!])[0]!.title).toContain("Prosperity");
  const findings = inspect(frames);
  expect(findings).toContainEqual(expect.objectContaining({
    partner: from, good: "food", detail: expect.stringContaining("0% → 75%"),
  }));
  expect(findings).toContainEqual(expect.objectContaining({ title: "Food · +100% in 6 turns" }));
  expect(inspect(frames.filter(f => f.turn !== 21)).some(item => item.kind === "trade")).toBe(false);
});
