import { describe, expect, it } from "vitest";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import { actorRefKey, type ActorRef } from "../domain/genesisLedger";
import { buildInitialWorld, type WorldState } from "./worldState";
import { settleFx } from "./fxSettlement";
import { quoteFx, resolveCanonicalFxPool } from "./fxWorldPoolAuthority";
import type { FxReservation } from "./fxQuoteReservation";
import {
  createFxSettlementId, createTransactionBundleId, initializeTickContext,
  type EconomicTransaction, type TickContext,
} from "./tickOrchestrator";
import { captureFxCloseOpening, reconcileAndPlanFxClose, type FxClosePolicy } from "./fxMonetaryClose";

const PAIR = "fxpool:currency:alpha-currency:beta";
const POLICY: FxClosePolicy = {
  flowPressureAlpha: 0.25, flowCoefficient: 0.08,
  reserveCoefficient: 0.02, maxAbsoluteLogMovePerTick: 0.03,
};
function fixture(): WorldState {
  const world = buildInitialWorld(baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 47);
  const { pool } = resolveCanonicalFxPool(world, PAIR);
  // Explicit M5 scenario boundary: ONE pool, not the legacy duplicated reverse pair.
  return {
    ...world,
    states: new Map([...world.states].map(([id, state]) => [id, {
      ...state, treasury: new Map([[pool.baseCurrencyId, 10_000], [pool.quoteCurrencyId, 10_000]]),
    }])),
    monetaryAuthorities: new Map([...world.monetaryAuthorities].map(([id, authority]) => [id, {
      ...authority, fxPools: new Map([...authority.fxPools].filter(([key]) => key === PAIR).map(([key, p]) => [key, {
        ...p, spotRateQuotePerBase: 1, transactionSpread: 0.01,
        minOperationalReserveBase: 1, minOperationalReserveQuote: 1,
        targetBaseReserveShare: 0.5, flowPressureEma: 0, maxRateMovePerTick: 0.05,
        cash: new Map([[p.baseCurrencyId, 10_000], [p.quoteCurrencyId, 10_000]]),
      }])),
    }])),
  };
}
function exchange(world: WorldState, tick: number, direction: "BASE_TO_QUOTE" | "QUOTE_TO_BASE", desired = 2,
  prior: readonly EconomicTransaction[] = [], suffix = "a") {
  const { pool } = resolveCanonicalFxPool(world, PAIR);
  const alpha = [...world.states.values()].find(s => s.seed.key === "state:alpha")!;
  const beta = [...world.states.values()].find(s => s.seed.key === "state:beta")!;
  const payer: ActorRef = { type: "STATE", stateId: direction === "BASE_TO_QUOTE" ? alpha.stateId : beta.stateId };
  const recipient: ActorRef = { type: "STATE", stateId: direction === "BASE_TO_QUOTE" ? beta.stateId : alpha.stateId };
  const input = direction === "BASE_TO_QUOTE" ? pool.baseCurrencyId : pool.quoteCurrencyId;
  const output = direction === "BASE_TO_QUOTE" ? pool.quoteCurrencyId : pool.baseCurrencyId;
  const reservation: FxReservation = {
    tick, requestId: `reserve:${tick}:${suffix}`, payerKey: actorRefKey(payer),
    quote: quoteFx(world, PAIR, input, output, desired, { maxInputAmount: 10_000 }),
  };
  const settled = settleFx(world, {
    settlementId: createFxSettlementId(`fxs:close:${tick}:${suffix}`), payer, recipient, pairId: PAIR,
    inputCurrencyId: input, outputCurrencyId: output, desiredOutputAmount: desired,
    maxInputAmount: 10_000, purpose: "TRADE_GOODS",
    originatingBundleId: createTransactionBundleId(`tb:close:${tick}:${suffix}`),
  }, { tick, reservation, priorTransactions: prior, recipientAcceptsOutputCurrency: true });
  return { world: settled?.world ?? world, transactions: settled?.transactions ?? prior, reservation, settled };
}
function context(tick: number, transactions: readonly EconomicTransaction[] = [], reservations: readonly FxReservation[] = []): TickContext {
  return { ...initializeTickContext(tick, 47), phase: 11, transactions, phase7FxReservations: reservations };
}

describe("M5 #675 exact redeemed FX reservation authority", () => {
  it.each(["BASE_TO_QUOTE", "QUOTE_TO_BASE"] as const)(
    "rejects canonically repriced sub-epsilon %s reservation overruns", direction => {
      const world = fixture(), tick = 7;
      const opening = captureFxCloseOpening(world, tick);
      const paid = exchange(world, tick, direction);
      expect(paid.settled).not.toBeNull();
      const before = captureFxCloseOpening(paid.world, tick);
      const authentic = paid.reservation;
      const pool = resolveCanonicalFxPool(world, PAIR).pool;
      const input = direction === "BASE_TO_QUOTE" ? pool.baseCurrencyId : pool.quoteCurrencyId;
      const output = direction === "BASE_TO_QUOTE" ? pool.quoteCurrencyId : pool.baseCurrencyId;
      const repriced = (desired: number): FxReservation => ({
        ...authentic,
        quote: quoteFx(world, PAIR, input, output, desired, { maxInputAmount: 10_000 }),
      });

      const exact = reconcileAndPlanFxClose(opening, paid.world,
        context(tick, paid.transactions, [authentic]), POLICY);
      expect(exact.pools[0]!.settlements).toBe(1);
      // Positive control: settlement may legitimately underfill its reservation.
      const larger = reconcileAndPlanFxClose(opening, paid.world,
        context(tick, paid.transactions, [repriced(3)]), POLICY);
      expect(larger.pools[0]!.settlements).toBe(1);
      expect(larger.pools[0]!.nextSpot).toBe(exact.pools[0]!.nextSpot);

      const smaller = repriced(2 - opening.moneyEpsilon / 4);
      const inputDelta = authentic.quote.requiredInputForFeasibleOutput -
        smaller.quote.requiredInputForFeasibleOutput;
      const outputDelta = authentic.quote.feasibleOutputAmount - smaller.quote.feasibleOutputAmount;
      // Negative control: both caps really are smaller, yet old cap+epsilon
      // comparisons would admit the real paid settlement in each direction.
      expect(inputDelta).toBeGreaterThan(0);
      expect(outputDelta).toBeGreaterThan(0);
      expect(inputDelta).toBeLessThan(opening.moneyEpsilon);
      expect(outputDelta).toBeLessThan(opening.moneyEpsilon);
      expect(reconcileAndPlanFxClose(opening, world,
        context(tick, [], [smaller]), POLICY).pools[0]!.settlements).toBe(0);
      expect(() => reconcileAndPlanFxClose(opening, paid.world,
        context(tick, paid.transactions, [smaller]), POLICY))
        .toThrow(/matching unspent reservation/);
      expect(captureFxCloseOpening(world, tick)).toEqual(opening);
      expect(captureFxCloseOpening(paid.world, tick)).toEqual(before);
      expect(reconcileAndPlanFxClose(opening, paid.world,
        context(tick, paid.transactions, [authentic]), POLICY)).toEqual(exact);
    },
  );

  it.each([
    ["BASE_TO_QUOTE", "FX_INPUT"],
    ["BASE_TO_QUOTE", "FX_OUTPUT"],
    ["QUOTE_TO_BASE", "FX_INPUT"],
    ["QUOTE_TO_BASE", "FX_OUTPUT"],
  ] as const)("independently rejects %s %s cap overruns", (direction, legType) => {
    const world = fixture(), tick = 8;
    const opening = captureFxCloseOpening(world, tick);
    const walletSnapshot = (w: WorldState) => [...w.states].map(([id, state]) =>
      [id, [...state.treasury.entries()]] as const);
    const openingWallets = walletSnapshot(world);
    const paid = exchange(world, tick, direction);
    expect(paid.settled).not.toBeNull();
    const authentic = paid.reservation;
    const [input, output] = paid.settled!.ledgerLegs;
    const before = captureFxCloseOpening(paid.world, tick);
    const paidWallets = walletSnapshot(paid.world);
    expect(paidWallets).not.toEqual(openingWallets);
    const exact = reconcileAndPlanFxClose(opening, paid.world,
      context(tick, paid.transactions, [authentic]), POLICY);
    expect(exact.pools[0]!.settlements).toBe(1);
    expect(input.moneyAmount).toBe(authentic.quote.requiredInputForFeasibleOutput);
    expect(output.moneyAmount).toBe(authentic.quote.feasibleOutputAmount);

    // Perturb just one journal leg, not the canonically priced reservation.
    // Both journal amount fields agree; the rate and pool residual remain
    // inside their legitimate accounting tolerance. Only one spending cap
    // is exceeded, so the other cap cannot mask a missing guard.
    const delta = opening.moneyEpsilon / 4;
    const forged = paid.settled!.ledgerLegs.map(leg => leg.type === legType
      ? { ...leg, amount: leg.moneyAmount + delta, moneyAmount: leg.moneyAmount + delta }
      : leg);
    const [forgedInput, forgedOutput] = forged;
    const inputCap = authentic.quote.requiredInputForFeasibleOutput;
    const outputCap = authentic.quote.feasibleOutputAmount;
    expect(forgedInput!.moneyAmount > inputCap).toBe(legType === "FX_INPUT");
    expect(forgedOutput!.moneyAmount > outputCap).toBe(legType === "FX_OUTPUT");
    const pool = resolveCanonicalFxPool(world, PAIR).pool;
    const expectedInput = direction === "BASE_TO_QUOTE"
      ? forgedOutput!.moneyAmount / (pool.spotRateQuotePerBase * (1 - pool.transactionSpread))
      : forgedOutput!.moneyAmount * pool.spotRateQuotePerBase * (1 + pool.transactionSpread);
    expect(Math.abs(expectedInput - forgedInput!.moneyAmount)).toBeLessThan(opening.moneyEpsilon);
    const afterPool = resolveCanonicalFxPool(paid.world, PAIR).pool;
    expect(Math.abs(afterPool.cash.get(input.currencyId)! -
      pool.cash.get(input.currencyId)! - forgedInput!.moneyAmount)).toBeLessThan(opening.moneyEpsilon);
    expect(Math.abs(afterPool.cash.get(output.currencyId)! -
      pool.cash.get(output.currencyId)! + forgedOutput!.moneyAmount)).toBeLessThan(opening.moneyEpsilon);

    expect(() => reconcileAndPlanFxClose(opening, paid.world,
      context(tick, forged, [authentic]), POLICY)).toThrow(/matching unspent reservation/);
    expect(walletSnapshot(world)).toEqual(openingWallets);
    expect(walletSnapshot(paid.world)).toEqual(paidWallets);
    expect(captureFxCloseOpening(world, tick)).toEqual(opening);
    expect(captureFxCloseOpening(paid.world, tick)).toEqual(before);
    expect(reconcileAndPlanFxClose(opening, paid.world,
      context(tick, paid.transactions, [authentic]), POLICY)).toEqual(exact);
  });
});
