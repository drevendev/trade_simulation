import { describe, expect, it } from "vitest";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import { actorRefKey, type ActorRef } from "../domain/genesisLedger";
import { buildInitialWorld } from "./worldState";
import { settleFx } from "./fxSettlement";
import { quoteFx, resolveCanonicalFxPool } from "./fxWorldPoolAuthority";
import { captureFxCloseOpening, reconcileAndPlanFxClose } from "./fxMonetaryClose";
import {
  createFxSettlementId, createTransactionBundleId, initializeTickContext,
} from "./tickOrchestrator";

const PAIR = "fxpool:currency:alpha-currency:beta";
const POLICY = {
  flowPressureAlpha: 0.25, flowCoefficient: 0.08,
  reserveCoefficient: 0.02, maxAbsoluteLogMovePerTick: 0.03,
};

describe("M5 #675 FX monetary close input-cap round-trip correction", () => {
  it.each(["BASE_TO_QUOTE", "QUOTE_TO_BASE"] as const)(
    "accepts authentic corrected %s reservations, paid and unredeemed", direction => {
      const initial = buildInitialWorld(baselineScenario, baselineDefinitionPack,
        createDefaultSimulationConfig(), 47);
      const { pool } = resolveCanonicalFxPool(initial, PAIR);
      const world = {
        ...initial,
        states: new Map([...initial.states].map(([id, state]) => [id, {
          ...state, treasury: new Map([[pool.baseCurrencyId, 10_000], [pool.quoteCurrencyId, 10_000]]),
        }])),
        monetaryAuthorities: new Map([...initial.monetaryAuthorities].map(([id, authority]) => [id, {
          ...authority, fxPools: new Map([...authority.fxPools].filter(([key]) => key === PAIR)
            .map(([key, p]) => [key, {
              ...p, spotRateQuotePerBase: 1, transactionSpread: 0.01,
              minOperationalReserveBase: 1, minOperationalReserveQuote: 1,
              targetBaseReserveShare: 0.5, flowPressureEma: 0, maxRateMovePerTick: 0.05,
              cash: new Map([[p.baseCurrencyId, 10_000], [p.quoteCurrencyId, 10_000]]),
            }])),
        }])),
      };
      const fromBase = direction === "BASE_TO_QUOTE";
      const alpha = [...world.states.values()].find(s => s.seed.key === "state:alpha")!;
      const beta = [...world.states.values()].find(s => s.seed.key === "state:beta")!;
      const payer: ActorRef = { type: "STATE", stateId: fromBase ? alpha.stateId : beta.stateId };
      const recipient: ActorRef = { type: "STATE", stateId: fromBase ? beta.stateId : alpha.stateId };
      const inputCurrencyId = fromBase ? pool.baseCurrencyId : pool.quoteCurrencyId;
      const outputCurrencyId = fromBase ? pool.quoteCurrencyId : pool.baseCurrencyId;
      const cap = fromBase ? 0.169 : 1.011;
      const multiplier = fromBase ? 1 / (1 - 0.01) : 1 + 0.01;
      const rawOutput = cap / multiplier;
      // Negative control: naive division and multiplication overshoots this cap.
      expect(rawOutput * multiplier).toBeGreaterThan(cap);
      const quote = quoteFx(world, PAIR, inputCurrencyId, outputCurrencyId, 2, { maxInputAmount: cap });
      expect(quote.direction).toBe(direction);
      expect(quote.maxOutputByProvidedInput).toBe(rawOutput);
      expect(quote.feasibleOutputAmount).toBeGreaterThan(0);
      expect(quote.feasibleOutputAmount).toBeLessThan(rawOutput);
      expect(quote.requiredInputForFeasibleOutput).toBe(quote.feasibleOutputAmount * multiplier);
      expect(quote.requiredInputForFeasibleOutput).toBeLessThanOrEqual(cap);

      const tick = 7;
      const reservation = { tick, requestId: "reserve:roundtrip:7", payerKey: actorRefKey(payer), quote };
      const opening = captureFxCloseOpening(world, tick);
      const context = { ...initializeTickContext(tick, 47), phase: 11 as const,
        phase7FxReservations: [reservation] };
      const unredeemed = reconcileAndPlanFxClose(opening, world, context, POLICY);
      expect(unredeemed.pools[0]).toMatchObject({ settlements: 0, nextSpot: 1, logMove: 0 });
      const paid = settleFx(world, {
        settlementId: createFxSettlementId("fxs:roundtrip:7"), payer, recipient, pairId: PAIR,
        inputCurrencyId, outputCurrencyId, desiredOutputAmount: 2, maxInputAmount: cap,
        purpose: "TRADE_GOODS", originatingBundleId: createTransactionBundleId("tb:roundtrip:7"),
      }, { tick, reservation, priorTransactions: [], recipientAcceptsOutputCurrency: true });
      expect(paid).not.toBeNull();
      const paidOpening = captureFxCloseOpening(paid!.world, tick);
      const paidContext = { ...context, transactions: paid!.transactions };
      const close = reconcileAndPlanFxClose(opening, paid!.world, paidContext, POLICY);
      expect(close.pools[0]!.settlements).toBe(1);
      expect(close.activateTick).toBe(8);
      expect(close.pools[0]!.netFlowPressure).toBe(fromBase ? -1 : 1);
      expect(captureFxCloseOpening(world, tick)).toEqual(opening);
      expect(captureFxCloseOpening(paid!.world, tick)).toEqual(paidOpening);
      expect(reconcileAndPlanFxClose(opening, paid!.world, paidContext, POLICY)).toEqual(close);
      expect(reconcileAndPlanFxClose(opening, world, context, POLICY)).toEqual(unredeemed);
    },
  );
});
