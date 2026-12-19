import { describe, expect, it } from "vitest";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { GoodId, RegionId, ShipmentId, StateId, TransportLinkId } from "../domain/id";
import { actorRefKey, type ActorRef } from "../domain/genesisLedger";
import { readActorWallet, readMarketActorInventory } from "./marketSettlementTransition";
import { quoteFx, resolveCanonicalFxPool } from "./fxWorldPoolAuthority";
import { validateTradeShipmentRegistry } from "./tradeShipmentState";
import { deliverDueTradeShipments } from "./tradeShipmentDelivery";
import { createFxSettlementId, createTransactionBundleId, createTransactionId } from "./tickOrchestrator";
import {
  settleCrossCurrencyTradeDispatch, type CrossCurrencyDispatchRequest,
} from "./phase7CrossCurrencyDispatch";
import { buildInitialWorld, type WorldState } from "./worldState";

import { createMarketIntentId, type MarketIntent } from "./marketIntent";
import {
  phase7FxOutputKey, phase7RegionCashKey, phase7RegionGoodKey,
} from "./phase7AggregateReservation";
import {
  phase7BuyerActorCashKey, phase7SellerEndpointKey,
} from "./phase7IntentMatching";
import {
  executePreparedCrossCurrencyTradePlan,
  type Phase7PreparedFxExecutionInput,
} from "./phase7PreparedFxExecution";

const GOOD = "good:food" as GoodId;

function fixture(reservedOutput = 30) {
  const root = buildInitialWorld(
    baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 47,
  );
  const cohorts = [...root.cohorts.values()];
  const pools = [...root.monetaryAuthorities.values()].flatMap((authority) =>
    [...authority.fxPools.keys()]);
  const match = [...root.transportLinks.values()].flatMap((link) => {
    const origin = root.regions.get(link.fromRegionId);
    const destination = root.regions.get(link.toRegionId);
    if (!origin || !destination || link.travelTicks === undefined ||
        origin.settlementCurrencyId === destination.settlementCurrencyId) return [];
    const pairId = pools.find((id) => {
      const pool = resolveCanonicalFxPool(root, id).pool;
      return (pool.baseCurrencyId === origin.settlementCurrencyId &&
        pool.quoteCurrencyId === destination.settlementCurrencyId) ||
        (pool.quoteCurrencyId === origin.settlementCurrencyId &&
          pool.baseCurrencyId === destination.settlementCurrencyId);
    });
    const sellerCohort = cohorts.find((cohort) =>
      cohort.seed.regionKey === origin.seed.key);
    const buyerCohort = cohorts.find((cohort) =>
      cohort.seed.regionKey === destination.seed.key);
    const receiverCohort = cohorts.find((cohort) =>
      cohort.seed.regionKey === origin.seed.key &&
      cohort.cohortId !== sellerCohort?.cohortId);
    return pairId && sellerCohort && buyerCohort && receiverCohort &&
      destination.controllerStateId
      ? [{ link, origin, destination, pairId, sellerCohort, buyerCohort, receiverCohort }]
      : [];
  })[0];
  if (!match) throw new Error("baseline lacks a paired cross-currency directed trade route");
  const { link, origin, destination, pairId,
    sellerCohort, buyerCohort, receiverCohort } = match;
  const seller: ActorRef = { type: "COHORT", cohortId: sellerCohort.cohortId };
  const buyer: ActorRef = { type: "COHORT", cohortId: buyerCohort.cohortId };
  const receiver: ActorRef = { type: "COHORT", cohortId: receiverCohort.cohortId };
  const treasury: ActorRef = { type: "STATE", stateId: destination.controllerStateId! };
  const sourceCurrency = origin.settlementCurrencyId;
  const destinationCurrency = destination.settlementCurrencyId;
  const cohortsNext = new Map(root.cohorts);
  cohortsNext.set(sellerCohort.cohortId, {
    ...sellerCohort, householdInventory:
      new Map(sellerCohort.householdInventory).set(GOOD, 10),
    wallet: new Map(sellerCohort.wallet).set(sourceCurrency, 5),
  });
  cohortsNext.set(buyerCohort.cohortId, {
    ...buyerCohort, wallet: new Map(buyerCohort.wallet).set(destinationCurrency, 100),
  });
  cohortsNext.set(receiverCohort.cohortId, {
    ...receiverCohort, wallet: new Map(receiverCohort.wallet).set(destinationCurrency, 1),
  });
  const world: WorldState = {
    ...root, cohorts: cohortsNext,
    transportLinks: new Map(root.transportLinks).set(link.linkId, {
      ...link, feeReceiver: receiver,
    }),
  };
  const reservation = {
    tick: 7,
    requestId: "fx:req:dispatch-7",
    payerKey: actorRefKey(buyer),
    quote: quoteFx(world, pairId, destinationCurrency, sourceCurrency,
      reservedOutput, { maxInputAmount: 100 }),
  };
  const request: CrossCurrencyDispatchRequest = {
    tick: 7,
    bundleId: createTransactionBundleId("tb:7:cross:1"),
    settlementId: createFxSettlementId("fxs:7:cross:1"),
    shipmentId: "sh:7:cross:1" as ShipmentId,
    originRegionId: origin.regionId,
    destinationRegionId: destination.regionId,
    transportLinkId: link.linkId,
    goodId: GOOD, seller, buyer,
    sellerInventoryBucket: "GENERAL",
    destinationInventoryBucket: "GENERAL",
    plannedQuantity: 2, sourceSellerNetUnitPrice: 3,
    cargoWeightPerUnit: 1,
    transportFeePerUnitDest: 0.5,
    tariffPerUnitDest: 0.25,
    consumptionTaxPerUnitDest: 0.25,
    fxPairId: pairId, reservation,
    phase1EligibleDirectedLinkIds: new Set<TransportLinkId>([link.linkId]),
    effectiveJurisdictionByRegion: new Map(
      [...world.regions].map(([id, region]) => [id, region.controllerStateId]),
    ),
    remainingCargoWeightByLink: new Map([[link.linkId, 50]]),
    priorTransactions: [],
  };
  return { world, request, seller, buyer, receiver, treasury,
    sourceCurrency, destinationCurrency };
}

function cash(world: WorldState, actor: ActorRef, currency: string): number {
  return readActorWallet(world, actor).get(
    currency as ReturnType<typeof readActorWallet> extends ReadonlyMap<infer K, number>
      ? K : never,
  ) ?? 0;
}
function stock(world: WorldState, request: CrossCurrencyDispatchRequest): number {
  return readMarketActorInventory(
    world, request.seller, request.sellerInventoryBucket,
  ).get(request.goodId) ?? 0;
}
function snapshot(world: WorldState, request: CrossCurrencyDispatchRequest) {
  // Detach nested values as well as Maps: a write through a shared receipt,
  // shipment, wallet or inventory reference must not change the witness.
  return structuredClone({
    regions: world.regions,
    states: world.states,
    currencies: world.currencies,
    monetaryAuthorities: world.monetaryAuthorities,
    clans: world.clans,
    cohorts: world.cohorts,
    productionUnits: world.productionUnits,
    markets: world.markets,
    transportLinks: world.transportLinks,
    shipments: world.shipments,
    pendingTransitions: world.pendingTransitions,
    request,
  });
}
function unchanged(world: WorldState, request: CrossCurrencyDispatchRequest,
  call: () => unknown) {
  const before = snapshot(world, request);
  expect(call).toThrow();
  expect(snapshot(world, request)).toEqual(before);
}

describe("M5 #673 atomic cross-currency Phase-7 dispatch", () => {
  it("rejects whitespace-only required typed ID suffixes before FX or goods mutation", () => {
    const { world, request } = fixture();
    const malformed: ReadonlyArray<Partial<CrossCurrencyDispatchRequest>> = [
      { bundleId: "tb:  \t" as CrossCurrencyDispatchRequest["bundleId"] },
      { settlementId: "fxs: \t " as CrossCurrencyDispatchRequest["settlementId"] },
      { shipmentId: "sh: \t" as CrossCurrencyDispatchRequest["shipmentId"] },
    ];
    for (const patch of malformed) {
      const invalid = { ...request, ...patch };
      unchanged(world, invalid, () => settleCrossCurrencyTradeDispatch(world, invalid));
      expect(() => settleCrossCurrencyTradeDispatch(world, invalid))
        .toThrow(/invalid (bundle ID|FX settlement ID|shipment ID)/);
    }
    expect(settleCrossCurrencyTradeDispatch(world, request)).not.toBeNull();
  });
  it("keeps the gross FX invoice, destroys routine cargo once and delivers only survivors", () => {
    const f = fixture();
    const link = f.world.transportLinks.get(f.request.transportLinkId)!;
    const world: WorldState = {
      ...f.world,
      transportLinks: new Map(f.world.transportLinks).set(link.linkId, {
        ...link, seed: { ...link.seed, routinePhysicalLossRate: 0.25 },
      }),
    };
    const buyerOpening = readMarketActorInventory(world, f.buyer, "GENERAL").get(GOOD) ?? 0;
    const result = settleCrossCurrencyTradeDispatch(world, f.request)!;
    const replay = settleCrossCurrencyTradeDispatch(world, f.request)!;
    expect(result.transactions).toEqual(replay.transactions);
    expect(result.shipment.quantity).toBe(1.5);
    expect(result.sizing.quantity).toBe(2);
    expect(result.fxReceipt.outputAmount).toBe(6);
    expect(stock(result.world, f.request)).toBe(8);
    const destroyed = result.newTransactions.filter(tx => tx.type === "GOODS_TRANSPORT_LOSS");
    expect(destroyed).toHaveLength(1);
    expect(destroyed[0]).toMatchObject({
      source: f.buyer, goodId: GOOD, quantity: 0.5, amount: 0.5,
      bundleId: f.request.bundleId,
    });
    expect(destroyed[0]!.currencyId).toBeUndefined();
    expect(destroyed[0]!.moneyAmount).toBeUndefined();
    expect(result.newTransactions.find(tx => tx.type === "SHIPMENT_DISPATCH")?.quantity).toBe(1.5);
    expect(result.newTransactions.find(tx => tx.type === "TRADE_GOODS_SALE")?.quantity).toBe(2);
    const delivered = deliverDueTradeShipments(result.world, {
      tick: result.shipment.arrivalTick,
      phase: result.shipment.arrivalTick === result.shipment.departureTick ? 7 : 1,
      priorTransactions: result.transactions,
    });
    expect(readMarketActorInventory(delivered.world, f.buyer, "GENERAL").get(GOOD))
      .toBeCloseTo(buyerOpening + 1.5, 12);
    expect(delivered.transactions.filter(tx => tx.type === "GOODS_TRANSPORT_LOSS")).toHaveLength(1);
  });

  it("rejects replaying an earlier tick's FX settlement while its goods remain in transit", () => {
    const f = fixture();
    const dispatched = settleCrossCurrencyTradeDispatch(f.world, f.request);
    expect(dispatched).not.toBeNull();
    const nextWorld = dispatched!.world;
    expect(nextWorld.shipments?.get(f.request.shipmentId)?.fxSettlementId)
      .toBe(f.request.settlementId);

    const next: CrossCurrencyDispatchRequest = {
      ...f.request,
      tick: f.request.tick + 1,
      bundleId: createTransactionBundleId("tb:8:cross:2"),
      shipmentId: "sh:8:cross:2" as ShipmentId,
      priorTransactions: [],
      reservation: {
        ...f.request.reservation,
        tick: f.request.tick + 1,
        requestId: "fx:req:dispatch-8",
        quote: quoteFx(nextWorld, f.request.fxPairId,
          f.destinationCurrency, f.sourceCurrency, 30, { maxInputAmount: 100 }),
      },
    };
    unchanged(nextWorld, next, () =>
      settleCrossCurrencyTradeDispatch(nextWorld, next));
    expect(() => settleCrossCurrencyTradeDispatch(nextWorld, next))
      .toThrow(/FX settlement ID already belongs to in-transit shipment/);
    expect(() => validateTradeShipmentRegistry(nextWorld)).not.toThrow();
    expect(nextWorld.shipments?.size).toBe(1);
  });

  it("rejects unrepresentable physical attrition before any FX, goods or journal effects", () => {
    const f = fixture();
    const link = f.world.transportLinks.get(f.request.transportLinkId)!;
    const world: WorldState = {
      ...f.world,
      transportLinks: new Map(f.world.transportLinks).set(link.linkId, {
        ...link, seed: { ...link.seed, routinePhysicalLossRate: 1 - Number.EPSILON },
      }),
    };
    unchanged(world, f.request, () => settleCrossCurrencyTradeDispatch(world, f.request));
  });

  it("commits one FX pair, seller goods, destination fees and shipment as one bundle", () => {
    const f = fixture();
    const { world, request } = f;
    const beforePool = resolveCanonicalFxPool(world, request.fxPairId).pool;
    const beforeSeller = cash(world, f.seller, f.sourceCurrency);
    const beforeBuyer = cash(world, f.buyer, f.destinationCurrency);
    const beforeFee = cash(world, f.receiver, f.destinationCurrency);
    const beforeTax = cash(world, f.treasury, f.destinationCurrency);
    const result = settleCrossCurrencyTradeDispatch(world, request)!;
    expect(result).not.toBeNull();
    expect(result.shipment.quantity).toBe(2);
    expect(result.shipment.destinationInventoryBucket).toBe("GENERAL");
    expect(result.shipment.buyerGoodsPaymentAmount).toBe(result.fxReceipt.inputAmount);
    expect(result.fxReceipt.outputAmount).toBe(6);
    expect(stock(result.world, request)).toBe(8);
    expect(stock(world, request)).toBe(10);
    expect(result.world.shipments?.get(request.shipmentId)).toEqual(result.shipment);
    expect(world.shipments?.size).toBe(0);
    expect(result.remainingCargoWeightByLink.get(request.transportLinkId)).toBe(48);
    expect(request.remainingCargoWeightByLink.get(request.transportLinkId)).toBe(50);
    expect(cash(result.world, f.seller, f.sourceCurrency) - beforeSeller).toBe(6);
    expect(beforeBuyer - cash(result.world, f.buyer, f.destinationCurrency))
      .toBeCloseTo(result.fxReceipt.inputAmount + 2, 9);
    expect(cash(result.world, f.receiver, f.destinationCurrency) - beforeFee).toBe(1);
    expect(cash(result.world, f.treasury, f.destinationCurrency) - beforeTax).toBe(1);
    const afterPool = resolveCanonicalFxPool(result.world, request.fxPairId).pool;
    expect(afterPool.cash.get(f.destinationCurrency)! -
      beforePool.cash.get(f.destinationCurrency)!).toBeCloseTo(
      result.fxReceipt.inputAmount, 9);
    expect(beforePool.cash.get(f.sourceCurrency)! -
      afterPool.cash.get(f.sourceCurrency)!).toBe(6);
    expect(result.newTransactions.map((tx) => tx.type)).toEqual([
      "TRADE_GOODS_SALE", "FX_INPUT", "FX_OUTPUT",
      "TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX",
      "SHIPMENT_DISPATCH",
    ]);
    expect(result.newTransactions.filter((tx) => tx.type === "FX_OUTPUT")).toHaveLength(1);
    expect(result.newTransactions.every((tx) => tx.bundleId === request.bundleId)).toBe(true);
    expect(new Set(result.newTransactions.map((tx) => tx.transactionId)).size).toBe(7);
    expect(() => validateTradeShipmentRegistry(result.world)).not.toThrow();
    // The invoice is informational: FX_OUTPUT supplies the actual seller money.
    expect(result.newTransactions.find((tx) => tx.type === "TRADE_GOODS_SALE")?.reason)
      .toMatch(/NONPOSTING/);
  });

  it("reconciles an exactly representable paid FX bundle without a tolerance", () => {
    const f = fixture();
    const { owningAuthorityId, pool } = resolveCanonicalFxPool(f.world, f.request.fxPairId);
    const authority = f.world.monetaryAuthorities.get(owningAuthorityId)!;
    // Test-only dyadic prices and balances: both FX directions have exact
    // binary64 input amounts. This is not a change to the lifetime numeric contract.
    const exactPool = {
      ...pool, spotRateQuotePerBase: 2, transactionSpread: 0,
      minOperationalReserveBase: 1, minOperationalReserveQuote: 1,
      cash: new Map([[pool.baseCurrencyId, 100], [pool.quoteCurrencyId, 100]]),
    };
    const world: WorldState = {
      ...f.world,
      monetaryAuthorities: new Map(f.world.monetaryAuthorities).set(owningAuthorityId, {
        ...authority, fxPools: new Map(authority.fxPools).set(pool.pairId, exactPool),
      }),
    };
    const request: CrossCurrencyDispatchRequest = {
      ...f.request,
      reservation: {
        ...f.request.reservation,
        quote: quoteFx(world, pool.pairId, f.destinationCurrency, f.sourceCurrency,
          30, { maxInputAmount: 100 }),
      },
    };
    const opening = structuredClone(snapshot(world, request));
    // Include every live wallet and pool, not just the six expected changes.
    const actorKey = (actor: ActorRef, currency: string) =>
      JSON.stringify(["actor", actorRefKey(actor), currency]);
    const poolKey = (owner: string, pair: string, currency: string) =>
      JSON.stringify(["pool", owner, pair, currency]);
    const cashSnapshot = (w: WorldState) => {
      const balances = new Map<string, number>();
      const addWallet = (actor: ActorRef) => {
        for (const [currency, value] of readActorWallet(w, actor)) {
          balances.set(actorKey(actor, currency), value);
        }
      };
      for (const cohortId of w.cohorts.keys()) addWallet({ type: "COHORT", cohortId });
      for (const clanId of w.clans.keys()) addWallet({ type: "CLAN", clanId });
      for (const stateId of w.states.keys()) addWallet({ type: "STATE", stateId });
      for (const productionUnitId of w.productionUnits.keys()) {
        addWallet({ type: "PRODUCTION_UNIT", productionUnitId });
      }
      for (const [owner, issuer] of w.monetaryAuthorities) {
        for (const [pair, fxPool] of issuer.fxPools) {
          for (const [currency, value] of fxPool.cash) {
            balances.set(poolKey(owner, pair, currency), value);
          }
        }
      }
      return balances;
    };
    const openingCash = cashSnapshot(world);
    const beforeFee = cash(world, f.receiver, f.destinationCurrency);
    const beforeTax = cash(world, f.treasury, f.destinationCurrency);
    const beforeBuyerGoods = readMarketActorInventory(world, f.buyer, "GENERAL").get(GOOD) ?? 0;
    // q=2, source invoice=6; e=2 quote/base with zero spread.
    const inputPrincipal = f.sourceCurrency === pool.baseCurrencyId ? 12 : 3;
    const result = settleCrossCurrencyTradeDispatch(world, request)!;
    expect(result).not.toBeNull();
    expect(result.sizing.quantity).toBe(2);
    expect(result.fxReceipt.inputAmount).toBe(inputPrincipal);
    expect(result.fxReceipt.outputAmount).toBe(6);
    const afterPool = resolveCanonicalFxPool(result.world, pool.pairId).pool;
    const buyerDelta = cash(result.world, f.buyer, f.destinationCurrency) - 100;
    const sellerDelta = cash(result.world, f.seller, f.sourceCurrency) - 5;
    const feeDelta = cash(result.world, f.receiver, f.destinationCurrency) - beforeFee;
    const taxDelta = cash(result.world, f.treasury, f.destinationCurrency) - beforeTax;
    const poolInputDelta = afterPool.cash.get(f.destinationCurrency)! - 100;
    const poolOutputDelta = afterPool.cash.get(f.sourceCurrency)! - 100;
    expect([buyerDelta, sellerDelta, feeDelta, taxDelta, poolInputDelta, poolOutputDelta])
      .toEqual([-inputPrincipal - 2, 6, 1, 1, inputPrincipal, -6]);
    expect(buyerDelta + feeDelta + taxDelta + poolInputDelta).toBe(0);
    expect(sellerDelta + poolOutputDelta).toBe(0);
    const expectedDeltas = new Map([
      [actorKey(f.buyer, f.destinationCurrency), -inputPrincipal - 2],
      [actorKey(f.seller, f.sourceCurrency), 6],
      [actorKey(f.receiver, f.destinationCurrency), 1],
      [actorKey(f.treasury, f.destinationCurrency), 1],
      [poolKey(owningAuthorityId, pool.pairId, f.destinationCurrency), inputPrincipal],
      [poolKey(owningAuthorityId, pool.pairId, f.sourceCurrency), -6],
    ]);
    const assertCashDeltas = (w: WorldState) => {
      const closing = cashSnapshot(w);
      const deltas = new Map<string, number>();
      for (const key of new Set([...openingCash.keys(), ...closing.keys()])) {
        const delta = (closing.get(key) ?? 0) - (openingCash.get(key) ?? 0);
        if (delta !== 0) deltas.set(key, delta);
      }
      expect(deltas).toEqual(expectedDeltas);
    };
    assertCashDeltas(result.world);
    expect(cashSnapshot(world)).toEqual(openingCash);
    // Result-only extra credit in the seller's opposite currency must fail.
    if (f.seller.type !== "COHORT") throw new Error("expected cohort seller");
    const sellerAfter = result.world.cohorts.get(f.seller.cohortId)!;
    const extraCredit: WorldState = {
      ...result.world,
      cohorts: new Map(result.world.cohorts).set(f.seller.cohortId, {
        ...sellerAfter, wallet: new Map(sellerAfter.wallet).set(f.destinationCurrency,
          (sellerAfter.wallet.get(f.destinationCurrency) ?? 0) + 1),
      }),
    };
    expect(() => assertCashDeltas(extraCredit)).toThrow();

    const postingTypes = new Set(["FX_INPUT", "FX_OUTPUT", "TRANSPORT_FEE",
      "IMPORT_TARIFF", "CONSUMPTION_TAX"]);
    const postings = result.newTransactions.filter(tx => postingTypes.has(tx.type));
    const poolAccount = { type: "FX_POOL", owningAuthorityId, pairId: pool.pairId };
    const buyerAccount = { type: "ACTOR", actor: f.buyer };
    const sellerAccount = { type: "ACTOR", actor: f.seller };
    const expected = [
      ["FX_INPUT", f.destinationCurrency, inputPrincipal, f.buyer, undefined,
        buyerAccount, poolAccount, request.settlementId, request.reservation.requestId],
      ["FX_OUTPUT", f.sourceCurrency, 6, undefined, f.seller,
        poolAccount, sellerAccount, request.settlementId, request.reservation.requestId],
      ["TRANSPORT_FEE", f.destinationCurrency, 1, f.buyer, f.receiver,
        undefined, undefined, undefined, undefined],
      ["IMPORT_TARIFF", f.destinationCurrency, 0.5, f.buyer, f.treasury,
        undefined, undefined, undefined, undefined],
      ["CONSUMPTION_TAX", f.destinationCurrency, 0.5, f.buyer, f.treasury,
        undefined, undefined, undefined, undefined],
    ];
    const assertPostings = (rows: typeof postings) => {
      expect(rows.map(tx => [
        tx.type, tx.currencyId, tx.moneyAmount, tx.source, tx.destination,
        "fromAccount" in tx ? tx.fromAccount : undefined,
        "toAccount" in tx ? tx.toAccount : undefined,
        tx.fxSettlementId,
        "fxReservationRequestId" in tx ? tx.fxReservationRequestId : undefined,
      ])).toEqual(expected);
      expect(rows.map(tx => tx.bundleId)).toEqual(expected.map(() => request.bundleId));
      expect(rows.map(tx => tx.amount)).toEqual(expected.map(row => row[2]));
    };
    assertPostings(postings);
    // This nonzero discrepancy is smaller than the normal money tolerance.
    const corrupted = postings.map(tx => tx.type === "IMPORT_TARIFF"
      ? { ...tx, moneyAmount: 0.5 + 2 ** -40 } : tx);
    expect(() => assertPostings(corrupted)).toThrow();
    const wrongPool = postings.map(tx => tx.type === "FX_INPUT"
      ? { ...tx, toAccount: { ...poolAccount, pairId: pool.pairId + ":wrong" } } : tx);
    expect(() => assertPostings(wrongPool)).toThrow();
    expect(postings.find(tx => tx.type === "TRANSPORT_FEE")?.destination).toEqual(f.receiver);
    expect(postings.find(tx => tx.type === "IMPORT_TARIFF")?.destination).toEqual(f.treasury);
    expect(postings.find(tx => tx.type === "CONSUMPTION_TAX")?.destination).toEqual(f.treasury);
    expect(result.newTransactions.find(tx => tx.type === "TRADE_GOODS_SALE")?.reason)
      .toMatch(/NONPOSTING/);
    expect(stock(result.world, request)).toBe(8);
    expect(result.shipment.quantity).toBe(2);
    expect(result.world.shipments?.get(request.shipmentId)).toEqual(result.shipment);
    expect(readMarketActorInventory(result.world, f.buyer, "GENERAL").get(GOOD) ?? 0)
      .toBe(beforeBuyerGoods);
    expect(result.remainingCargoWeightByLink.get(request.transportLinkId)).toBe(48);
    expect(snapshot(world, request)).toEqual(opening);
    expect(cash(world, f.receiver, f.destinationCurrency)).toBe(beforeFee);
    expect(cash(world, f.treasury, f.destinationCurrency)).toBe(beforeTax);
  });

  it("shrinks a reserved FX lot before goods move and recalculates every destination charge", () => {
    const f = fixture(3);
    const result = settleCrossCurrencyTradeDispatch(f.world, f.request)!;
    expect(result.shipment.quantity).toBeGreaterThan(0);
    expect(result.shipment.quantity).toBeLessThan(2);
    expect(result.fxReceipt.outputAmount).toBe(result.shipment.quantity * 3);
    expect(result.shipment.tariffAmount).toBe(result.shipment.quantity * 0.25);
    expect(result.shipment.transportFeeAmount).toBe(result.shipment.quantity * 0.5);
    expect(result.shipment.consumptionTaxAmount).toBe(result.shipment.quantity * 0.25);
    expect(stock(f.world, f.request)).toBe(10);
    expect(stock(result.world, f.request))
      .toBeCloseTo(10 - result.shipment.quantity, 12);
    expect(result.remainingCargoWeightByLink.get(f.request.transportLinkId))
      .toBe(50 - result.shipment.quantity);
  });

  it("conserves goods when partial FX allocation suffers routine dispatch loss", () => {
    const f = fixture(3);
    const link = f.world.transportLinks.get(f.request.transportLinkId)!;
    const world: WorldState = {
      ...f.world,
      transportLinks: new Map(f.world.transportLinks).set(link.linkId, {
        ...link, seed: { ...link.seed, routinePhysicalLossRate: 0.25 },
      }),
    };
    const openingSellerGoods = stock(world, f.request);
    const openingBuyerGoods = readMarketActorInventory(world, f.buyer, "GENERAL")
      .get(GOOD) ?? 0;
    const openingBuyerCash = cash(world, f.buyer, f.destinationCurrency);
    const before = snapshot(world, f.request);

    const result = settleCrossCurrencyTradeDispatch(world, f.request)!;
    const replay = settleCrossCurrencyTradeDispatch(world, f.request)!;
    const gross = result.sizing.quantity;
    const surviving = result.shipment.quantity;
    const losses = result.newTransactions.filter(tx => tx.type === "GOODS_TRANSPORT_LOSS");
    expect(gross).toBeGreaterThan(0);
    expect(gross).toBeLessThan(f.request.plannedQuantity);
    expect(surviving).toBeCloseTo(gross * 0.75, 12);
    expect(losses).toHaveLength(1);
    expect(losses[0]).toMatchObject({
      source: f.buyer, goodId: GOOD, bundleId: f.request.bundleId,
    });
    expect(losses[0]!.quantity).toBeCloseTo(gross - surviving, 12);
    expect(losses[0]!.moneyAmount).toBeUndefined();
    expect(losses[0]!.currencyId).toBeUndefined();
    expect(openingSellerGoods - stock(result.world, f.request)).toBeCloseTo(gross, 12);
    expect(surviving + losses[0]!.quantity!).toBeCloseTo(gross, 12);
    expect(result.remainingCargoWeightByLink.get(f.request.transportLinkId))
      .toBeCloseTo(50 - gross, 12);
    expect(result.fxReceipt.outputAmount).toBeCloseTo(gross * 3, 12);
    expect(result.shipment.buyerGoodsPaymentAmount).toBe(result.fxReceipt.inputAmount);
    expect(result.shipment.transportFeeAmount).toBeCloseTo(gross * 0.5, 12);
    expect(result.shipment.tariffAmount).toBeCloseTo(gross * 0.25, 12);
    expect(result.shipment.consumptionTaxAmount).toBeCloseTo(gross * 0.25, 12);
    expect(openingBuyerCash - cash(result.world, f.buyer, f.destinationCurrency))
      .toBeCloseTo(result.fxReceipt.inputAmount + gross, 9);
    expect(result.transactions).toEqual(replay.transactions);
    expect([...result.world.shipments!]).toEqual([...replay.world.shipments!]);
    expect(snapshot(world, f.request)).toEqual(before);

    const arrival = {
      tick: result.shipment.arrivalTick,
      phase: (result.shipment.arrivalTick === result.shipment.departureTick ? 7 : 1) as 1 | 7,
      priorTransactions: result.transactions,
    };
    const delivered = deliverDueTradeShipments(result.world, arrival);
    expect(readMarketActorInventory(delivered.world, f.buyer, "GENERAL").get(GOOD))
      .toBeCloseTo(openingBuyerGoods + surviving, 12);
    expect(delivered.world.shipments?.size).toBe(0);
    expect(delivered.transactions.filter(tx => tx.type === "GOODS_TRANSPORT_LOSS"))
      .toHaveLength(1);
    const repeated = deliverDueTradeShipments(delivered.world, {
      ...arrival, priorTransactions: delivered.transactions,
    });
    expect(repeated.newTransactions).toEqual([]);
    expect(repeated.world).toBe(delivered.world);
  });

  it("replays deterministically without changing caller-owned state, journal or pool", () => {
    const f = fixture();
    const before = snapshot(f.world, f.request);
    const a = settleCrossCurrencyTradeDispatch(f.world, f.request)!;
    const b = settleCrossCurrencyTradeDispatch(f.world, f.request)!;
    expect(a.sizing).toEqual(b.sizing);
    expect(a.transactions).toEqual(b.transactions);
    expect([...a.world.shipments!]).toEqual([...b.world.shipments!]);
    expect([...a.remainingCargoWeightByLink]).toEqual([...b.remainingCargoWeightByLink]);
    expect(snapshot(f.world, f.request)).toEqual(before);
  });

  it("rejects stale reservation, illegal link and duplicate execution without partial posting", () => {
    const f = fixture();
    unchanged(f.world, f.request, () => settleCrossCurrencyTradeDispatch(f.world, {
      ...f.request, reservation: { ...f.request.reservation, tick: 6 },
    }));
    unchanged(f.world, f.request, () => settleCrossCurrencyTradeDispatch(f.world, {
      ...f.request, phase1EligibleDirectedLinkIds: new Set(),
    }));
    const first = settleCrossCurrencyTradeDispatch(f.world, f.request)!;
    const repeated = { ...f.request, priorTransactions: first.transactions,
      remainingCargoWeightByLink: first.remainingCargoWeightByLink };
    unchanged(first.world, repeated,
      () => settleCrossCurrencyTradeDispatch(first.world, repeated));
  });

  it("rejects malformed committed transaction IDs before any FX or stock effect", () => {
    const f = fixture();
    const prior = {
      ...settleCrossCurrencyTradeDispatch(f.world, f.request)!.newTransactions
        .find((tx) => tx.type === "TRANSPORT_FEE")!,
      transactionId: createTransactionId("tx:earlier:valid"),
      bundleId: createTransactionBundleId("tb:earlier:valid"),
    };
    for (const invalid of ["tx:", "tx:   ", "unprefixed", undefined, 17]) {
      const corrupted = { ...f.request, priorTransactions: [{ ...prior,
        transactionId: invalid as unknown as typeof prior.transactionId }] };
      unchanged(f.world, corrupted,
        () => settleCrossCurrencyTradeDispatch(f.world, corrupted));
      expect(() => settleCrossCurrencyTradeDispatch(f.world, corrupted))
        .toThrow(/malformed committed journal transaction identity/);
    }
  });

  it("refuses malformed optional committed-journal provenance IDs before any FX posting", () => {
    const f = fixture();
    const prior = {
      ...settleCrossCurrencyTradeDispatch(f.world, f.request)!.newTransactions
        .find((tx) => tx.type === "TRANSPORT_FEE")!,
      transactionId: createTransactionId("tx:prior:reference:fx"),
      bundleId: createTransactionBundleId("tb:prior:reference:fx"),
      originatingTransactionId: createTransactionId("tx:prior:origin:fx"),
      fxSettlementId: createFxSettlementId("fxs:prior:reference:fx"),
    };
    const accepted = { ...f.request, priorTransactions: [prior] };
    expect(settleCrossCurrencyTradeDispatch(f.world, accepted)!.transactions)
      .toHaveLength(settleCrossCurrencyTradeDispatch(f.world, accepted)!.newTransactions.length + 1);
    for (const [field, value] of [
      ["bundleId", "tb:"],
      ["bundleId", "wrong:bundle"],
      ["bundleId", 42],
      ["originatingTransactionId", "tx:   "],
      ["originatingTransactionId", "wrong:origin"],
      ["fxSettlementId", "fxs:"],
      ["fxSettlementId", "wrong:fx"],
    ] as const) {
      const damaged = { ...prior, [field]: value };
      const corrupted = { ...f.request, priorTransactions: [damaged as typeof prior] };
      unchanged(f.world, corrupted, () => settleCrossCurrencyTradeDispatch(f.world, corrupted));
      expect(() => settleCrossCurrencyTradeDispatch(f.world, corrupted))
        .toThrow(/malformed committed journal reference identity/);
    }
  });

  it("refuses prior trades from other ticks or later phases before FX, fees or cargo", () => {
    const f = fixture();
    const earlier = {
      ...settleCrossCurrencyTradeDispatch(f.world, f.request)!.newTransactions
        .find((tx) => tx.type === "TRANSPORT_FEE")!,
      transactionId: createTransactionId("tx:prior:journal-tick:fx"),
      bundleId: createTransactionBundleId("tb:prior:journal-tick:fx"),
    };
    // Independent journal rows from the current tick remain composable.
    const valid = { ...f.request, priorTransactions: [earlier] };
    const settled = settleCrossCurrencyTradeDispatch(f.world, valid)!;
    expect(settled.transactions).toHaveLength(settled.newTransactions.length + 1);

    for (const bad of [
      { ...earlier, tick: f.request.tick - 1 },
      { ...earlier, tick: f.request.tick + 1 },
      { ...earlier, tick: Number.NaN },
      { ...earlier, phase: 8 as typeof earlier.phase },
      { ...earlier, phase: -1 as typeof earlier.phase },
    ]) {
      const stale = { ...f.request, priorTransactions: [bad] };
      unchanged(f.world, stale, () => settleCrossCurrencyTradeDispatch(f.world, stale));
      expect(() => settleCrossCurrencyTradeDispatch(f.world, stale))
        .toThrow(/committed journal contains an out-of-tick or future-phase transaction/);
    }
  });

  it("rejects non-finite committed journal amounts before posting a new FX-backed lot", () => {
    const f = fixture();
    const earlier = {
      ...settleCrossCurrencyTradeDispatch(f.world, f.request)!.newTransactions
        .find((tx) => tx.type === "TRANSPORT_FEE")!,
      transactionId: createTransactionId("tx:prior:finite:fx"),
      bundleId: createTransactionBundleId("tb:prior:finite:fx"),
    };
    const accepted = { ...f.request, priorTransactions: [earlier] };
    const valid = settleCrossCurrencyTradeDispatch(f.world, accepted)!;
    expect(valid.transactions).toHaveLength(valid.newTransactions.length + 1);
    for (const damaged of [
      { ...earlier, amount: Number.NaN },
      { ...earlier, amount: undefined as unknown as number },
      { ...earlier, moneyAmount: Number.POSITIVE_INFINITY },
      { ...earlier, quantity: Number.NaN },
      { ...earlier, unitPrice: Number.NEGATIVE_INFINITY },
      { ...earlier, grossMoneyAmount: Number.POSITIVE_INFINITY },
      { ...earlier, assessedTaxAmount: Number.NaN },
      { ...earlier, taxAmount: Number.NaN },
    ]) {
      const poisoned = { ...f.request, priorTransactions: [damaged] };
      unchanged(f.world, poisoned, () => settleCrossCurrencyTradeDispatch(f.world, poisoned));
      expect(() => settleCrossCurrencyTradeDispatch(f.world, poisoned))
        .toThrow(/committed journal contains non-finite economic amount/);
    }
  });

  it("rejects duplicated prior transaction IDs across unrelated FX bundles before settlement", () => {
    const f = fixture();
    const sample = settleCrossCurrencyTradeDispatch(f.world, f.request)!;
    const fee = sample.newTransactions.find((tx) => tx.type === "TRANSPORT_FEE")!;
    const prior = {
      ...fee,
      transactionId: createTransactionId("tx:prior:independent:1"),
      bundleId: createTransactionBundleId("tb:prior:independent:1"),
    };
    // A distinct valid prior bundle must remain composable with a new FX lot.
    const valid = { ...f.request, priorTransactions: [prior] };
    const settled = settleCrossCurrencyTradeDispatch(f.world, valid);
    expect(settled?.transactions).toHaveLength(1 + settled!.newTransactions.length);

    // Different bundles cannot share one committed transaction identity.
    const duplicate = {
      ...prior, bundleId: createTransactionBundleId("tb:prior:independent:2"),
    };
    const corrupted = { ...f.request, priorTransactions: [prior, duplicate] };
    unchanged(f.world, corrupted,
      () => settleCrossCurrencyTradeDispatch(f.world, corrupted));
    expect(() => settleCrossCurrencyTradeDispatch(f.world, corrupted))
      .toThrow(/duplicate committed journal transaction identity/);
  });

  it("refuses missing fee receiver or destination tax authority and keeps source world intact", () => {
    const f = fixture();
    const link = f.world.transportLinks.get(f.request.transportLinkId)!;
    const missingReceiver: WorldState = {
      ...f.world,
      transportLinks: new Map(f.world.transportLinks).set(link.linkId, {
        ...link, feeReceiver: null,
      }),
    };
    unchanged(missingReceiver, f.request,
      () => settleCrossCurrencyTradeDispatch(missingReceiver, f.request));
    const noController = new Map(f.request.effectiveJurisdictionByRegion);
    noController.set(f.request.destinationRegionId, null);
    unchanged(f.world, f.request, () => settleCrossCurrencyTradeDispatch(f.world, {
      ...f.request, effectiveJurisdictionByRegion: noController,
    }));
  });

  it("uses the frozen State border, not the FX currency border, for import tariff authority", () => {
    const f = fixture();
    const destinationController = f.request.effectiveJurisdictionByRegion.get(
      f.request.destinationRegionId,
    );
    if (!destinationController) throw new Error("fixture needs a destination State");

    // A jurisdiction transition can leave two Regions in one State with
    // distinct settlement currencies. FX remains necessary, tariff does not.
    const sameState = new Map(f.request.effectiveJurisdictionByRegion);
    sameState.set(f.request.originRegionId, destinationController);
    const illegalTariff: CrossCurrencyDispatchRequest = {
      ...f.request, effectiveJurisdictionByRegion: sameState,
    };
    unchanged(f.world, illegalTariff, () =>
      settleCrossCurrencyTradeDispatch(f.world, illegalTariff));
    expect(() => settleCrossCurrencyTradeDispatch(f.world, illegalTariff))
      .toThrow(/same-State cross-currency route cannot charge an import tariff/);

    const tariffFree: CrossCurrencyDispatchRequest = {
      ...illegalTariff, tariffPerUnitDest: 0,
    };
    const settled = settleCrossCurrencyTradeDispatch(f.world, tariffFree);
    expect(settled).not.toBeNull();
    expect(settled!.shipment.tariffAmount).toBe(0);
    expect(settled!.newTransactions.filter(tx => tx.type === "IMPORT_TARIFF"))
      .toHaveLength(0);
    expect(settled!.fxReceipt.outputAmount).toBeGreaterThan(0);

    // No arbitrary State identifier can authorize an origin border, even if
    // the seller is a non-State actor in an otherwise valid cargo route.
    const unknownOrigin = new Map(f.request.effectiveJurisdictionByRegion);
    unknownOrigin.set(f.request.originRegionId,
      "state:missing-phase1" as typeof destinationController);
    const forged: CrossCurrencyDispatchRequest = {
      ...f.request, effectiveJurisdictionByRegion: unknownOrigin,
    };
    unchanged(f.world, forged, () => settleCrossCurrencyTradeDispatch(f.world, forged));
    expect(() => settleCrossCurrencyTradeDispatch(f.world, forged))
      .toThrow(/current origin controller State is missing/);
  });

  it("requires a complete current Phase-1 world snapshot before FX dispatch", () => {
    const f = fixture();
    const unrelatedRegionId = [...f.world.regions.keys()].find((id) =>
      id !== f.request.originRegionId && id !== f.request.destinationRegionId);
    if (!unrelatedRegionId) throw new Error("fixture needs a third live Region");
    const baseline = f.request.effectiveJurisdictionByRegion;

    // A per-route-only check wrongly accepts every one of these snapshots.
    const missing = new Map(baseline);
    missing.delete(unrelatedRegionId);
    const extra = new Map(baseline).set(
      "region:ghost-fx-phase1" as RegionId, null,
    );
    const unknownController = new Map(baseline).set(
      unrelatedRegionId, "state:ghost-fx-phase1" as StateId,
    );
    for (const jurisdiction of [missing, extra, unknownController]) {
      const forged: CrossCurrencyDispatchRequest = {
        ...f.request, effectiveJurisdictionByRegion: jurisdiction,
      };
      unchanged(f.world, forged, () => settleCrossCurrencyTradeDispatch(f.world, forged));
      expect(() => settleCrossCurrencyTradeDispatch(f.world, forged))
        .toThrow(/incomplete or invalid world-wide Phase-1 jurisdiction/);
    }

    // A real Phase-1 controller change on an unrelated Region remains legal:
    // historical seed jurisdiction must never override the frozen snapshot.
    const nextController = [...f.world.states.keys()].find((id) =>
      id !== baseline.get(unrelatedRegionId));
    if (!nextController) throw new Error("fixture needs a successor State");
    const succession: CrossCurrencyDispatchRequest = {
      ...f.request,
      effectiveJurisdictionByRegion: new Map(baseline).set(
        unrelatedRegionId, nextController,
      ),
    };
    const settled = settleCrossCurrencyTradeDispatch(f.world, succession);
    expect(settled).not.toBeNull();
    expect(settled!.shipment.quantity).toBeGreaterThan(0);
    expect(stock(f.world, succession)).toBe(10);
    expect(f.world.shipments?.size).toBe(0);
  });

  it("fails FX seller-credit precision without removing goods or publishing any journal", () => {
    const f = fixture();
    if (f.seller.type !== "COHORT") throw new Error("fixture needs a cohort seller");
    const c = f.world.cohorts.get(f.seller.cohortId)!;
    const huge: WorldState = { ...f.world,
      cohorts: new Map(f.world.cohorts).set(f.seller.cohortId, {
        ...c, wallet: new Map(c.wallet).set(f.sourceCurrency, 1e16),
      }),
    };
    // A +6 balance change at 1e16 is representable; +3 rounds up to +4.
    const oneUnit = { ...f.request, plannedQuantity: 1 };
    unchanged(huge, oneUnit, () => settleCrossCurrencyTradeDispatch(huge, oneUnit));
  });

  it("rolls back a fee-recipient precision failure that occurs AFTER FX staging", () => {
    const f = fixture();
    if (f.receiver.type !== "COHORT") throw new Error("fixture needs cohort receiver");
    const c = f.world.cohorts.get(f.receiver.cohortId)!;
    const huge: WorldState = { ...f.world,
      cohorts: new Map(f.world.cohorts).set(f.receiver.cohortId, {
        ...c, wallet: new Map(c.wallet).set(f.destinationCurrency, 1e16),
      }),
    };
    unchanged(huge, f.request, () => settleCrossCurrencyTradeDispatch(huge, f.request));
  });

  it("preserves every opening owner when a late destination treasury credit is unrepresentable", () => {
    const f = fixture();
    const first = settleCrossCurrencyTradeDispatch(f.world, f.request)!;
    validateTradeShipmentRegistry(first.world);
    // Keep valid existing cargo and journal data, but detach their frozen
    // values so the sensitivity controls can simulate nested leaked writes.
    const cargo = structuredClone(first.shipment);
    const paidWorld: WorldState = {
      ...first.world, shipments: new Map(first.world.shipments).set(cargo.id, cargo),
    };
    const second: CrossCurrencyDispatchRequest = {
      ...f.request,
      bundleId: createTransactionBundleId("tb:7:cross:second"),
      settlementId: createFxSettlementId("fxs:7:cross:second"),
      shipmentId: "sh:7:cross:second" as ShipmentId,
      plannedQuantity: 1,
      priorTransactions: structuredClone(first.transactions),
      remainingCargoWeightByLink: first.remainingCargoWeightByLink,
      reservation: {
        ...f.request.reservation,
        requestId: "fx:req:dispatch-7-second",
        quote: quoteFx(paidWorld, f.request.fxPairId,
          f.destinationCurrency, f.sourceCurrency, 3, { maxInputAmount: 60 }),
      },
    };
    expect(paidWorld.shipments?.size).toBe(1);
    expect(second.priorTransactions.length).toBeGreaterThan(0);
    const normal = settleCrossCurrencyTradeDispatch(paidWorld, second)!;
    expect(normal.world.shipments?.size).toBe(2);
    expect(normal.shipment.quantity).toBe(1);
    expect(normal.shipment.tariffAmount).toBe(0.25);
    expect(normal.shipment.consumptionTaxAmount).toBe(0.25);
    expect(normal.shipment.transportFeeAmount).toBe(0.5);

    if (f.treasury.type !== "STATE") throw new Error("fixture needs a State treasury");
    const state = paidWorld.states.get(f.treasury.stateId)!;
    const treasury = new Map(state.treasury).set(f.destinationCurrency, 1e16);
    const huge: WorldState = {
      ...paidWorld, states: new Map(paidWorld.states).set(state.stateId, { ...state, treasury }),
    };
    // The second shipment's combined destination treasury credit of 0.5
    // rounds away at 1e16, after a fresh FX reservation has been staged.
    const opening = snapshot(huge, second);
    expect(() => settleCrossCurrencyTradeDispatch(huge, second))
      .toThrow(/Phase-7 money bundle: money leg cannot be represented/);
    expect(snapshot(huge, second)).toEqual(opening);

    // Independent nested sensitivity controls: a leaked write must not
    // change the saved witness via an aliased treasury, cargo or journal.
    treasury.set(f.destinationCurrency, 1e16 + 2);
    expect(snapshot(huge, second)).not.toEqual(opening);
    treasury.set(f.destinationCurrency, 1e16);
    expect(snapshot(huge, second)).toEqual(opening);
    const quantity = cargo.quantity;
    Object.assign(cargo, { quantity: quantity + 1 });
    expect(snapshot(huge, second)).not.toEqual(opening);
    Object.assign(cargo, { quantity });
    expect(snapshot(huge, second)).toEqual(opening);
    const prior = second.priorTransactions[0]!;
    const tick = prior.tick;
    Object.assign(prior, { tick: tick + 1 });
    expect(snapshot(huge, second)).not.toEqual(opening);
    Object.assign(prior, { tick });
    expect(snapshot(huge, second)).toEqual(opening);
  });

  it("fails an unobservable physical stock removal before attempting FX", () => {
    const f = fixture();
    if (f.seller.type !== "COHORT") throw new Error("fixture needs cohort seller");
    const c = f.world.cohorts.get(f.seller.cohortId)!;
    const huge: WorldState = { ...f.world,
      cohorts: new Map(f.world.cohorts).set(f.seller.cohortId, {
        ...c, householdInventory: new Map(c.householdInventory).set(GOOD, 1e16),
      }),
    };
    // Subtracting 2 from 1e16 is representable; subtracting 1 is not.
    const oneUnit = { ...f.request, plannedQuantity: 1 };
    unchanged(huge, oneUnit, () => settleCrossCurrencyTradeDispatch(huge, oneUnit));
  });

  it("preserves a foreign transport receiver's destination-currency funds without implicit FX", () => {
    const f = fixture();
    const origin = f.world.regions.get(f.request.originRegionId)!;
    const destination = f.world.regions.get(f.request.destinationRegionId)!;
    expect(origin.settlementCurrencyId).not.toBe(destination.settlementCurrencyId);
    expect(f.receiver.type).toBe("COHORT");
    const result = settleCrossCurrencyTradeDispatch(f.world, f.request)!;
    expect(cash(result.world, f.receiver, f.destinationCurrency))
      .toBe(cash(f.world, f.receiver, f.destinationCurrency) + 1);
    expect(result.newTransactions.filter((tx) => tx.type === "FX_INPUT")).toHaveLength(1);
  });
});

/** Prepared FX-only execution is a distinct opt-in bridge, not a second FX writer. */
function preparedFxFixture() {
  const f = fixture();
  const origin = f.world.regions.get(f.request.originRegionId)!;
  const destination = f.world.regions.get(f.request.destinationRegionId)!;
  const unitFxInput = quoteFx(
    f.world, f.request.fxPairId,
    destination.settlementCurrencyId, origin.settlementCurrencyId, 3,
  ).requiredInputAmountAtDesiredOutput;
  const gross = unitFxInput + 1;
  const planId = "plan:7:fx";
  const sellerIntent: MarketIntent = {
    id: createMarketIntentId("mi:7:fx:sell"),
    actor: f.seller, regionId: origin.regionId, goodId: GOOD,
    side: "SELL", purpose: "INVENTORY_REBALANCE",
    desiredQuantity: 5, minimumReserveQuantity: 0,
    sourcePlanId: "plan:7:fx:sell",
  };
  const buyerIntent: MarketIntent = {
    id: createMarketIntentId("mi:7:fx:buy"),
    actor: f.buyer, regionId: destination.regionId, goodId: GOOD,
    side: "BUY", purpose: "CONSUMPTION",
    desiredQuantity: 5, maxSpend: 50,
    sourcePlanId: "plan:7:fx:buy",
  };
  const input: Phase7PreparedFxExecutionInput = {
    tick: 7,
    planInput: {
      opportunities: [{
        planId, linkId: f.request.transportLinkId,
        originRegionId: origin.regionId, destinationRegionId: destination.regionId,
        goodId: GOOD, authorizedAtPhase1: true,
        exportableQuantity: 2, residualImportDemandQuantity: 2,
        buyerRemainingBudgetDest: 50, cargoWeightPerUnit: 1,
        destinationReferenceGrossUnitPrice: gross + 8,
        landedGrossUnitCostDest: gross,
        sourceSellerNetUnitPrice: 3,
        destinationReferenceNetUnitPrice: gross + 8,
        estimatedTransportUnitCostDest: 0.5, estimatedTariffRate: 0.1,
        estimatedFxInputPerSourceCurrency: unitFxInput / 3,
        shortageRateDestination: 0.2, fxFeasibleQuantity: 2,
      }],
      scorePolicy: {
        tradeProfitWeight: 1, shortageWeight: 1,
        minimumTradeScore: 0.05, maximumShortagePremiumShare: 0.25,
      },
      infrastructureFactors: new Map([[f.request.transportLinkId, 1]]),
      eligibleDirectedLinkIdsAtPhase1: new Set<TransportLinkId>([f.request.transportLinkId]),
      aggregateBudgets: {
        exportableByOriginGood: new Map([
          [phase7RegionGoodKey(origin.regionId, GOOD), 2],
        ]),
        importDemandByDestinationGood: new Map([
          [phase7RegionGoodKey(destination.regionId, GOOD), 2],
        ]),
        buyerCashByDestinationCurrency: new Map([
          [phase7RegionCashKey(destination.regionId, destination.settlementCurrencyId), 50],
        ]),
        fxOutputByPairCurrency: new Map([
          [phase7FxOutputKey(f.request.fxPairId, origin.settlementCurrencyId), 30],
        ]),
      },
      actorBudgets: {
        sellerExportableByEndpoint: new Map([
          [phase7SellerEndpointKey(sellerIntent), 2],
        ]),
        buyerCashByActorCurrency: new Map([
          [phase7BuyerActorCashKey(f.buyer, destination.settlementCurrencyId), 100],
        ]),
      },
      actorsByTradePlanId: new Map([[planId, {
        sellers: [{ intent: sellerIntent, residualQuantity: 5 }],
        buyers: [{ intent: buyerIntent, residualQuantity: 5, remainingBuyerSpend: 50 }],
      }]]),
      fxPairIdByTradePlanId: new Map([[planId, f.request.fxPairId]]),
    },
    termsByTradePlanId: new Map([[planId, {
      sourceSellerNetUnitPrice: 3, transportFeePerUnitDest: 0.5,
      tariffPerUnitDest: 0.25, consumptionTaxPerUnitDest: 0.25,
    }]]),
    fxReservationByLotOrdinal: new Map([[0, f.request.reservation]]),
    effectiveJurisdictionByRegion: f.request.effectiveJurisdictionByRegion,
    remainingCargoWeightByLink: f.request.remainingCargoWeightByLink,
    priorTransactions: [],
    phase8MainIntents: [sellerIntent, buyerIntent],
  };
  return { ...f, input, sellerIntent, buyerIntent, gross };
}

describe("M5 / #673 prepared FX lots -> atomic FX dispatch -> actual Phase-8 residuals", () => {
  it("commits one owner-authenticated FX invoice, explicit charges and real residuals", () => {
    const f = preparedFxFixture();
    const first = executePreparedCrossCurrencyTradePlan(f.world, f.input);
    const replay = executePreparedCrossCurrencyTradePlan(f.world, f.input);
    expect(first.committedLots).toHaveLength(1);
    expect(first.unfilledLotOrdinals).toEqual([]);
    expect(first.committedLots[0]!.dispatchedQuantity).toBe(2);
    expect(first.transactions.filter(tx => tx.type === "FX_INPUT")).toHaveLength(1);
    expect(first.transactions.filter(tx => tx.type === "FX_OUTPUT")).toHaveLength(1);
    expect(first.transactions.filter(tx => tx.type === "SHIPMENT_DISPATCH")).toHaveLength(1);
    expect(first.world.shipments?.size).toBe(1);
    expect(first.world.shipments).toEqual(replay.world.shipments);
    expect(first.transactions).toEqual(replay.transactions);
    expect(first.phase8MainIntents).toEqual(replay.phase8MainIntents);
    expect(first.phase8MainIntents.find(i => i.id === f.sellerIntent.id)?.desiredQuantity)
      .toBe(3);
    expect(first.phase8MainIntents.find(i => i.id === f.buyerIntent.id)?.desiredQuantity)
      .toBe(3);
    expect(first.phase8MainIntents.find(i => i.id === f.buyerIntent.id)?.maxSpend)
      .toBeCloseTo(50 - first.committedLots[0]!.buyerTotalDebitDest, 9);
    expect(stock(first.world, f.request)).toBe(8);
    expect(stock(f.world, f.request)).toBe(10);
    expect(f.world.shipments?.size).toBe(0);
    expect(f.input.priorTransactions).toEqual([]);
    expect(f.input.remainingCargoWeightByLink.get(f.request.transportLinkId)).toBe(50);
  });

  it("rejects substituted seller identity and absent FX promise without a partial commit", () => {
    const f = preparedFxFixture();
    const forged: MarketIntent = { ...f.sellerIntent, actor: f.receiver };
    expect(() => executePreparedCrossCurrencyTradePlan(f.world, {
      ...f.input, phase8MainIntents: [forged, f.buyerIntent],
    })).toThrow(/stale Phase-8 MAIN intent actor/);
    expect(() => executePreparedCrossCurrencyTradePlan(f.world, {
      ...f.input, fxReservationByLotOrdinal: new Map(),
    })).toThrow(/lot-specific FX reservation/);
    expect(f.world.shipments?.size).toBe(0);
    expect(stock(f.world, f.request)).toBe(10);
  });

  it("does not consume MAIN intents when the reserved FX output is unavailable", () => {
    const f = preparedFxFixture();
    const exhausted = {
      ...f.request.reservation,
      quote: {
        ...f.request.reservation.quote,
        feasibleOutputAmount: 0, requiredInputForFeasibleOutput: 0,
      },
    };
    const result = executePreparedCrossCurrencyTradePlan(f.world, {
      ...f.input, fxReservationByLotOrdinal: new Map([[0, exhausted]]),
    });
    expect(result.committedLots).toEqual([]);
    expect(result.unfilledLotOrdinals).toEqual([0]);
    expect(result.transactions).toEqual([]);
    expect(result.world).toBe(f.world);
    expect(result.phase8MainIntents).toEqual(
      [...f.input.phase8MainIntents].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  });
});

describe("M5 #674 persisted shipment registry before cross-currency FX", () => {
  it("refuses malformed earlier cargo before posting a new FX settlement", () => {
    const f = fixture();
    const prior = settleCrossCurrencyTradeDispatch(f.world, f.request)!;
    const priorId = "sh:7:prior:fx" as ShipmentId;
    const previous = {
      ...prior.shipment, id: priorId, fxSettlementId: "fxs:7:prior:fx",
    };
    const wrongKey: WorldState = {
      ...f.world,
      shipments: new Map([["sh:7:wrong:key" as ShipmentId, previous]]),
    };
    const wrongBucket: WorldState = {
      ...f.world,
      shipments: new Map([[priorId, {
        ...previous, destinationInventoryBucket: "INPUT" as const,
      }]]),
    };
    for (const [world, diagnostic] of [
      [wrongKey, /Shipment registry key differs/],
      [wrongBucket, /Shipment destination inventory bucket contradicts/],
    ] as const) {
      const before = snapshot(world, f.request);
      expect(() => settleCrossCurrencyTradeDispatch(world, f.request))
        .toThrow(diagnostic);
      expect(snapshot(world, f.request)).toEqual(before);
    }
  });

  it("permits a second paid FX dispatch when prior cargo is valid", () => {
    const f = fixture();
    const first = settleCrossCurrencyTradeDispatch(f.world, f.request)!;
    validateTradeShipmentRegistry(first.world);
    const second: CrossCurrencyDispatchRequest = {
      ...f.request,
      bundleId: createTransactionBundleId("tb:7:cross:second"),
      settlementId: createFxSettlementId("fxs:7:cross:second"),
      shipmentId: "sh:7:cross:second" as ShipmentId,
      plannedQuantity: 1,
      priorTransactions: first.transactions,
      remainingCargoWeightByLink: first.remainingCargoWeightByLink,
      reservation: {
        ...f.request.reservation,
        requestId: "fx:req:dispatch-7-second",
        quote: quoteFx(first.world, f.request.fxPairId,
          f.destinationCurrency, f.sourceCurrency, 3, { maxInputAmount: 60 }),
      },
    };
    const next = settleCrossCurrencyTradeDispatch(first.world, second);
    expect(next).not.toBeNull();
    expect(next!.world.shipments?.size).toBe(2);
    expect(stock(next!.world, second)).toBe(7);
    expect(first.world.shipments?.size).toBe(1);
    expect(f.world.shipments?.size).toBe(0);
  });
});

describe("M5 #673 canonical cargo mass at cross-currency settlement", () => {
  it("rejects forged cargo and invalid/nontradable goods before FX sizing or physical posting", () => {
    const f = fixture();
    const spoofed: CrossCurrencyDispatchRequest = {
      ...f.request, cargoWeightPerUnit: 0.01,
    };
    unchanged(f.world, spoofed, () =>
      settleCrossCurrencyTradeDispatch(f.world, spoofed));

    const original = f.world.definitionRegistry.goods[GOOD]!;
    const withDefinition = (definition: typeof original): WorldState => ({
      ...f.world,
      definitionRegistry: {
        ...f.world.definitionRegistry,
        goods: { ...f.world.definitionRegistry.goods, [GOOD]: definition },
      },
    });
    for (const definition of [
      { ...original, cargoWeightPerUnit: 3 },
      { ...original, cargoWeightPerUnit: Number.POSITIVE_INFINITY },
      { ...original, tradable: false },
    ]) {
      const altered = withDefinition(definition);
      unchanged(altered, f.request, () =>
        settleCrossCurrencyTradeDispatch(altered, f.request));
    }

    const heavy = withDefinition({ ...original, cargoWeightPerUnit: 3 });
    const aligned: CrossCurrencyDispatchRequest = {
      ...f.request, cargoWeightPerUnit: 3,
    };
    const settled = settleCrossCurrencyTradeDispatch(heavy, aligned);
    expect(settled).not.toBeNull();
    expect(settled!.remainingCargoWeightByLink.get(aligned.transportLinkId)).toBe(44);
    expect(stock(settled!.world, aligned)).toBe(8);
    expect(settled!.newTransactions.filter(tx => tx.type === "FX_INPUT")).toHaveLength(1);
  });
});

describe("M5 #673 current-tick journal asset registry integrity (FX)", () => {
  it("refuses orphaned good/currency references before any FX or goods settlement", () => {
    const f = fixture();
    const sale = settleCrossCurrencyTradeDispatch(f.world, f.request)!.newTransactions
      .find((part) => part.type === "TRADE_GOODS_SALE")!;
    const prior = {
      ...sale,
      transactionId: createTransactionId("tx:7:prior:asset"),
      bundleId: createTransactionBundleId("tb:7:prior:asset"),
      fxSettlementId: createFxSettlementId("fxs:7:prior:asset"),
    };
    const valid = { ...f.request, priorTransactions: [prior] };
    const accepted = settleCrossCurrencyTradeDispatch(f.world, valid);
    expect(accepted).not.toBeNull();
    expect(accepted!.transactions[0]).toEqual(prior);

    for (const malformed of [
      { ...prior, goodId: "good:missing-phase7" as GoodId },
      { ...prior, currencyId: "currency:missing-phase7" as NonNullable<typeof prior.currencyId> },
    ]) {
      const rejected = { ...f.request, priorTransactions: [malformed] };
      unchanged(f.world, rejected,
        () => settleCrossCurrencyTradeDispatch(f.world, rejected));
      expect(() => settleCrossCurrencyTradeDispatch(f.world, rejected))
        .toThrow(/committed journal references unknown good or currency/);
    }
  });
});

describe("M5 #673 current-tick journal actor and region provenance (FX)", () => {
  it("preserves registered endpoints and refuses orphaned references before FX or goods posting", () => {
    const f = fixture();
    const sale = settleCrossCurrencyTradeDispatch(f.world, f.request)!.newTransactions
      .find((part) => part.type === "TRADE_GOODS_SALE")!;
    const prior = {
      ...sale,
      transactionId: createTransactionId("tx:7:prior:endpoint"),
      bundleId: createTransactionBundleId("tb:7:prior:endpoint"),
      fxSettlementId: createFxSettlementId("fxs:7:prior:endpoint"),
    };
    const valid = { ...f.request, priorTransactions: [prior] };
    const accepted = settleCrossCurrencyTradeDispatch(f.world, valid);
    expect(accepted).not.toBeNull();
    expect(accepted!.transactions[0]).toEqual(prior);

    const missingActor = (type: string, key: string) =>
      ({ type, [key]: "missing:phase7" }) as unknown as ActorRef;
    for (const malformed of [
      { ...prior, source: missingActor("COHORT", "cohortId") },
      { ...prior, destination: missingActor("CLAN", "clanId") },
      { ...prior, source: missingActor("STATE", "stateId") },
      { ...prior, destination: missingActor("PRODUCTION_UNIT", "productionUnitId") },
      { ...prior, source: missingActor("MONETARY_AUTHORITY", "authorityId") },
      { ...prior, source: null as unknown as ActorRef },
      { ...prior, destination: { type: "UNKNOWN" } as unknown as ActorRef },
      { ...prior, sourceRegionId: "region:missing-phase7" as RegionId },
      { ...prior, destinationRegionId: "region:missing-phase7" as RegionId },
    ]) {
      const rejected = { ...f.request, priorTransactions: [malformed] };
      unchanged(f.world, rejected,
        () => settleCrossCurrencyTradeDispatch(f.world, rejected));
      expect(() => settleCrossCurrencyTradeDispatch(f.world, rejected))
        .toThrow(/committed journal references unknown actor or region/);
    }
  });
});
