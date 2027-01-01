import { describe, expect, it } from "vitest";
import { baselineScenario } from "./fixtures/baselineScenario";
import { baselineDefinitionPack } from "./fixtures/baselineDefinitionPack";
import { createDefaultSimulationConfig } from "./simulationConfig";
import { validateScenarioContent } from "./validation";
import { buildInitialWorld } from "../simulation/worldState";
import { actorRefKey, type ActorRef } from "../domain/genesisLedger";
import type { CurrencyId } from "../domain/id";

const holders = [
  ["states", "treasury"],
  ["clans", "treasury"],
  ["cohorts", "wallet"],
  ["productionUnits", "wallet"],
  ["monetaryAuthorities", "wallet"],
] as const;

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`Missing test fixture: ${label}`);
  return value;
}

function build(scenario: typeof baselineScenario) {
  return buildInitialWorld(scenario, baselineDefinitionPack, createDefaultSimulationConfig(), 42);
}

describe("opening cash currency resolution (#1383)", () => {
  for (const [collection, field] of holders) {
    for (const amount of [0, 500]) {
      it(`rejects ${collection}.${field} with unknown currency (${amount}) at both entry points`, () => {
        const scenario = structuredClone(baselineScenario);
        const owner = required(scenario[collection][0], collection);
        const currency = required(scenario.currencies[0], "first currency").key;
        Object.assign(owner, { [field]: { [currency]: 10, "currency:typo": amount } });
        for (const validate of [validateScenarioContent, build]) {
          expect(() => validate(scenario)).toThrow(
            `"${owner.key}": ${field}["currency:typo"] references a non-existent Currency`,
          );
        }
      });
    }
  }

  it("rejects an unknown FX cash key at both entry points", () => {
    const scenario = structuredClone(baselineScenario);
    const authority = required(scenario.monetaryAuthorities.find(a => a.fxPools.length > 0), "FX authority");
    const pool = required(authority.fxPools[0], "FX pool");
    Object.assign(pool, { cash: { ...pool.cash, "currency:typo": 50 } });
    for (const validate of [validateScenarioContent, build]) {
      expect(() => validate(scenario)).toThrow(
        `"${authority.key}": cash["currency:typo"] references a non-existent Currency`,
      );
    }
  });

  it("retains two declared currencies exactly once per actual holder", () => {
    const scenario = structuredClone(baselineScenario);
    const first = required(scenario.currencies[0], "first currency");
    const second = required(scenario.currencies[1], "second currency");
    const balances = { [first.key]: 17, [second.key]: 29 };
    for (const [collection, field] of holders) {
      Object.assign(required(scenario[collection][0], collection), { [field]: balances });
    }
    Object.assign(scenario, { variation: { enabled: false } });
    validateScenarioContent(scenario);
    const world = build(scenario);
    const currencies = [first, second].map(seed =>
      [...world.currencies.values()].find(c => c.seed.key === seed.key)!.currencyId);
    const state = [...world.states.values()].find(s => s.seed.key === required(scenario.states[0], "states").key)!;
    const clan = [...world.clans.values()].find(s => s.seed.key === required(scenario.clans[0], "clans").key)!;
    const cohort = [...world.cohorts.values()].find(s => s.seed.key === required(scenario.cohorts[0], "cohorts").key)!;
    const unit = [...world.productionUnits.values()].find(s => s.seed.key === required(scenario.productionUnits[0], "productionUnits").key)!;
    const authority = [...world.monetaryAuthorities.values()].find(s => s.seed.key === required(scenario.monetaryAuthorities[0], "monetaryAuthorities").key)!;
    const owners: readonly [ActorRef, ReadonlyMap<CurrencyId, number> | undefined][] = [
      [{ type: "STATE", stateId: state.stateId }, state.treasury],
      [{ type: "CLAN", clanId: clan.clanId }, clan.treasury],
      [{ type: "COHORT", cohortId: cohort.cohortId }, cohort.wallet],
      [{ type: "PRODUCTION_UNIT", productionUnitId: unit.productionUnitId }, unit.wallet],
      [{ type: "MONETARY_AUTHORITY", authorityId: authority.authorityId }, undefined],
    ];
    for (const [owner, wallet] of owners) {
      if (wallet) expect(wallet.size).toBe(2);
      for (const [index, currencyId] of currencies.entries()) {
        const amount = index === 0 ? 17 : 29;
        const records = world.worldGenesisLedger.records.filter(r =>
          r.type === "MONEY_ENDOWMENT" && actorRefKey(r.owner) === actorRefKey(owner) &&
          r.currencyId === currencyId);
        expect(records).toHaveLength(1);
        expect(required(records[0], "money endowment").amount).toBe(amount);
        if (wallet) expect(wallet.get(currencyId)).toBe(amount);
      }
    }
  });
});
