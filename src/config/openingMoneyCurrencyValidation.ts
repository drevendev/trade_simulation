import type { ScenarioDefinition } from "./scenarioDefinition";

/** Validate every supplied opening cash key before genesis allocates any stocks. */
export function validateOpeningMoneyCurrencies(scenario: ScenarioDefinition): void {
  const currencies = new Set(scenario.currencies.map((currency) => currency.key));

  function check(owner: string, field: string, balances: Readonly<Record<string, number>> | undefined): void {
    for (const key of Object.keys(balances ?? {})) {
      if (!currencies.has(key)) {
        throw new Error(`${owner}: ${field}["${key}"] references a non-existent Currency`);
      }
    }
  }

  for (const state of scenario.states ?? []) {
    check(`StateSeed "${state.key}"`, "treasury", state.treasury);
  }
  for (const clan of scenario.clans ?? []) {
    check(`ClanSeed "${clan.key}"`, "treasury", clan.treasury);
  }
  for (const cohort of scenario.cohorts ?? []) {
    check(`CohortSeed "${cohort.key}"`, "wallet", cohort.wallet);
  }
  for (const unit of scenario.productionUnits ?? []) {
    check(`ProductionUnitSeed "${unit.key}"`, "wallet", unit.wallet);
  }
  for (const authority of scenario.monetaryAuthorities ?? []) {
    check(`MonetaryAuthoritySeed "${authority.key}"`, "wallet", authority.wallet);
    for (const pool of authority.fxPools ?? []) {
      check(`FxPool "${pool.key}" of MonetaryAuthoritySeed "${authority.key}"`, "cash", pool.cash);
    }
  }
}
