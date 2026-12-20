/**
 * M5/#670: Phase-7 committed-dispatch -> Phase-8 local-intent residual projection.
 *
 * This is intentionally NOT a reservation/settlement primitive. Only feed lots
 * already authenticated against successful atomic shipment + cash/FX posting,
 * NEVER proposed Phase-7 candidate/aggregate/actor allocations. The caller
 * owns authoritative shipment/ledger verification and WorldState mutation;
 * this pure boundary prevents an already-dispatched quantity (and its actual
 * destination-currency buyer debit) from being offered again in Phase 8.
 *
 * No stock, wallet, shipment, transaction or MarketIntent input is mutated.
 */
import type { NumericConfig } from "../config/simulationConfig";
import type { GoodId, RegionId } from "../domain/id";
import {
  EXACT_ZERO, exactAdd, exactCompare, exactFromNumber, exactNegate, exactSubtract,
  projectExactToNumber, type ExactStockAmount,
} from "../domain/exactStockAmount";
import { stableOrderBy } from "../domain/ordering";
import { validateMarketIntent, type MarketIntent, type MarketIntentId } from "./marketIntent";

export interface CommittedPhase7ShipmentLot {
  /** Persistent shipment identity verified by the upstream atomic dispatcher. */
  readonly shipmentId: string;
  readonly sellerIntentId: MarketIntentId;
  readonly buyerIntentId: MarketIntentId;
  readonly originRegionId: RegionId;
  readonly destinationRegionId: RegionId;
  readonly goodId: GoodId;
  /** Quantity removed from the seller's local stock at committed dispatch. */
  readonly dispatchedQuantity: number;
  /** Realized total buyer cash debit, denominated in destination currency. */
  readonly buyerTotalDebitDest: number;
  /** Named destination-currency journal debits, when supplied by the dispatcher.
   *  The scalar above remains the rounded observation, not extra authority. */
  readonly buyerDebitAmountsDest?: readonly number[];
}

// A tick-local, executor-owned audit trail. This is NOT a persistent stock or a
// second commitment authority: every entry must match a paid dispatch receipt.
declare module "./tickOrchestrator" {
  interface TickContext {
    readonly phase7CommittedLots?: readonly CommittedPhase7ShipmentLot[];
  }
}

function positiveFinite(value: number, field: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Phase-7 committed residual ${field} must be finite and positive`);
  }
}

type ResidualPrecision = Readonly<Required<Pick<NumericConfig, "quantityEpsilon" | "moneyEpsilon">>>;

function subtractExactObservable(
  before: number, debit: number, label: string, precisionTolerance: number,
  exactRemaining: ExactStockAmount,
  authoritativeDebit = exactFromNumber(debit),
): number {
  // The rounded running residual is a projection, not additional authority.
  // A prior rounding-down can make a fully authorized final receipt appear
  // larger than that projection (1 - 0.3 - 0.2 < 0.5). Allow only the
  // exact-authorized crossing using the named buyer journal debit when present;
  // the rounded scalar is only a reconciliation observation. The ordinary absolute reconciliation guards
  // below and at close still apply. Never alter the authenticated receipt.
  if (debit > before &&
      exactCompare(authoritativeDebit, exactRemaining) > 0) {
    throw new Error(`Phase-7 committed residual ${label} exceeds remaining intent budget`);
  }
  const after = Math.max(0, before - debit);
  // A changed binary64 value is not enough: 1e16 - 3 changes the stored
  // balance by FOUR, silently consuming one unit that never shipped/settled.
  // Compare the actually representable decrement to the authenticated debit
  // using its explicit quantity/money tolerance, not a magnitude-scaled ULP.
  const observedDebit = before - after;
  if (!Number.isFinite(after) || after < 0 || after >= before ||
      !Number.isFinite(observedDebit) ||
      Math.abs(observedDebit - debit) > precisionTolerance) {
    throw new Error(`Phase-7 committed residual ${label} loses binary64 debit precision`);
  }
  return after;
}

/**
 * Keep cumulative receipt evidence in exact dyads until comparison. Rounding
 * both opening-minus-closing and the compensated receipt sum to Number can
 * hide a small but material tail error after a very large earlier shipment.
 * This is a diagnostic only: planning envelopes remain binary64 Numbers.
 */
export function exactCommittedBuyerDebit(
  lot: CommittedPhase7ShipmentLot, moneyEpsilon: number,
): ExactStockAmount {
  positiveFinite(lot.buyerTotalDebitDest, "buyerTotalDebitDest");
  const observed = exactFromNumber(lot.buyerTotalDebitDest);
  const amounts = lot.buyerDebitAmountsDest;
  if (amounts === undefined) return observed;
  if (!Array.isArray(amounts) || amounts.length === 0) {
    throw new Error("Phase-7 committed residual requires named buyer debit amounts");
  }
  let exact = EXACT_ZERO;
  for (const amount of amounts) {
    positiveFinite(amount, "buyerDebitAmountsDest");
    exact = exactAdd(exact, exactFromNumber(amount));
  }
  const difference = exactSubtract(exact, observed);
  const tolerance = exactFromNumber(moneyEpsilon);
  if (exactCompare(difference, tolerance) > 0 ||
      exactCompare(difference, exactNegate(tolerance)) < 0) {
    throw new Error("Phase-7 committed residual named buyer debit differs from observed gross");
  }
  return exact;
}

function addCommitted(
  totals: Map<MarketIntentId, ExactStockAmount>,
  id: MarketIntentId,
  debit: number,
): void {
  totals.set(id, exactAdd(totals.get(id) ?? EXACT_ZERO, exactFromNumber(debit)));
}

/**
 * FX pre-dispatch sizing: the prepared lot is only a maximum, and a rounded
 * residual cannot authorize more quantity than the original intent. Use the
 * actual authenticated prior receipts, not speculative prepared quantities.
 * Only rounding-sized overshoot may be resized here; material mismatch fails.
 * This is a conservative Number planning ceiling, not a persistent stock.
 */
export function capPhase7IntentDispatchQuantity(
  planned: number,
  opening: number,
  committed: ExactStockAmount,
  quantityEpsilon: number,
): number {
  if (![planned, opening, quantityEpsilon].every(Number.isFinite) ||
      planned < 0 || opening < 0 || quantityEpsilon < 0 ||
      exactCompare(committed, EXACT_ZERO) < 0) {
    throw new Error("Phase-7 invalid exact dispatch quantity envelope");
  }
  const remaining = exactSubtract(exactFromNumber(opening), committed);
  if (exactCompare(remaining, EXACT_ZERO) < 0) {
    throw new Error("Phase-7 prior dispatch exceeds exact intent quantity");
  }
  const requested = exactFromNumber(planned);
  if (exactCompare(requested, remaining) <= 0) return planned;
  if (exactCompare(exactSubtract(requested, remaining),
      exactFromNumber(quantityEpsilon)) > 0) {
    throw new Error("Phase-7 prepared lot materially exceeds exact remaining intent quantity");
  }
  // Nearest projection may round UP. Step down one representable value only
  // if necessary, producing the greatest binary64 at or below the exact cap.
  return floorNonnegativeExact(remaining);
}

function floorNonnegativeExact(remaining: ExactStockAmount): number {
  let cap = projectExactToNumber(remaining);
  if (exactCompare(exactFromNumber(cap), remaining) > 0) {
    const bits = new DataView(new ArrayBuffer(8));
    bits.setFloat64(0, cap);
    bits.setBigUint64(0, bits.getBigUint64(0) - 1n);
    cap = bits.getFloat64(0);
  }
  return cap;
}

function assertCumulativeDebit(
  initial: number,
  final: number,
  committed: ExactStockAmount,
  epsilon: number,
  label: string,
  intentId: MarketIntentId,
  orderedLots: readonly CommittedPhase7ShipmentLot[],
): void {
  const opening = exactFromNumber(initial);
  // Reconciliation tolerance is not additional quantity or spending authority.
  if (exactCompare(committed, opening) > 0) {
    // Include the actual authenticated receipt sequence only on refusal. A
    // rounded decimal total alone cannot identify the offending live intent.
    const dyad = (amount: ExactStockAmount) => ({
      coefficient: amount.coefficient.toString(), exponent: amount.exponent,
    });
    const receipts = orderedLots.filter(lot => label === "seller quantity"
      ? lot.sellerIntentId === intentId : lot.buyerIntentId === intentId);
    const evidence = {
      intentId, opening: initial, roundedResidual: final,
      exactOpening: dyad(opening), exactCommitted: dyad(committed),
      exactExcess: dyad(exactSubtract(committed, opening)),
      receipts: receipts.map(lot => ({
        shipmentId: lot.shipmentId, dispatchedQuantity: lot.dispatchedQuantity,
        buyerTotalDebitDest: lot.buyerTotalDebitDest,
      })),
    };
    throw new Error(`Phase-7 committed residual ${label} exceeds exact opening intent budget: ${JSON.stringify(evidence)}`);
  }
  const observed = exactSubtract(opening, exactFromNumber(final));
  const error = exactSubtract(observed, committed);
  const tolerance = exactFromNumber(epsilon);
  if (exactCompare(error, tolerance) > 0 ||
      exactCompare(error, exactNegate(tolerance)) < 0) {
    throw new Error(`Phase-7 committed residual ${label} cumulative binary64 debit precision`);
  }
}

/**
 * Canonical Phase-8 MAIN intents after REALIZED Phase-7 dispatch.
 *
 * All input intents are from the same tick after Phase-4 consumption. This
 * function does not establish that the supplied receipts were actually
 * committed; callers MUST use authoritative shipment/transaction readback
 * before passing receipts to this boundary. Malformed/overlapping receipts
 * throw without publishing any partial residual state. Absent committed
 * receipts means unchanged local demand/supply, not speculative reservation.
 */
export function projectPhase8CommittedTradeResiduals(
  mainIntents: readonly MarketIntent[],
  committedLots: readonly CommittedPhase7ShipmentLot[],
  numeric: ResidualPrecision,
): MarketIntent[] {
  if (!numeric || !Number.isFinite(numeric.quantityEpsilon) || numeric.quantityEpsilon < 0 ||
      !Number.isFinite(numeric.moneyEpsilon) || numeric.moneyEpsilon < 0) {
    throw new Error("Phase-7 committed residual requires finite nonnegative quantity and money precision");
  }
  const remaining = new Map<MarketIntentId, MarketIntent>();
  for (const intent of mainIntents) {
    validateMarketIntent(intent);
    if (remaining.has(intent.id)) {
      throw new Error(`Phase-7 committed residual duplicate MarketIntent ${intent.id}`);
    }
    remaining.set(intent.id, { ...intent });
  }

  // Preserve the post-Phase-4 starting intents: final residuals must agree
  // with the complete set of committed receipts, not just each individual lot.
  const initial = new Map(remaining);
  const committedQuantities = new Map<MarketIntentId, ExactStockAmount>();
  const committedBuyerSpend = new Map<MarketIntentId, ExactStockAmount>();
  const seenShipmentIds = new Set<string>();
  const orderedLots = stableOrderBy(committedLots, (item) => item.shipmentId);
  for (const lot of orderedLots) {
    if (typeof lot.shipmentId !== "string" || !lot.shipmentId.startsWith("sh:") ||
        seenShipmentIds.has(lot.shipmentId)) {
      throw new Error("Phase-7 committed residual requires unique persistent shipment IDs");
    }
    seenShipmentIds.add(lot.shipmentId);
    positiveFinite(lot.dispatchedQuantity, "dispatchedQuantity");
    const exactBuyerDebit = exactCommittedBuyerDebit(lot, numeric.moneyEpsilon);

    const seller = remaining.get(lot.sellerIntentId);
    const buyer = remaining.get(lot.buyerIntentId);
    if (!seller || !buyer || seller.side !== "SELL" || buyer.side !== "BUY" ||
        seller.goodId !== lot.goodId || buyer.goodId !== lot.goodId ||
        seller.regionId !== lot.originRegionId ||
        buyer.regionId !== lot.destinationRegionId ||
        lot.originRegionId === lot.destinationRegionId) {
      throw new Error(`Phase-7 committed residual shipment ${lot.shipmentId} has stale intent, good or region evidence`);
    }
    if (buyer.maxSpend === undefined) {
      throw new Error("Phase-7 committed residual BUY intent is missing maxSpend");
    }

    const sellerRemaining = subtractExactObservable(
      seller.desiredQuantity, lot.dispatchedQuantity, "seller quantity", numeric.quantityEpsilon,
      exactSubtract(exactFromNumber(initial.get(seller.id)!.desiredQuantity),
        committedQuantities.get(seller.id) ?? EXACT_ZERO),
    );
    const buyerRemaining = subtractExactObservable(
      buyer.desiredQuantity, lot.dispatchedQuantity, "buyer quantity", numeric.quantityEpsilon,
      exactSubtract(exactFromNumber(initial.get(buyer.id)!.desiredQuantity),
        committedQuantities.get(buyer.id) ?? EXACT_ZERO),
    );
    const buyerCashRemaining = subtractExactObservable(
      buyer.maxSpend, lot.buyerTotalDebitDest, "buyer destination-currency spend", numeric.moneyEpsilon,
      exactSubtract(exactFromNumber(initial.get(buyer.id)!.maxSpend!),
        committedBuyerSpend.get(buyer.id) ?? EXACT_ZERO),
      exactBuyerDebit,
    );
    remaining.set(seller.id, { ...seller, desiredQuantity: sellerRemaining });
    remaining.set(buyer.id, {
      ...buyer, desiredQuantity: buyerRemaining, maxSpend: buyerCashRemaining,
    });
    addCommitted(committedQuantities, seller.id, lot.dispatchedQuantity);
    addCommitted(committedQuantities, buyer.id, lot.dispatchedQuantity);
    committedBuyerSpend.set(buyer.id, exactAdd(
      committedBuyerSpend.get(buyer.id) ?? EXACT_ZERO, exactBuyerDebit,
    ));
  }

  // A fixed absolute tolerance is a TOTAL conservation budget per intent,
  // not a fresh permission to lose up to epsilon on each shipment. In
  // particular, 10_000_000 - 0.3 - 0.3 over-debits by >1e-9 although each
  // of the two individual binary64 subtractions is within 1e-9.
  for (const [id, total] of committedQuantities) {
    const first = initial.get(id);
    const last = remaining.get(id);
    if (!first || !last) {
      throw new Error("Phase-7 committed residual lost intent during reconciliation");
    }
    assertCumulativeDebit(
      first.desiredQuantity, last.desiredQuantity, total,
      numeric.quantityEpsilon, first.side === "SELL" ? "seller quantity" : "buyer quantity",
      id, orderedLots,
    );
    // Phase-8 demand/supply is a planning authority. As with maxSpend,
    // a rounded remainder must not authorize more than the opening intent
    // less its exact committed receipts. Retain the cumulative precision gate.
    const exactRemaining = exactSubtract(exactFromNumber(first.desiredQuantity), total);
    if (exactCompare(exactFromNumber(last.desiredQuantity), exactRemaining) > 0) {
      const conservative = floorNonnegativeExact(exactRemaining);
      assertCumulativeDebit(
        first.desiredQuantity, conservative, total,
        numeric.quantityEpsilon, first.side === "SELL" ? "seller quantity" : "buyer quantity",
        id, orderedLots,
      );
      remaining.set(id, { ...last, desiredQuantity: conservative });
    }
  }
  for (const [id, total] of committedBuyerSpend) {
    const first = initial.get(id);
    const last = remaining.get(id);
    if (!first || !last || first.maxSpend === undefined || last.maxSpend === undefined) {
      throw new Error("Phase-7 committed residual lost BUY cash during reconciliation");
    }
    assertCumulativeDebit(
      first.maxSpend, last.maxSpend, total, numeric.moneyEpsilon,
      "buyer destination-currency spend", id, orderedLots,
    );
    // The Phase-8 maxSpend is a new spending authority, not merely an
    // observation of the rounded Phase-7 subtraction. Never publish an
    // outward-rounded remainder. Preserve the existing conservative residual
    // and both the per-receipt and cumulative precision checks.
    const exactRemaining = exactSubtract(exactFromNumber(first.maxSpend), total);
    if (exactCompare(exactFromNumber(last.maxSpend), exactRemaining) > 0) {
      const conservative = floorNonnegativeExact(exactRemaining);
      assertCumulativeDebit(
        first.maxSpend, conservative, total, numeric.moneyEpsilon,
        "buyer destination-currency spend", id, orderedLots,
      );
      remaining.set(id, { ...last, maxSpend: conservative });
    }
  }

  return stableOrderBy(remaining.values(), (intent) => intent.id);
}
