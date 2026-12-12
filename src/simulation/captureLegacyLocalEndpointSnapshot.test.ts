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
    const expected = new Map<string, ReturnType<typeof exactFromNumber>>();
    const moneyValues = (owner: string, bucket: string, stock: ReadonlyMap<CurrencyId, number>) => {
      for (const currency of w.currencies.keys()) {
        expected.set(key("MONEY", owner, bucket, currency), exactFromNumber(stock.get(currency) ?? 0));
      }
    };
    const goodValues = (owner: string, bucket: string, stock: ReadonlyMap<GoodId, number>) => {
      for (const good of Object.keys(w.definitionRegistry.goods) as GoodId[]) {
        expected.set(key("GOOD", owner, bucket, good), exactFromNumber(stock.get(good) ?? 0));
      }
    };
    for (const [id, actor] of w.clans) moneyValues("CLAN:" + id, "TREASURY", actor.treasury);
    for (const [id, actor] of w.states) {
      moneyValues("STATE:" + id, "TREASURY", actor.treasury);
      goodValues("STATE:" + id, "GENERAL", actor.publicInventory);
    }
    for (const [id, actor] of w.cohorts) {
      moneyValues("COHORT:" + id, "WALLET", actor.wallet);
      goodValues("COHORT:" + id, "GENERAL", actor.householdInventory);
    }
    for (const [id, actor] of w.productionUnits) {
      moneyValues("PU:" + id, "WALLET", actor.wallet);
      goodValues("PU:" + id, "INPUT", actor.inputInventory);
      goodValues("PU:" + id, "OUTPUT", actor.outputInventory);
      goodValues("PU:" + id, "INVESTMENT", actor.investmentInventory);
    }
    expect(snapshot).toEqual(expected);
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

  it("preserves distinct non-first currency and good balances and sparse zeros", () => {
    const w = world();
    const [c0, c1, c2] = [...w.currencies.keys()];
    const [g0, g1, g2] = Object.keys(w.definitionRegistry.goods) as GoodId[];
    expect(c0 && c1 && c2 && g0 && g1 && g2).toBeTruthy();
    const [id, actor] = [...w.cohorts][0]!;
    const cohorts = new Map(w.cohorts);
    cohorts.set(id, { ...actor,
      wallet: new Map([[c0!, 1.25], [c1!, 2.5]]),
      householdInventory: new Map([[g0!, 0.125], [g1!, 0.375]]) });
    const snapshot = capture({ ...w, cohorts });
    for (const [unit, amount] of [[c0!, 1.25], [c1!, 2.5], [c2!, 0]] as const) {
      expect(snapshot.get(key("MONEY", "COHORT:" + id, "WALLET", unit))).toEqual(exactFromNumber(amount));
    }
    for (const [unit, amount] of [[g0!, 0.125], [g1!, 0.375], [g2!, 0]] as const) {
      expect(snapshot.get(key("GOOD", "COHORT:" + id, "GENERAL", unit))).toEqual(exactFromNumber(amount));
    }
  });

  it("rejects cross-owner wallet aliasing and allows a detached retry", () => {
    const w = world();
    const entries = [...w.cohorts];
    const [firstId, first] = entries[0]!;
    const [secondId, second] = entries[1]!;
    expect(firstId).not.toBe(secondId);
    const cohorts = new Map(w.cohorts);
    cohorts.set(secondId, { ...second, wallet: first.wallet });
    expect(() => capture({ ...w, cohorts })).toThrow(/Aliased local stock/);
    cohorts.set(secondId, { ...second, wallet: new Map(second.wallet) });
    expect(capture({ ...w, cohorts })).toEqual(capture(w));
  });

  it("rejects mismatched currency and good registry identities, then permits valid retry", () => {
    const w = world();
    const entries = [...w.currencies];
    const [c0, currency] = entries[0]!;
    const [c1] = entries[1]!;
    const currencies = new Map(w.currencies);
    currencies.set(c0, { ...currency, currencyId: c1 });
    expect(() => capture({ ...w, currencies })).toThrow(/registry identity/);
    currencies.set(c0, currency);
    const [g0, g1] = Object.keys(w.definitionRegistry.goods) as GoodId[];
    const original = w.definitionRegistry.goods[g0!]!;
    const goods = { ...w.definitionRegistry.goods, [g0!]: { ...original, id: g1! } };
    const invalid = { ...w, currencies, definitionRegistry: { ...w.definitionRegistry, goods } };
    expect(() => capture(invalid)).toThrow(/registry identity/);
    expect(capture({ ...invalid, definitionRegistry: w.definitionRegistry })).toEqual(capture(w));
  });
});
