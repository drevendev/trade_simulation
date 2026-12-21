/**
 * M5 / #673 — fail-atomic execution of prepared cross-currency Phase-7 lots.
 *
 * Only REAL shipment, payment and FX journal receipts reduce Phase-8 intents.
 * Caller owns the frozen Phase-1 price/fee policy and one tick-local FX
 * reservation per concrete actor lot. This adapter never invents policy,
 * reconstructs reservations or changes the existing same-currency path.
 *
 * The FX-only public entry point still rejects mixed batches. The opt-in
 * mixed entry point shares one ordered LIVE-state execution and Phase-8 commit.
 */
import type { CurrencyId, RegionId, ShipmentId, StateId, TransportLinkId } from "../domain/id";
import { actorRefKey, type ActorRef } from "../domain/genesisLedger";
import type { FxLedgerAccountRef, FxLedgerLeg } from "./fxSettlement";
import { EXACT_ZERO, exactAdd, exactCompare, exactFromNumber, type ExactStockAmount } from "../domain/exactStockAmount";
import type { MarketIntent, MarketIntentId } from "./marketIntent";
import {
  capPhase7IntentDispatchQuantity, exactCommittedBuyerDebit,
  projectPhase8CommittedTradeResiduals,
  type CommittedPhase7ShipmentLot,
} from "./phase7CommittedIntentResiduals";
import { settleCrossCurrencyTradeDispatch } from "./phase7CrossCurrencyDispatch";
import { settleSameCurrencyTradeDispatch } from "./phase7SameCurrencyDispatch";
import type { Phase7SameCurrencyPriceTerms } from "./phase7PreparedSameCurrencyExecution";
import type { TradeShipmentState } from "./tradeShipmentState";
import { applyRoutineDispatchLoss } from "./routineDispatchLoss";
import { cargoCapacityUse } from "./transportCapacity";
import type { FxReservation } from "./fxQuoteReservation";
import { quoteFxForPool } from "./fxQuoteReservation";
import { resolveCanonicalFxPool } from "./fxWorldPoolAuthority";
import {
  preparePhase7TradePlan,
  type Phase7PreparedTradePlan,
  type Phase7PreparedTradePlanInput,
} from "./phase7TradePlan";
import {
  createFxSettlementId, createTransactionBundleId, createTransactionId,
  type EconomicTransaction, type TransactionBundleId,
} from "./tickOrchestrator";
import type { WorldState } from "./worldState";

export interface Phase7FxPriceTerms {
  readonly sourceSellerNetUnitPrice: number;
  readonly transportFeePerUnitDest: number;
  readonly tariffPerUnitDest: number;
  readonly consumptionTaxPerUnitDest: number;
}

/** Optional lot-specific frozen evidence; not an extra balance or tax owner. */
export interface Phase7QuotedLotTerms<T> {
  readonly terms: T;
  readonly buyerDebitDest: number;
}

export interface Phase7PreparedFxExecutionInput {
  readonly tick: number;
  readonly planInput: Phase7PreparedTradePlanInput;
  readonly termsByTradePlanId: ReadonlyMap<string, Phase7FxPriceTerms>;
  /** If supplied, covers ALL matched FX ordinals, overriding route-wide terms. */
  readonly quotedFxTermsByLotOrdinal?: ReadonlyMap<number, Phase7QuotedLotTerms<Phase7FxPriceTerms>>;
  /** Index into prepared.actorMatches.lots, not into caller insertion order. */
  readonly fxReservationByLotOrdinal: ReadonlyMap<number, FxReservation>;
  readonly effectiveJurisdictionByRegion: ReadonlyMap<RegionId, StateId | null>;
  readonly remainingCargoWeightByLink: ReadonlyMap<TransportLinkId, number>;
  readonly priorTransactions: readonly EconomicTransaction[];
  readonly phase8MainIntents: readonly MarketIntent[];
}

/** Same ranked plan, shared live wallets/cargo/FX, and one all-or-nothing return. */
export interface Phase7PreparedMixedExecutionInput extends Phase7PreparedFxExecutionInput {
  /** Quotes for domestic matched lots only. FX quotes retain their own map. */
  readonly sameCurrencyTermsByTradePlanId: ReadonlyMap<string, Phase7SameCurrencyPriceTerms>;
  /** If supplied, covers ALL matched domestic ordinals. */
  readonly quotedSameCurrencyTermsByLotOrdinal?: ReadonlyMap<number, Phase7QuotedLotTerms<Phase7SameCurrencyPriceTerms>>;
}

export interface Phase7PreparedFxExecutionResult {
  readonly world: WorldState;
  readonly prepared: Phase7PreparedTradePlan;
  readonly transactions: readonly EconomicTransaction[];
  readonly remainingCargoWeightByLink: ReadonlyMap<TransportLinkId, number>;
  readonly committedLots: readonly CommittedPhase7ShipmentLot[];
  /** FX scarcity may leave a prepared lot completely unfillable. */
  readonly unfilledLotOrdinals: readonly number[];
  readonly phase8MainIntents: readonly MarketIntent[];
}

function refuse(reason: string): never {
  throw new Error("Phase-7 prepared FX execution: " + reason);
}
interface ExpectedPayment {
  readonly type: string;
  readonly id: string;
  readonly amount: number;
  readonly currencyId: CurrencyId;
  readonly source?: ActorRef;
  readonly destination?: ActorRef | undefined;
  readonly sourceRegionId?: RegionId;
  readonly destinationRegionId?: RegionId;
  readonly fxSettlementId?: EconomicTransaction["fxSettlementId"];
  readonly fxReservationRequestId?: string;
  readonly fromAccount?: FxLedgerAccountRef;
  readonly toAccount?: FxLedgerAccountRef;
  readonly goodId?: EconomicTransaction["goodId"];
  readonly quantity?: number;
  readonly unitPrice?: number;
  readonly originatingTransactionId?: string;
  readonly buyerDebit: boolean;
}

function sameActor(actual: ActorRef | undefined, expected: ActorRef | undefined): boolean {
  return actual === undefined || expected === undefined
    ? actual === expected : actorRefKey(actual) === actorRefKey(expected);
}

function sameAccount(
  actual: FxLedgerAccountRef | undefined, expected: FxLedgerAccountRef | undefined,
): boolean {
  if (actual === undefined || expected === undefined) return actual === expected;
  if (actual.type === "ACTOR" && expected.type === "ACTOR") {
    return sameActor(actual.actor, expected.actor);
  }
  return actual.type === "FX_POOL" && expected.type === "FX_POOL" &&
    actual.owningAuthorityId === expected.owningAuthorityId && actual.pairId === expected.pairId;
}

/** Authenticate journal identity and individual amounts before granting MAIN debit authority.
 * The FX sale annotation and output are evidence, not additional buyer debits.
 */
function authenticateDispatchPayments(
  prior: readonly EconomicTransaction[],
  settled: { readonly transactions: readonly EconomicTransaction[];
    readonly newTransactions: readonly EconomicTransaction[] },
  tick: number, bundleId: EconomicTransaction["bundleId"],
  expected: readonly ExpectedPayment[], error: string,
): number[] {
  const rows = settled.newTransactions;
  if (settled.transactions.length !== prior.length + rows.length ||
      prior.some((row, i) => settled.transactions[i] !== row) ||
      rows.some((row, i) => settled.transactions[prior.length + i] !== row)) {
    refuse(error + ": committed journal is not the exact prior prefix plus new dispatch rows");
  }
  const paymentTypes = ["TRADE_GOODS_SALE", "FX_INPUT", "FX_OUTPUT",
    "TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX"];
  const payments = rows.filter(row => paymentTypes.includes(row.type));
  const ids = new Set(prior.map(row => row.transactionId));
  if (rows.some(row => {
    if (ids.has(row.transactionId)) return true;
    ids.add(row.transactionId);
    return row.bundleId !== bundleId || row.tick !== tick || row.phase !== 7 ||
      (!paymentTypes.includes(row.type) &&
        (row.type !== "SHIPMENT_DISPATCH" && row.type !== "GOODS_TRANSPORT_LOSS" ||
          row.moneyAmount !== undefined || row.currencyId !== undefined ||
          row.grossMoneyAmount !== undefined || row.assessedTaxAmount !== undefined ||
          row.taxAmount !== undefined));
  }) || payments.length !== expected.length || expected.some(part => {
    const matches = payments.filter(row => row.type === part.type);
    const row = matches[0];
    if (matches.length !== 1 || !row) return true;
    const fx: Partial<FxLedgerLeg> = row as Partial<FxLedgerLeg>;
    return row.transactionId !== part.id || row.currencyId !== part.currencyId ||
      row.moneyAmount !== part.amount || row.amount !== part.amount ||
      !Number.isFinite(part.amount) || part.amount < 0 ||
      !sameActor(row.source, part.source) || !sameActor(row.destination, part.destination) ||
      row.sourceRegionId !== part.sourceRegionId ||
      row.destinationRegionId !== part.destinationRegionId ||
      row.fxSettlementId !== part.fxSettlementId ||
      fx.fxReservationRequestId !== part.fxReservationRequestId ||
      !sameAccount(fx.fromAccount, part.fromAccount) ||
      !sameAccount(fx.toAccount, part.toAccount) ||
      row.goodId !== part.goodId || row.quantity !== part.quantity ||
      row.unitPrice !== part.unitPrice ||
      row.originatingTransactionId !== part.originatingTransactionId ||
      row.grossMoneyAmount !== undefined || row.assessedTaxAmount !== undefined ||
      row.taxAmount !== undefined;
  })) {
    refuse(error + ": committed named payment does not match frozen dispatch leg");
  }
  // Keep the actual journal order; optional zero charges are not rows.
  return payments.filter(row => expected.some(part =>
    part.type === row.type && part.buyerDebit)).map(row => row.moneyAmount!);
}

/** Authenticate the physical half independently of the returned monetary receipt. */
function authenticateDispatchPhysical(
  world: WorldState, gross: TradeShipmentState,
  bundleId: TransactionBundleId, weightPerUnit: number,
  capacity: ReadonlyMap<TransportLinkId, number>,
  settled: { readonly world: WorldState;
    readonly newTransactions: readonly EconomicTransaction[];
    readonly remainingCargoWeightByLink: ReadonlyMap<TransportLinkId, number>;
    readonly shipment?: TradeShipmentState },
): void {
  const link = world.transportLinks.get(gross.transportLinkId);
  if (!link || link.travelTicks === undefined) refuse("physical receipt lacks frozen travel time");
  const expected = applyRoutineDispatchLoss(world,
    { ...gross, travelTicksAtDispatch: link.travelTicks }, bundleId);
  const target = expected.survivingShipment;
  const fields = ["id", "goodId", "quantity", "originRegionId", "destinationRegionId",
    "transportLinkId", "departureTick", "arrivalTick", "travelTicksAtDispatch",
    "status", "invoiceCurrencyId", "buyerPaymentCurrencyId", "sellerNetUnitPrice",
    "buyerGoodsPaymentAmount", "transportFeeAmount", "tariffAmount",
    "consumptionTaxAmount", "fxSettlementId", "destinationInventoryBucket"] as const;
  const matchesShipment = (actual: TradeShipmentState | undefined): boolean =>
    !!actual && fields.every(field => actual[field] === target[field]) &&
    sameActor(actual.seller, target.seller) && sameActor(actual.buyer, target.buyer) &&
    sameActor(actual.beneficialOwner, target.beneficialOwner) &&
    Array.isArray(actual.routeLinkIds) && actual.routeLinkIds.length === target.routeLinkIds.length &&
    target.routeLinkIds.every((id, i) => actual.routeLinkIds[i] === id);
  if (!matchesShipment(settled.world.shipments?.get(gross.id)) ||
      (gross.fxSettlementId !== undefined && !matchesShipment(settled.shipment))) {
    refuse("committed physical shipment does not match frozen dispatch");
  }
  const available = capacity.get(gross.transportLinkId);
  const returned = settled.remainingCargoWeightByLink;
  if (available === undefined || !(returned instanceof Map) || returned.size !== capacity.size ||
      returned.get(gross.transportLinkId) !== available - cargoCapacityUse(gross.quantity, weightPerUnit) ||
      [...capacity].some(([id, value]) => id !== gross.transportLinkId &&
        (!returned.has(id) || !Object.is(returned.get(id), value)))) {
    refuse("committed cargo capacity does not match frozen dispatch");
  }
  const matchesRow = (row: EconomicTransaction, wanted: EconomicTransaction): boolean => {
    const fx = row as Partial<FxLedgerLeg>;
    return row.type === wanted.type && row.transactionId === wanted.transactionId &&
      row.bundleId === wanted.bundleId && row.tick === wanted.tick && row.phase === wanted.phase &&
      row.goodId === wanted.goodId && row.quantity === wanted.quantity && row.amount === wanted.amount &&
      row.reason === wanted.reason && row.sourceRegionId === wanted.sourceRegionId &&
      row.destinationRegionId === wanted.destinationRegionId &&
      sameActor(row.source, wanted.source) && sameActor(row.destination, wanted.destination) &&
      row.currencyId === undefined && row.moneyAmount === undefined &&
      row.grossMoneyAmount === undefined && row.assessedTaxAmount === undefined &&
      row.taxAmount === undefined && row.unitPrice === undefined &&
      row.fxSettlementId === undefined && row.originatingTransactionId === undefined &&
      fx.fxReservationRequestId === undefined && fx.fromAccount === undefined && fx.toAccount === undefined;
  };
  const dispatches = settled.newTransactions.filter(row => row.type === "SHIPMENT_DISPATCH");
  const losses = settled.newTransactions.filter(row => row.type === "GOODS_TRANSPORT_LOSS");
  const wantedDispatch: EconomicTransaction = {
    type: "SHIPMENT_DISPATCH", transactionId: createTransactionId(`tx:${bundleId}:dispatch`),
    bundleId, tick: gross.departureTick, phase: 7, goodId: gross.goodId,
    quantity: target.quantity, amount: target.quantity, source: gross.seller,
    destination: gross.buyer, sourceRegionId: gross.originRegionId,
    destinationRegionId: gross.destinationRegionId, reason: "PHASE7_TRANSFER_TO_IN_TRANSIT_STOCK",
  };
  if (dispatches.length !== 1 || !matchesRow(dispatches[0]!, wantedDispatch) ||
      losses.length !== (expected.destruction ? 1 : 0) ||
      (expected.destruction && !matchesRow(losses[0]!, expected.destruction))) {
    refuse("committed physical journal does not match frozen dispatch");
  }
}

function nonnegative(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) refuse(label + " must be finite and nonnegative");
}
function nearly(a: number, b: number, epsilon: number): boolean {
  return Number.isFinite(a) && Number.isFinite(b) &&
    Math.abs(a - b) <= epsilon;
}

/**
 * Every staged result is immutable and unpublished until ALL selected lots
 * and the authenticated Phase-8 projection succeed. A null FX dispatch means
 * no trade for that one lot, not speculative consumption of its reservation.
 */
export function executePreparedCrossCurrencyTradePlan(
  openingWorld: WorldState,
  input: Phase7PreparedFxExecutionInput,
): Phase7PreparedFxExecutionResult {
  return executePreparedCurrencyTradePlan(openingWorld, input, false);
}

/**
 * Opt-in mixed Phase-7 coordinator. All domestic and FX lots use the SAME
 * ranked actor matches and live economic state; a late failure returns no
 * staged world, cargo, journals or speculative Phase-8 residuals.
 */
export function executePreparedMixedCurrencyTradePlan(
  openingWorld: WorldState,
  input: Phase7PreparedMixedExecutionInput,
): Phase7PreparedFxExecutionResult {
  return executePreparedCurrencyTradePlan(openingWorld, input, true);
}

function executePreparedCurrencyTradePlan(
  openingWorld: WorldState,
  input: Phase7PreparedFxExecutionInput | Phase7PreparedMixedExecutionInput,
  allowDomestic: boolean,
): Phase7PreparedFxExecutionResult {
  if (!Number.isSafeInteger(input.tick) || input.tick < 0) refuse("invalid tick");
  const domesticTermsByTradePlanId = allowDomestic
    ? (input as Phase7PreparedMixedExecutionInput).sameCurrencyTermsByTradePlanId
    : undefined;
  if (allowDomestic && !(domesticTermsByTradePlanId instanceof Map)) {
    refuse("mixed plan requires explicit same-currency frozen quotes");
  }
  const quotedFxLots = input.quotedFxTermsByLotOrdinal;
  const quotedDomesticLots = allowDomestic
    ? (input as Phase7PreparedMixedExecutionInput).quotedSameCurrencyTermsByLotOrdinal
    : undefined;
  if ((quotedFxLots !== undefined && !(quotedFxLots instanceof Map)) ||
      (quotedDomesticLots !== undefined && !(quotedDomesticLots instanceof Map))) {
    refuse("lot-specific quotes must be keyed by matched ordinal");
  }
  if (!Array.isArray(input.priorTransactions) ||
      !(input.termsByTradePlanId instanceof Map) ||
      !(input.fxReservationByLotOrdinal instanceof Map) ||
      !(input.effectiveJurisdictionByRegion instanceof Map) ||
      !(input.remainingCargoWeightByLink instanceof Map)) {
    refuse("missing frozen quote, FX reservations, jurisdiction, capacity or journal");
  }
  const prepared = preparePhase7TradePlan(
    openingWorld, openingWorld.simulationConfig, input.planInput,
  );
  const candidates = new Map(prepared.rankedCandidates.map(c => [c.tradePlanId, c]));
  const quotes = new Map(input.planInput.opportunities.map(q => [q.planId, q]));
  const reservations = new Map(prepared.aggregate.reservations.map(r => [r.tradePlanId, r]));
  const quantityEpsilon = openingWorld.simulationConfig.numeric.quantityEpsilon;
  const moneyEpsilon = openingWorld.simulationConfig.numeric.moneyEpsilon;
  if (quantityEpsilon === undefined || moneyEpsilon === undefined ||
      !Number.isFinite(quantityEpsilon) || quantityEpsilon < 0 ||
      !Number.isFinite(moneyEpsilon) || moneyEpsilon < 0) {
    refuse("unresolved canonical numeric tolerances");
  }
  // Never execute a subset of an accepted mixed batch as though the rest did
  // not exist. This API is an FX-only incremental implementation boundary.
  for (const reservation of prepared.aggregate.reservations) {
    if (reservation.allocatedQuantity <= 0) continue;
    const candidate = candidates.get(reservation.tradePlanId);
    if (!candidate || (!allowDomestic &&
        candidate.sourceCurrencyId === candidate.destinationCurrencyId)) {
      refuse("reserved domestic lot requires the mixed-currency coordinator");
    }
  }
  const mains = new Map(input.phase8MainIntents.map(intent => [intent.id, intent]));
  const seenFxRequestIds = new Set<string>();
  const fxLotOrdinals = new Set<number>();
  for (const [ordinal, lot] of prepared.actorMatches.lots.entries()) {
    const seller = mains.get(lot.sellerIntentId);
    const buyer = mains.get(lot.buyerIntentId);
    if (!seller || !buyer ||
        actorRefKey(seller.actor) !== actorRefKey(lot.seller) ||
        actorRefKey(buyer.actor) !== actorRefKey(lot.buyer) ||
        (seller.inventoryBucket ?? "GENERAL") !== lot.sellerInventoryBucket ||
        (buyer.inventoryBucket ?? "GENERAL") !== lot.buyerInventoryBucket) {
      refuse("stale Phase-8 MAIN intent actor/owner or inventory bucket");
    }
    const candidate = candidates.get(lot.tradePlanId);
    if (!candidate) refuse("matched lot lacks a ranked candidate");
    if (candidate.sourceCurrencyId !== candidate.destinationCurrencyId) {
      fxLotOrdinals.add(ordinal);
      const reservation = input.fxReservationByLotOrdinal.get(ordinal);
      if (!reservation || seenFxRequestIds.has(reservation.requestId)) {
        refuse("missing or duplicated lot-specific FX reservation");
      }
      seenFxRequestIds.add(reservation.requestId);
    }
  }
  if ([...input.fxReservationByLotOrdinal.keys()].some(ordinal =>
    !Number.isSafeInteger(ordinal) || ordinal < 0 ||
    !fxLotOrdinals.has(ordinal))) {
    refuse("orphan or domestic-bound FX lot reservation");
  }
  const lotCount = prepared.actorMatches.lots.length;
  if (quotedFxLots && (quotedFxLots.size !== fxLotOrdinals.size ||
      [...quotedFxLots.keys()].some(ordinal => !fxLotOrdinals.has(ordinal)))) {
    refuse("lot-specific FX quotes must cover every FX match, with no orphans");
  }
  if (quotedDomesticLots && (quotedDomesticLots.size !== lotCount - fxLotOrdinals.size ||
      [...quotedDomesticLots.keys()].some(ordinal =>
        !Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= lotCount ||
        fxLotOrdinals.has(ordinal)))) {
    refuse("lot-specific domestic quotes must cover every domestic match, with no orphans");
  }
  for (const quoted of [...(quotedFxLots?.values() ?? []),
    ...(quotedDomesticLots?.values() ?? [])]) {
    if (!quoted || !Number.isFinite(quoted.buyerDebitDest) || quoted.buyerDebitDest <= 0) {
      refuse("lot-specific quoted buyer debit must be positive and finite");
    }
  }
  if (quotedFxLots || quotedDomesticLots) {
    // Per-lot policy variation does not grant more cash than the accepted
    // original aggregate route reservation. Fail before ANY physical dispatch.
    const actualGrossByPlan = new Map<string, number>();
    // The matcher separately authorizes each BUY intent's post-Phase-4
    // remaining spend. Repricing two lots may preserve the route total while
    // shifting an illegal debit to one intent. Also accumulate across lots
    // and plans sharing the SAME BUY intent before any physical dispatch.
    const actualGrossByBuyerIntent = new Map<string, number>();
    for (const [ordinal, lot] of prepared.actorMatches.lots.entries()) {
      const isFx = fxLotOrdinals.has(ordinal);
      const lotQuote = isFx ? quotedFxLots?.get(ordinal) :
        quotedDomesticLots?.get(ordinal);
      const opportunity = quotes.get(lot.tradePlanId);
      if (!opportunity) refuse("lot-specific quote lacks prepared opportunity");
      const gross = lotQuote?.buyerDebitDest ??
        lot.quantity * opportunity.landedGrossUnitCostDest;
      const previous = actualGrossByPlan.get(lot.tradePlanId) ?? 0;
      const total = previous + gross;
      if (!Number.isFinite(total) || (gross > 0 && total === previous)) {
        refuse("lot-specific aggregate buyer debit loses money precision");
      }
      actualGrossByPlan.set(lot.tradePlanId, total);
      const authorizedBuyer = input.planInput.actorsByTradePlanId
        .get(lot.tradePlanId)?.buyers.find(entry =>
          entry.intent.id === lot.buyerIntentId);
      const remainingSpend = authorizedBuyer?.remainingBuyerSpend;
      if (remainingSpend === undefined || !Number.isFinite(remainingSpend) ||
          remainingSpend < 0) {
        refuse("lot-specific BUY intent lacks verified remaining spend");
      }
      const previousBuyer = actualGrossByBuyerIntent.get(lot.buyerIntentId) ?? 0;
      const buyerTotal = previousBuyer + gross;
      if (!Number.isFinite(buyerTotal) ||
          (gross > 0 && buyerTotal === previousBuyer) ||
          Math.abs((buyerTotal - previousBuyer) - gross) > moneyEpsilon) {
        refuse("lot-specific cumulative BUY intent debit loses money precision");
      }
      if (buyerTotal > remainingSpend &&
          !nearly(buyerTotal, remainingSpend, moneyEpsilon)) {
        refuse("lot-specific buyer debit exceeds matched BUY intent remaining spend");
      }
      actualGrossByBuyerIntent.set(lot.buyerIntentId, buyerTotal);
    }
    for (const reservation of prepared.aggregate.reservations) {
      const total = actualGrossByPlan.get(reservation.tradePlanId) ?? 0;
      if (!nearly(total, reservation.buyerCashReservedDest, moneyEpsilon)) {
        refuse("lot-specific buyer debits disagree with accepted aggregate reservation");
      }
    }
  }

  let world = openingWorld;
  let transactions: readonly EconomicTransaction[] = input.priorTransactions;
  let capacity: ReadonlyMap<TransportLinkId, number> = input.remainingCargoWeightByLink;
  const committed: CommittedPhase7ShipmentLot[] = [];
  const committedQuantity = new Map<MarketIntentId, ExactStockAmount>();
  const committedSpend = new Map<MarketIntentId, ExactStockAmount>();
  const recordCommitted = (receipt: CommittedPhase7ShipmentLot, tradePlanId: string): void => {
    const exactDebit = exactCommittedBuyerDebit(receipt, moneyEpsilon);
    const total = exactAdd(committedSpend.get(receipt.buyerIntentId) ?? EXACT_ZERO, exactDebit);
    const authorized = input.planInput.actorsByTradePlanId.get(tradePlanId)?.buyers
      .find(entry => entry.intent.id === receipt.buyerIntentId)?.remainingBuyerSpend;
    if (authorized === undefined || !Number.isFinite(authorized) || authorized < 0 ||
        exactCompare(total, exactFromNumber(authorized)) > 0) {
      refuse("buyer destination-currency spend exceeds exact matched BUY intent budget");
    }
    committedSpend.set(receipt.buyerIntentId, total);
    committed.push(receipt);
    const quantity = exactFromNumber(receipt.dispatchedQuantity);
    for (const id of [receipt.sellerIntentId, receipt.buyerIntentId]) {
      committedQuantity.set(id, exactAdd(committedQuantity.get(id) ?? EXACT_ZERO, quantity));
    }
  };
  const unfilled: number[] = [];

  for (const [ordinal, lot] of prepared.actorMatches.lots.entries()) {
    const candidate = candidates.get(lot.tradePlanId);
    const opportunity = quotes.get(lot.tradePlanId);
    const planReservation = reservations.get(lot.tradePlanId);
    if (!candidate || !opportunity || !planReservation) {
      refuse("matched lot lacks an authorized candidate or opportunity");
    }

    if (candidate.sourceCurrencyId === candidate.destinationCurrencyId) {
      if (!allowDomestic) refuse("domestic lot requires mixed coordinator");
      const lotQuote = quotedDomesticLots?.get(ordinal);
      const quote = lotQuote?.terms ?? domesticTermsByTradePlanId!.get(lot.tradePlanId);
      if (!quote) refuse("matched domestic lot lacks frozen price terms");
      for (const [name, value] of Object.entries(quote)) {
        if (typeof value !== "number") refuse(name + " must be numeric");
        nonnegative(value, name);
      }
      if (quote.sellerNetUnitPrice !== candidate.sourceSellerNetUnitPrice) {
        refuse("domestic seller invoice differs from ranked candidate");
      }
      const unitGross = quote.sellerNetUnitPrice +
        quote.transportFeePerUnitDest + quote.tariffPerUnitDest +
        quote.consumptionTaxPerUnitDest;
      const expectedGross = lotQuote?.buyerDebitDest ??
        lot.quantity * opportunity.landedGrossUnitCostDest;
      const expectedUnitGross = expectedGross / lot.quantity;
      const unitTolerance = Math.min(moneyEpsilon,
        Number.EPSILON * Math.max(1, unitGross, expectedUnitGross));
      if (!Number.isFinite(unitGross) || unitGross <= 0 ||
          !nearly(unitGross, expectedUnitGross, unitTolerance)) {
        refuse("domestic charges disagree with planner's gross quote");
      }
      const link = world.transportLinks.get(candidate.linkId);
      if (!link || link.travelTicks === undefined) {
        refuse("domestic trade lacks travel-time evidence");
      }
      const invoice = lot.quantity * quote.sellerNetUnitPrice;
      const fee = lot.quantity * quote.transportFeePerUnitDest;
      const tariff = lot.quantity * quote.tariffPerUnitDest;
      const tax = lot.quantity * quote.consumptionTaxPerUnitDest;
      const gross = invoice + fee + tariff + tax;
      const plannedGross = expectedGross;
      if (![invoice, fee, tariff, tax, gross, plannedGross].every(Number.isFinite) ||
          gross <= 0 || !nearly(gross, plannedGross, moneyEpsilon)) {
        refuse("domestic buyer debit loses numeric precision");
      }
      const shipmentId = `sh:m5:${input.tick}:${candidate.tradePlanId}:${ordinal}` as ShipmentId;
      const bundleId = createTransactionBundleId(
        `tb:m5:${input.tick}:${candidate.tradePlanId}:${ordinal}`,
      );
      const shipment: TradeShipmentState = {
        id: shipmentId,
        originRegionId: candidate.originRegionId,
        destinationRegionId: candidate.destinationRegionId,
        transportLinkId: candidate.linkId,
        routeLinkIds: [candidate.linkId],
        goodId: candidate.goodId,
        quantity: lot.quantity,
        seller: lot.seller,
        buyer: lot.buyer,
        beneficialOwner: lot.buyer,
        destinationInventoryBucket: lot.buyerInventoryBucket,
        departureTick: input.tick,
        arrivalTick: input.tick + link.travelTicks,
        status: "IN_TRANSIT",
        invoiceCurrencyId: candidate.sourceCurrencyId,
        buyerPaymentCurrencyId: candidate.destinationCurrencyId,
        sellerNetUnitPrice: quote.sellerNetUnitPrice,
        buyerGoodsPaymentAmount: invoice,
        transportFeeAmount: fee,
        tariffAmount: tariff,
        consumptionTaxAmount: tax,
      };
      const settled = settleSameCurrencyTradeDispatch(world, {
        tick: input.tick, bundleId, shipment,
        sellerInventoryBucket: lot.sellerInventoryBucket,
        cargoWeightPerUnit: opportunity.cargoWeightPerUnit,
        phase1EligibleDirectedLinkIds: input.planInput.eligibleDirectedLinkIdsAtPhase1,
        effectiveJurisdictionByRegion: input.effectiveJurisdictionByRegion,
        remainingCargoWeightByLink: capacity,
        priorTransactions: transactions,
      });
      const persisted = settled.world.shipments?.get(shipmentId);
      const sales = settled.newTransactions.filter(tx =>
        tx.bundleId === bundleId && tx.type === "TRADE_GOODS_SALE");
      const dispatches = settled.newTransactions.filter(tx =>
        tx.bundleId === bundleId && tx.type === "SHIPMENT_DISPATCH");
      if (!persisted || sales.length !== 1 || dispatches.length !== 1 ||
          sales[0]!.quantity !== lot.quantity ||
          sales[0]!.goodId !== candidate.goodId ||
          actorRefKey(sales[0]!.source!) !== actorRefKey(lot.buyer) ||
          actorRefKey(sales[0]!.destination!) !== actorRefKey(lot.seller) ||
          dispatches[0]!.quantity !== persisted.quantity ||
          actorRefKey(persisted.seller) !== actorRefKey(lot.seller) ||
          actorRefKey(persisted.buyer) !== actorRefKey(lot.buyer) ||
          actorRefKey(persisted.beneficialOwner) !== actorRefKey(lot.buyer) ||
          persisted.destinationInventoryBucket !== lot.buyerInventoryBucket ||
          actorRefKey(dispatches[0]!.source!) !== actorRefKey(lot.seller) ||
          actorRefKey(dispatches[0]!.destination!) !== actorRefKey(lot.buyer)) {
        refuse("committed domestic shipment, owner or journal does not match prepared lot");
      }
      authenticateDispatchPhysical(world, shipment, bundleId, opportunity.cargoWeightPerUnit, capacity, settled);
      const controller = input.effectiveJurisdictionByRegion.get(candidate.destinationRegionId);
      const treasury = controller == null ? undefined : { type: "STATE" as const, stateId: controller };
      const payment = {
        source: lot.buyer, currencyId: candidate.destinationCurrencyId,
        sourceRegionId: candidate.originRegionId, destinationRegionId: candidate.destinationRegionId,
        buyerDebit: true,
      };
      const expected: ExpectedPayment[] = [
        { ...payment, type: "TRADE_GOODS_SALE", id: `tx:${bundleId}:goods`,
          destination: lot.seller, amount: invoice, goodId: candidate.goodId,
          quantity: lot.quantity, unitPrice: quote.sellerNetUnitPrice },
        { ...payment, type: "TRANSPORT_FEE", id: `tx:${bundleId}:transport`,
          destination: link.feeReceiver ?? undefined, amount: fee },
        { ...payment, type: "IMPORT_TARIFF", id: `tx:${bundleId}:tariff`,
          destination: treasury, amount: tariff },
        { ...payment, type: "CONSUMPTION_TAX", id: `tx:${bundleId}:tax`,
          destination: treasury, amount: tax },
      ];
      const debitAmounts = authenticateDispatchPayments(transactions, settled, input.tick, bundleId,
        expected.filter(part => part.type === "TRADE_GOODS_SALE" || part.amount > 0),
        "actual domestic buyer debit contradicts gross quote");
      const charged = debitAmounts.reduce((sum, amount) => sum + amount, 0);
      if (!nearly(charged, gross, moneyEpsilon)) {
        refuse("actual domestic buyer debit contradicts gross quote");
      }
      recordCommitted({
        shipmentId, sellerIntentId: lot.sellerIntentId,
        buyerIntentId: lot.buyerIntentId,
        originRegionId: candidate.originRegionId,
        destinationRegionId: candidate.destinationRegionId,
        goodId: candidate.goodId, dispatchedQuantity: lot.quantity,
        buyerTotalDebitDest: charged, buyerDebitAmountsDest: debitAmounts,
      }, lot.tradePlanId);
      world = settled.world;
      transactions = settled.transactions;
      capacity = settled.remainingCargoWeightByLink;
      continue;
    }
    const lotQuote = quotedFxLots?.get(ordinal);
    const terms = lotQuote?.terms ?? input.termsByTradePlanId.get(lot.tradePlanId);
    const pair = input.planInput.fxPairIdByTradePlanId?.get(lot.tradePlanId);
    const fxReservation = input.fxReservationByLotOrdinal.get(ordinal);
    if (!terms || !pair || !fxReservation) {
      refuse("matched FX lot lacks a pair, FX promise or frozen quote");
    }
    for (const [name, value] of Object.entries(terms)) {
      if (typeof value !== "number") refuse(name + " must be numeric");
      nonnegative(value, name);
    }
    if (terms.sourceSellerNetUnitPrice <= 0 ||
        terms.sourceSellerNetUnitPrice !== candidate.sourceSellerNetUnitPrice) {
      refuse("seller invoice differs from ranked candidate");
    }
    // Reconcile the frozen gross unit price to the canonical live spot/spread
    // before ANY lot settles. The FX primitive itself rechecks live liquidity.
    const { pool, owningAuthorityId } = resolveCanonicalFxPool(world, pair);
    const unitFxInput = quoteFxForPool(
      pool, candidate.destinationCurrencyId, candidate.sourceCurrencyId,
      terms.sourceSellerNetUnitPrice,
    ).requiredInputAmountAtDesiredOutput;
    const unitGross = unitFxInput + terms.transportFeePerUnitDest +
      terms.tariffPerUnitDest + terms.consumptionTaxPerUnitDest;
    if (!Number.isFinite(unitGross) || unitGross <= 0 ||
        !nearly(unitGross,
          (lotQuote?.buyerDebitDest ?? lot.quantity * opportunity.landedGrossUnitCostDest) /
            lot.quantity, moneyEpsilon)) {
      refuse("actual FX charges disagree with planner's gross quote");
    }
    const shipmentId = `sh:m5fx:${input.tick}:${candidate.tradePlanId}:${ordinal}`;
    const bundleId = createTransactionBundleId(
      `tb:m5fx:${input.tick}:${candidate.tradePlanId}:${ordinal}`,
    );
    const settlementId = createFxSettlementId(
      `fxs:m5fx:${input.tick}:${candidate.tradePlanId}:${ordinal}`,
    );
    // The prepared quantity is a maximum, not authority to exceed an
    // opening intent. Earlier authenticated receipts can leave an exact
    // remainder just below its rounded Number planning residual.
    const cappedSeller = capPhase7IntentDispatchQuantity(
      lot.quantity, mains.get(lot.sellerIntentId)!.desiredQuantity,
      committedQuantity.get(lot.sellerIntentId) ?? EXACT_ZERO, quantityEpsilon,
    );
    const cappedBuyer = capPhase7IntentDispatchQuantity(
      lot.quantity, mains.get(lot.buyerIntentId)!.desiredQuantity,
      committedQuantity.get(lot.buyerIntentId) ?? EXACT_ZERO, quantityEpsilon,
    );
    const dispatchQuantity = Math.min(cappedSeller, cappedBuyer);
    const settled = settleCrossCurrencyTradeDispatch(world, {
      tick: input.tick, bundleId, settlementId,
      shipmentId: shipmentId as import("../domain/id").ShipmentId,
      originRegionId: candidate.originRegionId,
      destinationRegionId: candidate.destinationRegionId,
      transportLinkId: candidate.linkId, goodId: candidate.goodId,
      seller: lot.seller, buyer: lot.buyer,
      sellerInventoryBucket: lot.sellerInventoryBucket,
      destinationInventoryBucket: lot.buyerInventoryBucket,
      plannedQuantity: dispatchQuantity,
      sourceSellerNetUnitPrice: terms.sourceSellerNetUnitPrice,
      cargoWeightPerUnit: opportunity.cargoWeightPerUnit,
      transportFeePerUnitDest: terms.transportFeePerUnitDest,
      tariffPerUnitDest: terms.tariffPerUnitDest,
      consumptionTaxPerUnitDest: terms.consumptionTaxPerUnitDest,
      fxPairId: pair, reservation: fxReservation,
      phase1EligibleDirectedLinkIds: input.planInput.eligibleDirectedLinkIdsAtPhase1,
      effectiveJurisdictionByRegion: input.effectiveJurisdictionByRegion,
      remainingCargoWeightByLink: capacity, priorTransactions: transactions,
    });
    if (settled === null) { unfilled.push(ordinal); continue; }

    const sale = settled.newTransactions.filter(tx => tx.type === "TRADE_GOODS_SALE");
    const inputLeg = settled.newTransactions.filter(tx => tx.type === "FX_INPUT");
    const outputLeg = settled.newTransactions.filter(tx => tx.type === "FX_OUTPUT");
    const dispatch = settled.newTransactions.filter(tx => tx.type === "SHIPMENT_DISPATCH");
    const persisted = settled.world.shipments?.get(settled.shipment.id);
    const realized = settled.sizing.quantity;
    if (sale.length !== 1 || inputLeg.length !== 1 ||
        outputLeg.length !== 1 || dispatch.length !== 1 || !persisted ||
        realized <= 0 || realized > dispatchQuantity ||
        sale[0]!.quantity !== realized ||
        sale[0]!.goodId !== candidate.goodId ||
        actorRefKey(sale[0]!.source!) !== actorRefKey(lot.buyer) ||
        actorRefKey(sale[0]!.destination!) !== actorRefKey(lot.seller) ||
        actorRefKey(inputLeg[0]!.source!) !== actorRefKey(lot.buyer) ||
        actorRefKey(outputLeg[0]!.destination!) !== actorRefKey(lot.seller) ||
        inputLeg[0]!.fxSettlementId !== settlementId ||
        outputLeg[0]!.fxSettlementId !== settlementId ||
        actorRefKey(persisted.seller) !== actorRefKey(lot.seller) ||
        actorRefKey(persisted.buyer) !== actorRefKey(lot.buyer) ||
        actorRefKey(persisted.beneficialOwner) !== actorRefKey(lot.buyer) ||
        persisted.destinationInventoryBucket !== lot.buyerInventoryBucket ||
        dispatch[0]!.quantity !== persisted.quantity ||
        actorRefKey(dispatch[0]!.source!) !== actorRefKey(lot.seller) ||
        actorRefKey(dispatch[0]!.destination!) !== actorRefKey(lot.buyer)) {
      refuse("committed FX shipment, owner or journal does not match prepared lot");
    }
    const link = world.transportLinks.get(candidate.linkId);
    if (!link) refuse("committed FX shipment lacks directed link");
    const controller = input.effectiveJurisdictionByRegion.get(candidate.destinationRegionId);
    const treasury = controller == null ? undefined : { type: "STATE" as const, stateId: controller };
    // A clipped dispatch owes only the actual realized quantity. Rebuild the
    // individual monetary obligations from the live pre-dispatch pool and terms,
    // not from the untrusted returned aggregate or its named rows.
    const invoice = realized * terms.sourceSellerNetUnitPrice;
    const principal = quoteFxForPool(pool, candidate.destinationCurrencyId,
      candidate.sourceCurrencyId, invoice).requiredInputAmountAtDesiredOutput;
    const fee = realized * terms.transportFeePerUnitDest;
    const tariff = realized * terms.tariffPerUnitDest;
    const tax = realized * terms.consumptionTaxPerUnitDest;
    if (link.travelTicks === undefined) refuse("committed FX shipment lacks travel-time evidence");
    const grossShipment: TradeShipmentState = {
      id: shipmentId as ShipmentId, goodId: candidate.goodId, quantity: realized,
      originRegionId: candidate.originRegionId, destinationRegionId: candidate.destinationRegionId,
      seller: lot.seller, buyer: lot.buyer, beneficialOwner: lot.buyer,
      routeLinkIds: [candidate.linkId], transportLinkId: candidate.linkId,
      departureTick: input.tick, arrivalTick: input.tick + link.travelTicks,
      travelTicksAtDispatch: link.travelTicks, status: "IN_TRANSIT",
      invoiceCurrencyId: candidate.sourceCurrencyId, buyerPaymentCurrencyId: candidate.destinationCurrencyId,
      sellerNetUnitPrice: terms.sourceSellerNetUnitPrice, buyerGoodsPaymentAmount: principal,
      transportFeeAmount: fee, tariffAmount: tariff, consumptionTaxAmount: tax,
      fxSettlementId: settlementId, destinationInventoryBucket: lot.buyerInventoryBucket,
    };
    authenticateDispatchPhysical(world, grossShipment, bundleId, opportunity.cargoWeightPerUnit, capacity, settled);
    const poolAccount: FxLedgerAccountRef = { type: "FX_POOL", owningAuthorityId, pairId: pair };
    const payment = {
      source: lot.buyer, currencyId: candidate.destinationCurrencyId,
      sourceRegionId: candidate.originRegionId, destinationRegionId: candidate.destinationRegionId,
      buyerDebit: true,
    };
    const expected: ExpectedPayment[] = [
      { ...payment, type: "TRADE_GOODS_SALE", id: `tx:${bundleId}:goods`,
        destination: lot.seller, currencyId: candidate.sourceCurrencyId, amount: invoice,
        goodId: candidate.goodId, quantity: realized, unitPrice: terms.sourceSellerNetUnitPrice,
        fxSettlementId: settlementId, buyerDebit: false },
      { type: "FX_INPUT", id: `tx:fx:${settlementId}:input`, amount: principal,
        source: lot.buyer, currencyId: candidate.destinationCurrencyId,
        fxSettlementId: settlementId, fxReservationRequestId: fxReservation.requestId,
        fromAccount: { type: "ACTOR", actor: lot.buyer }, toAccount: poolAccount, buyerDebit: true },
      { type: "FX_OUTPUT", id: `tx:fx:${settlementId}:output`, amount: invoice,
        destination: lot.seller, currencyId: candidate.sourceCurrencyId,
        fxSettlementId: settlementId, fxReservationRequestId: fxReservation.requestId,
        fromAccount: poolAccount, toAccount: { type: "ACTOR", actor: lot.seller }, buyerDebit: false },
      { ...payment, type: "TRANSPORT_FEE", id: `tx:${bundleId}:transport`,
        destination: link.feeReceiver ?? undefined, amount: fee },
      { ...payment, type: "IMPORT_TARIFF", id: `tx:${bundleId}:tariff`,
        destination: treasury, amount: tariff },
      { ...payment, type: "CONSUMPTION_TAX", id: `tx:${bundleId}:tax`,
        destination: treasury, amount: tax, originatingTransactionId: `tx:${bundleId}:goods` },
    ];
    const debitAmounts = authenticateDispatchPayments(transactions, settled, input.tick, bundleId,
      expected.filter(part => !["TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX"].includes(part.type) ||
        part.amount > 0), "actual destination buyer cash debit contradicts FX receipt");
    const charged = debitAmounts.reduce((sum, amount) => sum + amount, 0);
    // A clipped lot is repriced from its actual quantity, even when the
    // quantity difference is within epsilon. Only an exact full fill owes
    // the full-lot quote; actual sizing/journal reconciliation always applies.
    if (!nearly(charged, settled.sizing.buyerGrossDebitDest, moneyEpsilon) ||
        (lotQuote && realized === lot.quantity &&
          !nearly(charged, lotQuote.buyerDebitDest, moneyEpsilon))) {
      refuse("actual destination buyer cash debit contradicts FX receipt");
    }
    recordCommitted({
      shipmentId: settled.shipment.id,
      sellerIntentId: lot.sellerIntentId, buyerIntentId: lot.buyerIntentId,
      originRegionId: candidate.originRegionId,
      destinationRegionId: candidate.destinationRegionId,
      goodId: candidate.goodId, dispatchedQuantity: realized,
      buyerTotalDebitDest: charged, buyerDebitAmountsDest: debitAmounts,
    }, lot.tradePlanId);
    world = settled.world;
    transactions = settled.transactions;
    capacity = settled.remainingCargoWeightByLink;
  }
  const phase8MainIntents = projectPhase8CommittedTradeResiduals(
    input.phase8MainIntents, committed, { quantityEpsilon, moneyEpsilon },
  );
  return {
    world, prepared, transactions, remainingCargoWeightByLink: capacity,
    committedLots: committed, unfilledLotOrdinals: unfilled, phase8MainIntents,
  };
}
