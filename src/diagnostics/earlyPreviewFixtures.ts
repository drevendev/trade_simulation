/** Explicit, shared inputs for the transitional M1–M3 Pages receipts. */
import { buildInitialWorld } from "../simulation/worldState";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { createDefaultSimulationConfig, type SimulationConfig } from "../config/simulationConfig";
import { generateM1Preview } from "./m1Preview";
import { generateM2Preview } from "./m2Preview";
import { generateM3Preview, m3GoldenRunFixture } from "./m3Preview";

export function createMinimalConfig(): SimulationConfig {
  return {
    configVersion: "1.0.0",
    numeric: {
      moneyEpsilon: 1e-9,
      quantityEpsilon: 1e-9,
      populationEpsilon: 1e-6,
      rateEpsilon: 1e-12,
      reconciliationRelativeTolerance: 1e-9,
      maxFiniteMagnitude: 1e15,
    },
    cadence: {
      productionLifecycleReviewEveryTicks: 3,
      investmentReviewEveryTicks: 3,
      clanDistributionEveryTicks: 3,
      fiscalPolicyReviewEveryTicks: 3,
      monetaryPolicyReviewEveryTicks: 1,
      expansionReviewEveryTicks: 3,
      stateFormationReviewEveryTicks: 6,
    },
    markets: {
      shortageSignalWeight: 0.5,
      inventorySignalWeight: 0.5,
      basePriceAdjustmentSpeed: 0.1,
      maxAbsoluteLogPriceMovePerTick: 0.1,
      targetInventoryCoverageTicks: 1.0,
      expectationAlpha: 0.1,
    },
    trade: {},
    production: {},
    labor: {},
    population: {},
    clans: {},
    fiscal: {},
    monetary: {},
    expansion: {},
    events: {},
    performance: {},
  };
}

export function generateEarlyM1Preview() {
  return generateM1Preview(buildInitialWorld(baselineScenario, baselineDefinitionPack, createMinimalConfig(), 42));
}

export function generateEarlyM2Preview() {
  return generateM2Preview(buildInitialWorld(baselineScenario, baselineDefinitionPack, createMinimalConfig(), 42), 101);
}

export function generateEarlyM3Preview() {
  const world = buildInitialWorld(baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 42);
  return generateM3Preview(world, m3GoldenRunFixture(world));
}
