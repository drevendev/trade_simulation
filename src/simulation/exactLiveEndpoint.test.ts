import { describe, expect, it } from "vitest";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import { exactFromNumber } from "../domain/exactStockAmount";
import type { CurrencyId, GoodId, StateId } from "../domain/id";
import { resolveLocalStockOpening, type LocalStockEndpoint } from "./exactLiveEndpoint";
import { buildInitialWorld } from "./worldState";

function fixture() {
  const world = buildInitialWorld(baselineScenario, baselineDefinitionPack,
    createDefaultSimulationConfig(), 42);
  const state = [...world.states.values()][0]!;
  const clan = [...world.clans.values()][0]!;
  const cohort = [...world.cohorts.values()][0]!;
  const unit = [...world.productionUnits.values()][0]!;
  const currencyId = [...world.currencies.keys()][0]!;
  const goodId = Object.keys(world.definitionRegistry.goods)[0]! as GoodId;
  return { world, state, clan, cohort, unit, currencyId, goodId };
}

describe("exact local stock opening resolver", () => {
  it("uses each real wallet, treasury and inventory without merging buckets or owners", () => {
    const { world, state, clan, cohort, unit, currencyId, goodId } = fixture();
    const s = { type: "STATE", stateId: state.stateId } as const;
    const c = { type: "CLAN", clanId: clan.clanId } as const;
    const h = { type: "COHORT", cohortId: cohort.cohortId } as const;
    const p = { type: "PRODUCTION_UNIT", productionUnitId: unit.productionUnitId } as const;
    const cases: readonly (readonly [LocalStockEndpoint, number])[] = [
      [{ kind: "MONEY", owner: s, bucket: "TREASURY", currencyId }, state.treasury.get(currencyId) ?? 0],
      [{ kind: "MONEY", owner: c, bucket: "TREASURY", currencyId }, clan.treasury.get(currencyId) ?? 0],
      [{ kind: "MONEY", owner: h, bucket: "WALLET", currencyId }, cohort.wallet.get(currencyId) ?? 0],
      [{ kind: "MONEY", owner: p, bucket: "WALLET", currencyId }, unit.wallet.get(currencyId) ?? 0],
      [{ kind: "GOOD", owner: s, bucket: "GENERAL", goodId }, state.publicInventory.get(goodId) ?? 0],
      [{ kind: "GOOD", owner: h, bucket: "GENERAL", goodId }, cohort.householdInventory.get(goodId) ?? 0],
      [{ kind: "GOOD", owner: p, bucket: "INPUT", goodId }, unit.inputInventory.get(goodId) ?? 0],
      [{ kind: "GOOD", owner: p, bucket: "OUTPUT", goodId }, unit.outputInventory.get(goodId) ?? 0],
      [{ kind: "GOOD", owner: p, bucket: "INVESTMENT", goodId }, unit.investmentInventory.get(goodId) ?? 0],
    ];
    const results = cases.map(([endpoint, expected]) => {
      const result = resolveLocalStockOpening(world, endpoint);
      expect(result.opening).toEqual(exactFromNumber(expected));
      expect(resolveLocalStockOpening(world, { ...endpoint, owner: { ...endpoint.owner } }))
        .toEqual(result);
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.opening)).toBe(true);
      return result.endpointKey;
    });
    expect(new Set(results).size).toBe(cases.length);
    // Different units in a single wallet must never share an endpoint key.
    const currencyKeys = [...world.currencies.keys()].map(id =>
      resolveLocalStockOpening(world, { kind: "MONEY", owner: p, bucket: "WALLET", currencyId: id }).endpointKey);
    expect(new Set(currencyKeys).size).toBe(world.currencies.size);
  });

  it("keeps same-type owners and same-bucket goods distinct", () => {
    const { world, unit, currencyId } = fixture();
    const other = [...world.productionUnits.values()].find(
      candidate => candidate.productionUnitId !== unit.productionUnitId)!;
    const food = "good:food" as GoodId;
    const wood = "good:wood" as GoodId;
    const first = { ...unit, wallet: new Map([[currencyId, 11]]),
      inputInventory: new Map([[food, 0.125], [wood, 0.25]]) };
    const second = { ...other, wallet: new Map([[currencyId, 23]]),
      inputInventory: new Map([[food, 0.5]]) };
    const source = { ...world, productionUnits: new Map(world.productionUnits)
      .set(first.productionUnitId, first).set(second.productionUnitId, second) };
    const a = { type: "PRODUCTION_UNIT", productionUnitId: first.productionUnitId } as const;
    const b = { type: "PRODUCTION_UNIT", productionUnitId: second.productionUnitId } as const;
    const cases: readonly (readonly [LocalStockEndpoint, number])[] = [
      [{ kind: "MONEY", owner: a, bucket: "WALLET", currencyId }, 11],
      [{ kind: "MONEY", owner: b, bucket: "WALLET", currencyId }, 23],
      [{ kind: "GOOD", owner: a, bucket: "INPUT", goodId: food }, 0.125],
      [{ kind: "GOOD", owner: a, bucket: "INPUT", goodId: wood }, 0.25],
      [{ kind: "GOOD", owner: b, bucket: "INPUT", goodId: food }, 0.5],
    ];
    const keys = cases.map(([endpoint, value]) => {
      const resolved = resolveLocalStockOpening(source, endpoint);
      expect(resolved.opening).toEqual(exactFromNumber(value));
      expect(resolveLocalStockOpening(source, { ...endpoint, owner: { ...endpoint.owner } }))
        .toEqual(resolved);
      return resolved.endpointKey;
    });
    expect(new Set(keys).size).toBe(cases.length);
    expect([...first.wallet]).toEqual([[currencyId, 11]]);
    expect([...second.wallet]).toEqual([[currencyId, 23]]);
    expect([...first.inputInventory]).toEqual([[food, 0.125], [wood, 0.25]]);
    expect([...second.inputInventory]).toEqual([[food, 0.5]]);
  });

  it("does not mistake three distinct physical balances for a single production stock", () => {
    const { world, unit, goodId } = fixture();
    const modified = { ...unit, inputInventory: new Map([[goodId, 0.1]]),
      outputInventory: new Map([[goodId, 0.2]]), investmentInventory: new Map([[goodId, 0.3]]) };
    const source = { ...world, productionUnits: new Map(world.productionUnits)
      .set(unit.productionUnitId, modified) };
    const owner = { type: "PRODUCTION_UNIT", productionUnitId: unit.productionUnitId } as const;
    for (const [bucket, value] of [["INPUT", 0.1], ["OUTPUT", 0.2], ["INVESTMENT", 0.3]] as const) {
      expect(resolveLocalStockOpening(source, { kind: "GOOD", owner, bucket, goodId }).opening)
        .toEqual(exactFromNumber(value));
    }
    expect([...modified.inputInventory]).toEqual([[goodId, 0.1]]);
    expect([...modified.outputInventory]).toEqual([[goodId, 0.2]]);
    expect([...modified.investmentInventory]).toEqual([[goodId, 0.3]]);
  });

  it("rejects unknown owners, mismatched IDs, invalid buckets, kinds and units", () => {
    const { world, state, clan, unit, currencyId, goodId } = fixture();
    const owner = { type: "STATE", stateId: state.stateId } as const;
    const valid = { kind: "MONEY", owner, bucket: "TREASURY", currencyId } as const;
    const bad = [
      { ...valid, owner: { type: "STATE", stateId: "absent" } },
      { ...valid, owner: { type: "MONETARY_AUTHORITY", authorityId: "absent" } },
      { ...valid, owner: { type: "UNKNOWN" } },
      { ...valid, bucket: "WALLET" },
      { ...valid, currencyId: "absent" },
      { ...valid, kind: "UNKNOWN" },
      { kind: "GOOD", owner, bucket: "INPUT", goodId },
      { kind: "GOOD", owner: { type: "CLAN", clanId: clan.clanId }, bucket: "GENERAL", goodId },
      { kind: "GOOD", owner: { type: "PRODUCTION_UNIT", productionUnitId: unit.productionUnitId },
        bucket: "GENERAL", goodId },
      { kind: "GOOD", owner, bucket: "GENERAL", goodId: "toString" },
    ];
    const before = [...state.treasury];
    for (const endpoint of bad) {
      expect(() => resolveLocalStockOpening(world, endpoint as LocalStockEndpoint)).toThrow();
    }
    const mismatched = { ...world, states: new Map(world.states)
      .set(state.stateId, { ...state, stateId: "forged" as StateId }) };
    expect(() => resolveLocalStockOpening(mismatched, valid)).toThrow(/mismatched/);
    const currency = world.currencies.get(currencyId)!;
    const wrongCurrency = { ...world, currencies: new Map(world.currencies)
      .set(currencyId, { ...currency, currencyId: "forged" as CurrencyId }) };
    expect(() => resolveLocalStockOpening(wrongCurrency, valid)).toThrow(/mismatched/);
    const wrongGood = { ...world, definitionRegistry: { ...world.definitionRegistry,
      goods: { ...world.definitionRegistry.goods, [goodId]: {
        ...world.definitionRegistry.goods[goodId]!, id: "forged" as GoodId,
      } },
    } };
    expect(() => resolveLocalStockOpening(wrongGood, {
      kind: "GOOD", owner, bucket: "GENERAL", goodId,
    })).toThrow(/Mismatched/);
    expect([...state.treasury]).toEqual(before);
  });

  it("distinguishes known sparse zero from corrupt present opening values", () => {
    const { world, state, currencyId } = fixture();
    const owner = { type: "STATE", stateId: state.stateId } as const;
    const endpoint = { kind: "MONEY", owner, bucket: "TREASURY", currencyId } as const;
    const empty = new Map<CurrencyId, number>();
    const source = { ...world, states: new Map(world.states)
      .set(state.stateId, { ...state, treasury: empty }) };
    expect(resolveLocalStockOpening(source, endpoint).opening).toEqual(exactFromNumber(0));
    expect(empty.size).toBe(0);
    for (const value of [-1, NaN, Infinity, undefined]) {
      const treasury = new Map<CurrencyId, number>([[currencyId, value as number]]);
      const corrupt = { ...world, states: new Map(world.states)
        .set(state.stateId, { ...state, treasury }) };
      expect(() => resolveLocalStockOpening(corrupt, endpoint)).toThrow();
      expect(treasury.has(currencyId)).toBe(true);
      expect(treasury.get(currencyId)).toBe(value);
    }
  });
});
