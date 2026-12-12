import { describe, expect, it } from "vitest";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import { exactFromNumber } from "../domain/exactStockAmount";
import type { GoodId, CurrencyId } from "../domain/id";
import { captureLegacyLocalEndpointSnapshot as capture } from "./captureLegacyLocalEndpointSnapshot";
import { buildInitialWorld } from "./worldState";

const world = () => buildInitialWorld(
  baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 42,
);
const key = (kind: string, owner: string, bucket: string, unit: string) =>
  JSON.stringify([kind, owner, bucket, unit]);

describe("independent local M4 endpoint snapshot (#798)", () => {
  it("covers every local owner, bucket and registered unit, including sparse zeros", () => {
    const w = world();
    const snapshot = capture(w);
    const money = w.cohorts.size + w.clans.size + w.states.size + w.productionUnits.size;
    const goods = w.cohorts.size + w.states.size + 3 * w.productionUnits.size;
    expect(snapshot.size).toBe(money * w.currencies.size +
      goods * Object.keys(w.definitionRegistry.goods).length);
    const currency = [...w.currencies.keys()][0]!;
    const good = Object.keys(w.definitionRegistry.goods)[0]! as GoodId;
    for (const [id, actor] of w.clans) {
      expect(snapshot.get(key("MONEY", "CLAN:" + id, "TREASURY", currency)))
        .toEqual(exactFromNumber(actor.treasury.get(currency) ?? 0));
    }
    for (const [id, actor] of w.states) {
      expect(snapshot.get(key("MONEY", "STATE:" + id, "TREASURY", currency)))
        .toEqual(exactFromNumber(actor.treasury.get(currency) ?? 0));
      expect(snapshot.get(key("GOOD", "STATE:" + id, "GENERAL", good)))
        .toEqual(exactFromNumber(actor.publicInventory.get(good) ?? 0));
    }
    for (const [id, actor] of w.cohorts) {
      expect(snapshot.get(key("MONEY", "COHORT:" + id, "WALLET", currency)))
        .toEqual(exactFromNumber(actor.wallet.get(currency) ?? 0));
      expect(snapshot.get(key("GOOD", "COHORT:" + id, "GENERAL", good)))
        .toEqual(exactFromNumber(actor.householdInventory.get(good) ?? 0));
    }
    for (const [id, actor] of w.productionUnits) {
      expect(snapshot.get(key("MONEY", "PU:" + id, "WALLET", currency)))
        .toEqual(exactFromNumber(actor.wallet.get(currency) ?? 0));
      for (const [bucket, stock] of [
        ["INPUT", actor.inputInventory], ["OUTPUT", actor.outputInventory],
        ["INVESTMENT", actor.investmentInventory],
      ] as const) {
        expect(snapshot.get(key("GOOD", "PU:" + id, bucket, good)))
          .toEqual(exactFromNumber(stock.get(good) ?? 0));
      }
    }
  });

  it("observes unposted stock changes and separates three buckets and detached zeros", () => {
    const w = world();
    const [id, unit] = [...w.productionUnits][0]!;
    const good = Object.keys(w.definitionRegistry.goods)[0]! as GoodId;
    const input = new Map<GoodId, number>();
    const units = new Map(w.productionUnits);
    units.set(id, { ...unit, inputInventory: input,
      outputInventory: new Map([[good, 0.1]]), investmentInventory: new Map([[good, 0.2]]) });
    const modified = { ...w, productionUnits: units };
    const before = capture(modified);
    const inputKey = key("GOOD", "PU:" + id, "INPUT", good);
    expect(before.get(inputKey)).toEqual(exactFromNumber(0));
    expect(before.get(key("GOOD", "PU:" + id, "OUTPUT", good))).toEqual(exactFromNumber(0.1));
    expect(before.get(key("GOOD", "PU:" + id, "INVESTMENT", good))).toEqual(exactFromNumber(0.2));
    expect(input.size).toBe(0);
    input.set(good, Number.MIN_VALUE);
    const after = capture(modified);
    expect(after.size).toBe(before.size);
    expect(after.get(inputKey)).toEqual(exactFromNumber(Number.MIN_VALUE));
    expect(before.get(inputKey)).toEqual(exactFromNumber(0));
    expect([...after.keys()]).toEqual([...before.keys()]);
  });

  it("is deterministic under reversed registry insertion and stock insertion", () => {
    const w = world();
    const reverse = <K, V>(m: ReadonlyMap<K, V>) => new Map([...m].reverse());
    const cohorts = new Map([...w.cohorts].reverse().map(([id, c]) =>
      [id, { ...c, wallet: reverse(c.wallet), householdInventory: reverse(c.householdInventory) }] as const));
    const reordered = { ...w, cohorts, clans: reverse(w.clans),
      states: reverse(w.states), currencies: reverse(w.currencies),
      productionUnits: reverse(w.productionUnits),
      definitionRegistry: { ...w.definitionRegistry,
        goods: Object.fromEntries(Object.entries(w.definitionRegistry.goods).reverse()) } };
    expect([...capture(reordered)]).toEqual([...capture(w)]);
  });

  it("rejects unknown zero units and malformed untouched holdings, then permits retry", () => {
    const w = world();
    const [id, c] = [...w.cohorts][0]!;
    const currency = [...w.currencies.keys()][0]!;
    const cohorts = new Map(w.cohorts);
    const badWorld = { ...w, cohorts };
    cohorts.set(id, { ...c, wallet: new Map([["unknown" as CurrencyId, 0]]) });
    expect(() => capture(badWorld)).toThrow(/Unknown local snapshot stock unit/);
    for (const amount of [-1, NaN, Infinity, undefined as unknown as number]) {
      cohorts.set(id, { ...c, wallet: new Map([[currency, amount]]) });
      expect(() => capture(badWorld)).toThrow();
    }
    cohorts.set(id, c);
    expect([...capture(badWorld)]).toEqual([...capture(w)]);
  });

  it("rejects mismatched registry IDs and aliased physical stock containers", () => {
    const w = world();
    const [id, c] = [...w.cohorts][0]!;
    const cohorts = new Map(w.cohorts);
    cohorts.set(id, { ...c, cohortId: "wrong" as typeof id });
    expect(() => capture({ ...w, cohorts })).toThrow(/registry identity/);
    const [unitId, u] = [...w.productionUnits][0]!;
    const productionUnits = new Map(w.productionUnits);
    productionUnits.set(unitId, { ...u, investmentInventory: u.inputInventory });
    expect(() => capture({ ...w, productionUnits })).toThrow(/Aliased local stock/);
    expect(capture(w).size).toBeGreaterThan(0);
  });
});
