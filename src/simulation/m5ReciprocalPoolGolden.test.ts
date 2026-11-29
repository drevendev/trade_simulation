/** #1224 / #676: actual BASE_TO_QUOTE trade under a finite quote reserve. */
import { expect, it } from "vitest";
import { createM5PreviewScenario, M5_PREVIEW_TICK } from "../diagnostics/m5PreviewScenario";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import { buildInitialWorld, type WorldState } from "./worldState";
import { executeM5AutonomousRegionalTradeTick } from "./m5AutonomousRegionalTradeTick";
import type { PhaseHandler } from "./tickOrchestrator";

const phase1: PhaseHandler = (world, context) => context.phase === 1 ? {
  ...context, effectiveJurisdictionByRegion: new Map([...world.regions].map(
    ([id, region]) => [id, region.controllerStateId] as const)),
} : context.phase === 2 ? { ...context, householdMarketIntents: [] } : context;

it("shrinks reverse-direction paid cargo before exhausting its quote reserve", () => {
  const { opening, options } = createM5PreviewScenario();
  // Omit the optional policy entirely: this golden isolates Phase-7 settlement.
  const { closeFxAtPhase11: _closePolicy, ...settlementOptions } = options;
  const baseline = buildInitialWorld(baselineScenario, baselineDefinitionPack,
    createDefaultSimulationConfig(), 42);
  const alpha = [...opening.monetaryAuthorities.values()].find(
    a => a.seed.key === "authority:alpha")!;
  const beta = [...opening.monetaryAuthorities.values()].find(
    a => a.seed.key === "authority:beta")!;
  const originalBeta = baseline.monetaryAuthorities.get(beta.authorityId)!;
  const [pair, baselinePool] = [...originalBeta.fxPools].find(([, p]) =>
    p.baseCurrencyId === beta.currencyId && p.quoteCurrencyId === alpha.currencyId)!;
  expect(alpha.fxPools.size).toBe(1);
  expect(beta.fxPools.size).toBe(0);
  expect(baselinePool).toBeDefined();
  // Select the actual reciprocal issuer-owned pair, never two competing pools.
  const pool = { ...baselinePool, spotRateQuotePerBase: 2, transactionSpread: 0.25 };
  const base = pool.baseCurrencyId;
  const quote = pool.quoteCurrencyId;
  const floor = pool.minOperationalReserveQuote;
  const initialCash = new Map(pool.cash);
  const moneyEpsilon = opening.simulationConfig.numeric.moneyEpsilon!;
  const quantityEpsilon = opening.simulationConfig.numeric.quantityEpsilon!;

  function run(headroom: number) {
    const cash = new Map(initialCash).set(quote, floor + headroom);
    const authorities = new Map(opening.monetaryAuthorities)
      .set(alpha.authorityId, { ...alpha, fxPools: new Map() })
      .set(beta.authorityId, { ...beta, fxPools: new Map([[pair, { ...pool, cash }]]) });
    const world: WorldState = { ...opening, monetaryAuthorities: authorities };
    const originalUnits = [...world.productionUnits].map(([id, unit]) =>
      [id, [...unit.wallet], [...unit.inputInventory]] as const);
    let observed = false;
    let gross = 0;
    let payout = 0;
    let inputPaid = 0;
    const result = executeM5AutonomousRegionalTradeTick(
      world, M5_PREVIEW_TICK, phase1, (_phase, current) => current,
      settlementOptions, (phase, before, after, context) => {
        if (phase !== 7) return;
        observed = true;
        const beforePool = before.monetaryAuthorities.get(beta.authorityId)!.fxPools.get(pair)!;
        const afterPool = after.monetaryAuthorities.get(beta.authorityId)!.fxPools.get(pair)!;
        const cargos = context.phase7DispatchedShipments ?? [];
        const journal = context.transactions.filter(tx => tx.phase === 7);
        const inputs = journal.filter(tx => tx.type === "FX_INPUT");
        const outputs = journal.filter(tx => tx.type === "FX_OUTPUT");
        expect(inputs).toHaveLength(cargos.length);
        expect(outputs).toHaveLength(cargos.length);
        for (const cargo of cargos) {
          expect(cargo.buyerPaymentCurrencyId).toBe(base);
          expect(cargo.invoiceCurrencyId).toBe(quote);
          const input = inputs.find(tx => tx.fxSettlementId === cargo.fxSettlementId)!;
          const output = outputs.find(tx => tx.fxSettlementId === cargo.fxSettlementId)!;
          const sale = journal.find(tx => tx.type === "TRADE_GOODS_SALE" &&
            tx.bundleId === "tb:" + cargo.id.slice(3))!;
          expect(input.source).toEqual(cargo.buyer);
          expect(output.destination).toEqual(cargo.seller);
          expect(input.currencyId).toBe(base);
          expect(output.currencyId).toBe(quote);
          expect(output.moneyAmount).toBeCloseTo(sale.moneyAmount!, 8);
          // BASE_TO_QUOTE pays output = input * e * (1 - spread).
          expect(output.moneyAmount).toBeCloseTo(input.moneyAmount! * 1.5, 8);
          expect(sale.quantity).toBeGreaterThan(0);
          expect(cargo.quantity).toBeGreaterThan(0);
          expect(cargo.quantity).toBeLessThanOrEqual(sale.quantity! + quantityEpsilon);
          expect(cargo.seller.type).toBe("PRODUCTION_UNIT");
          expect(cargo.buyer.type).toBe("PRODUCTION_UNIT");
          gross += sale.quantity!;
          payout += output.moneyAmount!;
          inputPaid += input.moneyAmount!;
        }
        for (const [id, unit] of before.productionUnits) {
          const sellerCargos = cargos.filter(c => c.seller.type === "PRODUCTION_UNIT" &&
            c.seller.productionUnitId === id);
          const buyerCargos = cargos.filter(c => c.buyer.type === "PRODUCTION_UNIT" &&
            c.buyer.productionUnitId === id);
          const successor = after.productionUnits.get(id)!;
          if (sellerCargos.length) {
            const sales = sellerCargos.map(c => journal.find(tx =>
              tx.type === "TRADE_GOODS_SALE" && tx.bundleId === "tb:" + c.id.slice(3))!);
            const quantity = sales.reduce((sum, tx) => sum + tx.quantity!, 0);
            const value = sales.reduce((sum, tx) => sum + tx.moneyAmount!, 0);
            const good = sellerCargos[0]!.goodId;
            expect(sellerCargos.every(c => c.goodId === good)).toBe(true);
            expect((unit.inputInventory.get(good) ?? 0) -
              (successor.inputInventory.get(good) ?? 0)).toBeCloseTo(quantity, 7);
            expect((successor.wallet.get(quote) ?? 0) -
              (unit.wallet.get(quote) ?? 0)).toBeCloseTo(value, 7);
          }
          if (buyerCargos.length) {
            const debit = buyerCargos.reduce((sum, c) => sum +
              c.buyerGoodsPaymentAmount + c.transportFeeAmount +
              c.tariffAmount + c.consumptionTaxAmount, 0);
            expect((unit.wallet.get(base) ?? 0) -
              (successor.wallet.get(base) ?? 0)).toBeCloseTo(debit, 7);
          }
        }
        expect(afterPool.cash.get(base)! - beforePool.cash.get(base)!).toBeCloseTo(inputPaid, 7);
        expect(beforePool.cash.get(quote)! - afterPool.cash.get(quote)!).toBeCloseTo(payout, 7);
        expect(afterPool.cash.get(quote)!).toBeGreaterThanOrEqual(floor - moneyEpsilon);
        expect(afterPool.spotRateQuotePerBase).toBe(2);
        expect(afterPool.transactionSpread).toBe(0.25);
      });
    expect(observed).toBe(true);
    expect(result.phaseTrace).toEqual([...Array(16).keys()]);
    expect(result.phaseBoundaryError).toBeUndefined();
    expect(result.reconciliationErrors).toBeNull();
    expect(result.context.transactions.some(tx => tx.phase === 4 &&
      tx.type === "MARKET_SALE" && (tx.moneyAmount ?? 0) > 0)).toBe(true);
    expect(world.monetaryAuthorities.get(beta.authorityId)!.fxPools.get(pair)!.cash)
      .toEqual(new Map(initialCash).set(quote, floor + headroom));
    expect([...world.productionUnits].map(([id, unit]) =>
      [id, [...unit.wallet], [...unit.inputInventory]] as const)).toEqual(originalUnits);
    return { result, gross, payout, inputPaid };
  }

  const funded = run(initialCash.get(quote)! - floor);
  expect(funded.gross).toBeGreaterThan(quantityEpsilon);
  expect(funded.payout).toBeGreaterThan(0);
  const scarce = run(funded.payout / 2);
  expect(scarce.gross).toBeGreaterThan(quantityEpsilon);
  expect(scarce.gross).toBeLessThan(funded.gross);
  expect(scarce.payout).toBeGreaterThan(0);
  expect(scarce.payout).toBeLessThan(funded.payout);
  expect(scarce.payout).toBeLessThanOrEqual(funded.payout / 2 + moneyEpsilon);
  const exhausted = run(0);
  expect(exhausted.gross).toBe(0);
  expect(exhausted.payout).toBe(0);
  expect(exhausted.inputPaid).toBe(0);
  const replay = run(funded.payout / 2);
  expect(replay.result.context.transactions).toEqual(scarce.result.context.transactions);
  expect(replay.result.world).toEqual(scarce.result.world);
});
