import { describe, expect, it } from "vitest";
import { generateWorld } from "./geography";
import { initialFrontier } from "./frontier";

describe("Procedural geography", () => {
  it("recreates the entire map from its seed without sampling-order dependence", () => {
    const { terrain, ...map } = generateWorld(42);
    const other = generateWorld(0);
    expect(map.towns).not.toEqual(other.towns);
    expect(map.rivers).not.toEqual(other.rivers);
    const { terrain: lookup, ...copy } = generateWorld(42);
    expect(map).toEqual(copy);
    for (const p of map.towns) expect(lookup(p.x, p.y)).toEqual(terrain(p.x, p.y));
  });

  it("connects the original towns independently of future settlement sites", () => {
    const counts = new Set<number>();
    const emptySites = new Set<number>();
    // Cover every settlement count, plus a world where a coastal road must
    // detour inland (24) and the upper boundary of the seed control.
    for (const seed of [0, 1, 2, 3, 4, 6, 15, 22, 24, 28, 0xffff_ffff]) {
      const world = generateWorld(seed);
      const { towns, roads, width, height, rivers, terrain } = world;
      const initial = initialFrontier(world);
      const founders = towns.filter(t => !t.frontier);
      const frontier = towns.filter(t => t.frontier);
      counts.add(founders.length);
      emptySites.add(frontier.length);
      expect(founders.length).toBeGreaterThanOrEqual(4);
      expect(founders.length).toBeLessThanOrEqual(8);
      expect([3,4]).toContain(frontier.length);
      expect(towns[0]!.frontier).toBe(false);
      expect(new Set(towns.map(t => t.name.en)).size).toBe(towns.length);
      expect(new Set(towns.map(t => t.name.ru)).size).toBe(towns.length);
      for (const town of towns) {
        expect(initial.sites[town.id]!.state).toBe(town.frontier ? "wild" : "active");
        expect(Math.min(town.x, town.y, width - town.x, height - town.y)).toBeGreaterThan(130);
        expect(terrain(town.x, town.y).elevation).toBeGreaterThan(0);
        expect(town.name.ru).toMatch(/[А-Я]/);
        expect(town.name.en).toMatch(/[A-Z]/);
        expect(Number.isInteger(town.population) && town.population >= 78 && town.population <= 145).toBe(true);
        for (const other of towns) if (other !== town) {
          expect(Math.hypot(town.x - other.x, town.y - other.y)).toBeGreaterThan(180);
        }
      }
      for (const key of ["grain", "wood", "stone", "iron", "copper"] as const) {
        const values = towns.map(t => t.resources[key]);
        expect(Math.max(...values)).toBe(1);
        expect(Math.min(...values)).toBe(0);
      }
      const mouth = rivers[0]!.at(-1)!;
      expect(terrain(mouth.x, mouth.y).elevation).toBeLessThan(0);
      expect(rivers.slice(1).every(r => rivers[0]!.includes(r.at(-1)!))).toBe(true);
      const land = [];
      for (let x = 0; x < width; x += 35) for (let y = 0; y < height; y += 35) land.push(terrain(x, y));
      expect(land.some(p => p.elevation > .65)).toBe(true);
      expect(land.some(p => p.forest > .7)).toBe(true);
      expect(land.some(p => p.fertility > .8)).toBe(true);
      function reachable(paths: typeof roads) {
        const connected = new Set([towns[0]!.id]);
        for (let i = 0; i < towns.length; i++) for (const { from, to } of paths) {
          if (connected.has(from) || connected.has(to)) connected.add(from).add(to);
        }
        return connected;
      }
      const open = roads.filter((_,i) => initial.roads[i]!.factor > 0);
      expect(reachable(open)).toEqual(new Set(founders.map(t => t.id)));
      expect(reachable(roads)).toEqual(new Set(towns.map(t => t.id)));
      for (const [i, road] of roads.entries()) {
        if (frontier.some(t => t.id === road.from || t.id === road.to)) {
          expect(initial.roads[i]!.factor).toBe(0);
        }
        expect(towns.find(t => t.id === road.from)).toMatchObject(road.points[0]!);
        expect(towns.find(t => t.id === road.to)).toMatchObject(road.points.at(-1)!);
        expect(road.distance).toBeGreaterThan(180);
        expect(road.points.every(p => terrain(p.x, p.y).elevation >= 0), "seed " + seed).toBe(true);
      }
    }
    expect(counts).toEqual(new Set([4,5,6,7,8]));
    expect(emptySites).toEqual(new Set([3,4]));
  });
});
