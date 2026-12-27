/**
 * M5 #670 — read-only Phase-7 decomposition of an accepted regional trade
 * reservation into concrete seller/buyer intent lots.
 *
 * Inputs are post-Phase-4 residual, owner-verified MarketIntents; endpoint
 * physical balances and actor cash have explicit independent owners. This
 * helper NEVER moves inventory, spends cash, creates shipments, or settles FX.
 * Phase-8 local intents must consume the returned intent/endpoint residuals
 * only after atomic Phase-7 dispatch commits the same lots.
 */
import type { CurrencyId } from "../domain/id";
import { EXACT_ZERO, exactAdd, exactCompare, exactFromNumber, exactNegate, exactSubtract,
  type ExactStockAmount } from "../domain/exactStockAmount";
import { actorRefKey, type ActorRef } from "../domain/genesisLedger";
import { validateMarketIntent, type MarketIntent, type MarketIntentId } from "./marketIntent";
import type { Phase7AggregateReservation } from "./phase7AggregateReservation";
import { rankWithEpsilonTies, type Phase7EligibleTradeCandidate } from "./tradeCandidateSelection";

export interface Phase7ActorResidualIntent {
  readonly intent: MarketIntent;
  /** Quantity still eligible after Phase 4 and every earlier commitment. */
  readonly residualQuantity: number;
  /**
   * For BUY, owner-verified unspent currency commitment after Phase 4 and
   * earlier allocations of this SAME intent. Required even when the actor's
   * physical wallet has enough cash; never infer it from original maxSpend.
   */
  readonly remainingBuyerSpend?: number;
}

export interface Phase7ActorMatchRequest {
  readonly candidate: Phase7EligibleTradeCandidate;
  readonly reservation: Phase7AggregateReservation;
  readonly sellers: readonly Phase7ActorResidualIntent[];
  readonly buyers: readonly Phase7ActorResidualIntent[];
  /** Same pre-priced aggregate quote as the accepted Phase-7 reservation. */
  readonly landedGrossUnitCostDest: number;
}

export interface Phase7ActorMatchBudgets {
  /** Explicit physical exportability above maximum endpoint reserve. */
  readonly sellerExportableByEndpoint: ReadonlyMap<string, number>;
  /** Available actual cash per buyer actor + destination currency. */
  readonly buyerCashByActorCurrency: ReadonlyMap<string, number>;
}

export interface Phase7ActorMatchLot {
  readonly tradePlanId: string;
  readonly sellerIntentId: MarketIntentId;
  readonly buyerIntentId: MarketIntentId;
  readonly seller: ActorRef;
  readonly buyer: ActorRef;
  readonly sellerInventoryBucket: "GENERAL" | "INPUT" | "OUTPUT" | "INVESTMENT";
  readonly buyerInventoryBucket: "GENERAL" | "INPUT" | "OUTPUT" | "INVESTMENT";
  readonly quantity: number;
}

export interface Phase7ActorMatchResult {
  readonly lots: readonly Phase7ActorMatchLot[];
  readonly remainingSellerByIntent: ReadonlyMap<MarketIntentId, number>;
  readonly remainingBuyerByIntent: ReadonlyMap<MarketIntentId, number>;
  readonly remainingSellerByEndpoint: ReadonlyMap<string, number>;
  readonly remainingBuyerCashByActorCurrency: ReadonlyMap<string, number>;
  readonly remainingBuyerSpendByIntent: ReadonlyMap<MarketIntentId, number>;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function validNonnegative(n: number, label: string): void {
  if (!Number.isFinite(n) || n < 0) throw new Error(label + " must be finite and non-negative");
}
function mustHave(map: ReadonlyMap<string, number>, key: string, label: string): number {
  if (!map.has(key)) throw new Error("missing explicit " + label + " for " + key);
  const value = map.get(key)!;
  validNonnegative(value, label);
  return value;
}
/** Reject unobservable AND misrepresented binary64 debits (1e16 - 3 observes 4). */
function consume(balance: number, use: number, epsilon: number, label: string): number {
  validNonnegative(balance, label + " balance");
  validNonnegative(use, label + " use");
  if (use > balance) throw new Error(label + " overdraw");
  if (use === 0) return balance;
  const after = balance - use;
  if (!Number.isFinite(after) || after < 0 || after === balance ||
      Math.abs((balance - after) - use) > epsilon) {
    throw new Error(label + " lost numeric precision");
  }
  return after;
}
/**
 * Sum actual before-minus-after stock/cash changes once per physical owner
 * key (never once per intent). Individual <=epsilon binary64 drift may
 * accumulate past the single absolute reservation tolerance.
 */
function observableDebits(
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>,
  label: string,
): number {
  let total = 0;
  for (const key of [...after.keys()].sort(cmp)) {
    if (!before.has(key)) throw new Error(label + " introduced an unknown owner");
    const debit = before.get(key)! - after.get(key)!;
    validNonnegative(debit, label + " observed debit");
    total += debit;
  }
  if (!Number.isFinite(total)) throw new Error(label + " observed debit total not finite");
  return total;
}
/** Exact aggregate evidence: never project the opening-minus-closing or
 * cumulative reservations to Number before the signed tolerance check.
 * The existing per-plan checks and Number-valued planning balances remain.
 */
function exactObservableDebits(
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>,
  label: string,
): ExactStockAmount {
  let total = EXACT_ZERO;
  for (const [key, closing] of after) {
    const opening = before.get(key);
    if (opening === undefined) throw new Error(label + " introduced an unknown owner");
    validNonnegative(opening, label + " opening");
    validNonnegative(closing, label + " closing");
    if (closing > opening) throw new Error(label + " observed debit must be non-negative");
    total = exactAdd(total, exactSubtract(exactFromNumber(opening), exactFromNumber(closing)));
  }
  return total;
}

function outsideDebitTolerance(
  observed: ExactStockAmount,
  requested: ExactStockAmount,
  tolerance: number,
): boolean {
  const error = exactSubtract(observed, requested);
  const epsilon = exactFromNumber(tolerance);
  return exactCompare(error, epsilon) > 0 || exactCompare(error, exactNegate(epsilon)) < 0;
}

/** A reconciliation tolerance never authorizes borrowing from another owner. */
function reconcileConcreteOwnerDebits(
  opening: ReadonlyMap<string, number>,
  closing: ReadonlyMap<string, number>,
  committed: ReadonlyMap<string, ExactStockAmount>,
  epsilon: number,
  label: string,
): void {
  // Also inspect owners with a staged debit but no emitted lot.
  for (const key of new Set([...closing.keys(), ...committed.keys()])) {
    const debit = committed.get(key) ?? EXACT_ZERO;
    const before = exactFromNumber(mustHave(opening, key, label));
    const after = exactFromNumber(mustHave(closing, key, label));
    if (exactCompare(debit, before) > 0) {
      throw new Error("Phase-7 concrete " + label + " exceeds exact opening budget");
    }
    if (outsideDebitTolerance(exactSubtract(before, after), debit, epsilon)) {
      throw new Error("Phase-7 concrete " + label + " cannot reconcile owner residual");
    }
  }
}

export type Phase7ConcreteIntentBudgetKind = "seller intent" | "buyer intent" | "buyer intent spend" | "seller endpoint" | "buyer wallet";

/**
 * A concrete emitted lot crossed an exact opening intent envelope. The
 * owning planner may use the offending ranked plan to recompute its ceiling
 * before reservation; this error is never authorization to clip a strict lot.
 * Malformed input and unrelated numeric failures remain ordinary errors.
 */
export class Phase7ConcreteIntentBudgetError extends Error {
  readonly tradePlanId: string;
  readonly intentId: MarketIntentId;
  readonly budgetKind: Phase7ConcreteIntentBudgetKind;

  constructor(tradePlanId: string, intentId: MarketIntentId, budgetKind: Phase7ConcreteIntentBudgetKind) {
    super("Phase-7 concrete " + budgetKind + " exceeds exact opening budget");
    this.name = "Phase7ConcreteIntentBudgetError";
    this.tradePlanId = tradePlanId;
    this.intentId = intentId;
    this.budgetKind = budgetKind;
  }
}

function recordConcreteIntentDebit(
  opening: ReadonlyMap<MarketIntentId, number>,
  allocated: Map<MarketIntentId, ExactStockAmount>,
  tradePlanId: string,
  intentId: MarketIntentId,
  amount: number,
  budgetKind: Phase7ConcreteIntentBudgetKind,
): void {
  const authorized = opening.get(intentId);
  if (authorized === undefined || !Number.isFinite(authorized) || authorized < 0) {
    throw new Error("Phase-7 concrete " + budgetKind + " missing opening authority");
  }
  const total = exactAdd(allocated.get(intentId) ?? EXACT_ZERO, exactFromNumber(amount));
  if (exactCompare(total, exactFromNumber(authorized)) > 0) {
    throw new Phase7ConcreteIntentBudgetError(tradePlanId, intentId, budgetKind);
  }
  allocated.set(intentId, total);
}

/**
 * A per-intent Phase-8 residual is a separate accounting identity from the
 * shared physical owner. Opposite rounding errors can cancel at the owner,
 * so reconcile each original intent balance against ALL emitted lot debits.
 */
function reconcileIntentDebits(
  initial: ReadonlyMap<MarketIntentId, number>,
  remaining: ReadonlyMap<MarketIntentId, number>,
  allocated: ReadonlyMap<MarketIntentId, ExactStockAmount>,
  epsilon: number,
  label: string,
): void {
  const tolerance = exactFromNumber(epsilon);
  const lower = exactNegate(tolerance);
  for (const id of new Set([...remaining.keys(), ...allocated.keys()])) {
    const requested = allocated.get(id) ?? EXACT_ZERO;
    const before = initial.get(id);
    const after = remaining.get(id);
    if (before === undefined || after === undefined || !Number.isFinite(before) ||
        !Number.isFinite(after)) {
      throw new Error("Phase-7 cumulative observable " + label + " debits cannot reconcile allocations");
    }
    // A reconciliation tolerance does not grant extra intent authorization.
    if (exactCompare(requested, exactFromNumber(before)) > 0) {
      throw new Error("Phase-7 concrete " + label + " exceeds exact opening budget");
    }
    // Compare emitted lot debits, not provisional proportional fills.
    const observed = exactSubtract(exactFromNumber(before), exactFromNumber(after));
    const error = exactSubtract(observed, requested);
    if (exactCompare(error, tolerance) > 0 || exactCompare(error, lower) < 0) {
      throw new Error("Phase-7 cumulative observable " + label + " debits cannot reconcile allocations");
    }
  }
}
function bucket(intent: MarketIntent): Phase7ActorMatchLot["sellerInventoryBucket"] {
  return intent.inventoryBucket ?? "GENERAL";
}

/**
 * Canonical key of ONE physical goods store, independent of trade origin region.
 * A State's publicInventory is State-owned (not region-owned), as are Cohort and
 * ProductionUnit inventories. Keep regionId on each intent/candidate for actual
 * origin/route/legality checks; never turn it into a second spendable stock.
 */
export function phase7SellerEndpointKey(intent: MarketIntent): string {
  return JSON.stringify([actorRefKey(intent.actor), intent.goodId, bucket(intent)]);
}
export function phase7BuyerActorCashKey(actor: ActorRef, currency: CurrencyId): string {
  return JSON.stringify([actorRefKey(actor), currency]);
}
function ordered(entries: readonly Phase7ActorResidualIntent[]): Phase7ActorResidualIntent[] {
  return [...entries].sort((a, b) =>
    cmp(actorRefKey(a.intent.actor), actorRefKey(b.intent.actor)) ||
    cmp(a.intent.id, b.intent.id));
}
function fingerprint(entry: Phase7ActorResidualIntent): string {
  const i = entry.intent;
  return JSON.stringify([
    actorRefKey(i.actor), i.id, i.regionId, i.goodId, i.side, i.purpose,
    i.desiredQuantity, i.maxSpend ?? null, i.minimumReserveQuantity ?? null,
    i.sourcePlanId, bucket(i), entry.residualQuantity,
    entry.remainingBuyerSpend ?? null,
  ]);
}
interface Cap {
  readonly evidence: Phase7ActorResidualIntent;
  readonly cap: number;
}
interface Fill extends Cap {
  fill: number;
}

/** Build the same deterministic concrete lots for diagnostic and strict paths. */
function concreteLots(
  tradePlanId: string, sellerFills: readonly Fill[], buyerFills: readonly Fill[],
): Phase7ActorMatchLot[] {
  const planned: Phase7ActorMatchLot[] = [];
  let s = 0, b = 0;
  let sLeft = sellerFills[0]?.fill ?? 0, bLeft = buyerFills[0]?.fill ?? 0;
  while (s < sellerFills.length && b < buyerFills.length) {
    if (sLeft === 0) { s++; sLeft = sellerFills[s]?.fill ?? 0; continue; }
    if (bLeft === 0) { b++; bLeft = buyerFills[b]?.fill ?? 0; continue; }
    const amount = Math.min(sLeft, bLeft);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error("Phase-7 invalid matched lot");
    const se = sellerFills[s]!.evidence.intent, be = buyerFills[b]!.evidence.intent;
    planned.push({
      tradePlanId: tradePlanId, sellerIntentId: se.id, buyerIntentId: be.id,
      seller: se.actor, buyer: be.actor,
      sellerInventoryBucket: bucket(se), buyerInventoryBucket: bucket(be), quantity: amount,
    });
    sLeft -= amount; bLeft -= amount;
  }
  return planned;
}

function recordConcreteLots(
  planned: readonly Phase7ActorMatchLot[], quote: number,
  originalSeller: ReadonlyMap<MarketIntentId, number>,
  originalBuyer: ReadonlyMap<MarketIntentId, number>,
  originalSpend: ReadonlyMap<MarketIntentId, number>,
  allocatedSeller: Map<MarketIntentId, ExactStockAmount>,
  allocatedBuyer: Map<MarketIntentId, ExactStockAmount>,
  allocatedSpend: Map<MarketIntentId, ExactStockAmount>,
  candidate: Phase7EligibleTradeCandidate,
  budgets: Phase7ActorMatchBudgets,
  endpointDebits: Map<string, ExactStockAmount>,
  walletDebits: Map<string, ExactStockAmount>,
): void {
  const ownerDebit = (opening: ReadonlyMap<string, number>, totals: Map<string, ExactStockAmount>,
    key: string, value: number, lot: Phase7ActorMatchLot, intentId: MarketIntentId,
    kind: "seller endpoint" | "buyer wallet"): void => {
    const total = exactAdd(totals.get(key) ?? EXACT_ZERO, exactFromNumber(value));
    if (exactCompare(total, exactFromNumber(mustHave(opening, key, kind))) > 0) {
      throw new Phase7ConcreteIntentBudgetError(lot.tradePlanId, intentId, kind);
    }
    totals.set(key, total);
  };
  for (const lot of planned) {
    const payment = lot.quantity * quote;
    if (!Number.isFinite(payment) || (quote > 0 && payment === 0)) {
      throw new Error("Phase-7 concrete buyer payment lost numeric precision");
    }
    ownerDebit(budgets.sellerExportableByEndpoint, endpointDebits,
      JSON.stringify([actorRefKey(lot.seller), candidate.goodId, lot.sellerInventoryBucket]),
      lot.quantity, lot, lot.sellerIntentId, "seller endpoint");
    ownerDebit(budgets.buyerCashByActorCurrency, walletDebits,
      phase7BuyerActorCashKey(lot.buyer, candidate.destinationCurrencyId),
      payment, lot, lot.buyerIntentId, "buyer wallet");
    recordConcreteIntentDebit(originalSeller, allocatedSeller, lot.tradePlanId,
      lot.sellerIntentId, lot.quantity, "seller intent");
    recordConcreteIntentDebit(originalBuyer, allocatedBuyer, lot.tradePlanId,
      lot.buyerIntentId, lot.quantity, "buyer intent");
    recordConcreteIntentDebit(originalSpend, allocatedSpend, lot.tradePlanId,
      lot.buyerIntentId, payment, "buyer intent spend");
  }
}

/** Proportional, capacity bounded, stable-key residual correction. */
function proportional(caps: readonly Cap[], quantity: number, epsilon: number): Fill[] {
  const total = caps.reduce((acc, c) => acc + c.cap, 0);
  if (!Number.isFinite(total) || quantity > total) {
    throw new Error("Phase-7 actor residual cannot cover aggregate reservation");
  }
  const fills = caps.map((c) => ({
    ...c,
    fill: quantity === total ? c.cap : Math.min(c.cap, quantity * (c.cap / total)),
  }));
  let delta = quantity - fills.reduce((acc, c) => acc + c.fill, 0);
  if (!Number.isFinite(delta)) throw new Error("Phase-7 actor fill sum not finite");
  // IDs are already stable ordered. Correct the first actor with available
  // room; no insertion-order-dependent residual allocation is permitted.
  for (const entry of fills) {
    if (delta === 0) break;
    const change = delta > 0
      ? Math.min(delta, Math.max(0, entry.cap - entry.fill))
      : Math.max(delta, -entry.fill);
    const next = entry.fill + change;
    if (change !== 0 && next === entry.fill) {
      throw new Error("Phase-7 actor share lost numeric precision");
    }
    entry.fill = next;
    delta -= change;
  }
  if (Math.abs(delta) > epsilon) {
    throw new Error("Phase-7 actor share cannot reconcile requested quantity");
  }
  return fills;
}

/**
 * Each physical endpoint or wallet is ONE shared resource, even when its
 * owner issues several intents. Split that resource pro rata among the
 * eligible intents before applying the aggregate regional reservation.
 *
 * Importantly, no *provisional* per-intent maximum is consumed here: doing
 * so would give the first stable ID all available stock/cash even if its
 * eventual matched fill were much smaller.
 */
function fairSharedCaps(
  caps: readonly Cap[],
  groupKey: (evidence: Phase7ActorResidualIntent) => string,
  sharedCapacity: (key: string) => number,
  epsilon: number,
): Cap[] {
  const groups = new Map<string, Cap[]>();
  for (const cap of caps) {
    const key = groupKey(cap.evidence);
    const group = groups.get(key) ?? [];
    group.push(cap);
    groups.set(key, group);
  }
  const shares = new Map<MarketIntentId, number>();
  for (const [key, group] of groups) {
    const capacity = sharedCapacity(key);
    if (Number.isNaN(capacity) || capacity < 0) {
      throw new Error("Phase-7 shared actor capacity invalid");
    }
    const total = group.reduce((sum, entry) => sum + entry.cap, 0);
    if (!Number.isFinite(total)) {
      throw new Error("Phase-7 shared actor intent capacity not finite");
    }
    for (const share of proportional(group, Math.min(total, capacity), epsilon)) {
      shares.set(share.evidence.intent.id, share.fill);
    }
  }
  return caps.map((cap) => ({ ...cap, cap: shares.get(cap.evidence.intent.id)! }));
}

/**
 * Match in deterministic anchored candidate order. Complexity is sorting
 * plus O(S+B) per accepted candidate, not an actor Cartesian product.
 *
 * A reservation that cannot be represented by current actor-level physical,
 * demand AND cash residuals fails closed. It must be resized before atomic
 * dispatch; this function may not silently grant a different trade quantity.
 */
function matchActorIntents(
  requests: readonly Phase7ActorMatchRequest[],
  budgets: Phase7ActorMatchBudgets,
  scoreEpsilon: number,
  quantityEpsilon: number,
  moneyEpsilon: number,
  minimumPreviewShipment?: number,
  previewFeedback?: Phase7PreFxRegionalFeedback,
  prefixCapture?: { requested: ReadonlySet<number>; snapshots: Map<number, Phase7ActorMatchResult>; order: string[] },
): Phase7ActorMatchResult {
  if (!Number.isFinite(scoreEpsilon) || scoreEpsilon <= 0 ||
      !Number.isFinite(quantityEpsilon) || quantityEpsilon < 0 ||
      !Number.isFinite(moneyEpsilon) || moneyEpsilon < 0) {
    throw new Error("Phase-7 actor matcher requires resolved numeric epsilons");
  }
  const endpoint = new Map(budgets.sellerExportableByEndpoint);
  const actorCash = new Map(budgets.buyerCashByActorCurrency);
  for (const [key, value] of [...endpoint, ...actorCash]) validNonnegative(value, key);
  const sellerRemain = new Map<MarketIntentId, number>();
  const buyerRemain = new Map<MarketIntentId, number>();
  const buyerSpend = new Map<MarketIntentId, number>();
  const signatures = new Map<MarketIntentId, string>();
  const byPlan = new Map<string, Phase7ActorMatchRequest>();

  const register = (entry: Phase7ActorResidualIntent, side: "BUY" | "SELL",
    candidate: Phase7EligibleTradeCandidate): void => {
    validateMarketIntent(entry.intent);
    validNonnegative(entry.residualQuantity, "Phase-7 actor residual");
    if (entry.intent.side !== side || entry.intent.goodId !== candidate.goodId ||
        entry.intent.regionId !== (side === "SELL" ? candidate.originRegionId : candidate.destinationRegionId) ||
        entry.residualQuantity > entry.intent.desiredQuantity) {
      throw new Error("Phase-7 actor intent side, region, good or residual mismatch");
    }
    const sign = fingerprint(entry);
    const prior = signatures.get(entry.intent.id);
    if (prior !== undefined && prior !== sign) {
      throw new Error("Phase-7 intent ID reused with conflicting ownership or quantities");
    }
    signatures.set(entry.intent.id, sign);
    const target = side === "SELL" ? sellerRemain : buyerRemain;
    if (!target.has(entry.intent.id)) target.set(entry.intent.id, entry.residualQuantity);
    if (side === "BUY") {
      if (entry.remainingBuyerSpend === undefined) {
        throw new Error("Phase-7 BUY intent missing verified remaining spend");
      }
      validNonnegative(entry.remainingBuyerSpend, "Phase-7 BUY remaining spend");
      if (entry.remainingBuyerSpend > entry.intent.maxSpend!) {
        throw new Error("Phase-7 BUY remaining spend exceeds original commitment");
      }
      if (!buyerSpend.has(entry.intent.id)) {
        buyerSpend.set(entry.intent.id, entry.remainingBuyerSpend);
      }
    }
  };

  for (const request of requests) {
    const c = request.candidate;
    const r = request.reservation;
    if (typeof c.tradePlanId !== "string" || !c.tradePlanId ||
        byPlan.has(c.tradePlanId) || !Number.isFinite(c.score)) {
      throw new Error("Phase-7 actor matcher requires unique plan IDs and finite scores");
    }
    validNonnegative(r.allocatedQuantity, "Phase-7 reserved quantity");
    validNonnegative(r.buyerCashReservedDest, "Phase-7 reserved buyer cash");
    validNonnegative(c.maximumOwnQuantity, "Phase-7 candidate own bound");
    validNonnegative(request.landedGrossUnitCostDest, "Phase-7 landed quote");
    if (r.tradePlanId !== c.tradePlanId || r.linkId !== c.linkId ||
        r.goodId !== c.goodId || r.allocatedQuantity > c.maximumOwnQuantity ||
        (r.refusal !== null && r.allocatedQuantity !== 0)) {
      throw new Error("Phase-7 actor request does not match accepted aggregate reservation");
    }
    // The actor-level quote must be the *same* one whose cash was reserved
    // at the regional boundary. Do not spend a different amount merely
    // because individual actor wallets could afford it.
    const expectedBuyerCash = r.allocatedQuantity * request.landedGrossUnitCostDest;
    if (!Number.isFinite(expectedBuyerCash) ||
        (r.allocatedQuantity === 0 && r.buyerCashReservedDest !== 0) ||
        (r.allocatedQuantity > 0 && request.landedGrossUnitCostDest > 0 && expectedBuyerCash === 0) ||
        Math.abs(expectedBuyerCash - r.buyerCashReservedDest) > moneyEpsilon) {
      throw new Error("Phase-7 actor buyer cash does not match accepted aggregate reservation");
    }
    const seen = new Set<string>();
    for (const entry of request.sellers) {
      if (seen.has(entry.intent.id)) throw new Error("duplicate Phase-7 actor intent in plan");
      seen.add(entry.intent.id);
      register(entry, "SELL", c);
      mustHave(endpoint, phase7SellerEndpointKey(entry.intent), "seller endpoint");
    }
    for (const entry of request.buyers) {
      if (seen.has(entry.intent.id)) throw new Error("duplicate Phase-7 actor intent in plan");
      seen.add(entry.intent.id);
      register(entry, "BUY", c);
      mustHave(actorCash, phase7BuyerActorCashKey(entry.intent.actor, c.destinationCurrencyId), "buyer actor cash");
    }
    byPlan.set(c.tradePlanId, request);
  }

  // Keep the first owner-verified residual separately from its staged preview.
  // Each intent may recur across ranked plans; one absolute epsilon applies
  // across the whole call, NOT once per plan or debit.
  const originalSeller = new Map(sellerRemain);
  const originalBuyer = new Map(buyerRemain);
  const originalSpend = new Map(buyerSpend);
  const allocatedSeller = new Map<MarketIntentId, ExactStockAmount>();
  const allocatedBuyer = new Map<MarketIntentId, ExactStockAmount>();
  const allocatedSpend = new Map<MarketIntentId, ExactStockAmount>();
  const endpointDebits = new Map<string, ExactStockAmount>();
  const walletDebits = new Map<string, ExactStockAmount>();
  const lots: Phase7ActorMatchLot[] = [];
  const ranked = rankWithEpsilonTies(requests.map((r) => r.candidate), scoreEpsilon);
  // Capture only selected processed-plan boundaries, never a flattened lot
  // index. These detached snapshots stay private until whole-call reconciliation.
  const capturePrefix = (length: number): void => {
    if (!prefixCapture?.requested.has(length)) return;
    prefixCapture.snapshots.set(length, {
      lots: Object.freeze(lots.map(lot => Object.freeze({ ...lot }))),
      remainingSellerByIntent: new Map(sellerRemain),
      remainingBuyerByIntent: new Map(buyerRemain),
      remainingSellerByEndpoint: new Map(endpoint),
      remainingBuyerCashByActorCurrency: new Map(actorCash),
      remainingBuyerSpendByIntent: new Map(buyerSpend),
    });
  };
  if (prefixCapture !== undefined) {
    prefixCapture.order.push(...ranked.map(c => c.tradePlanId));
  }
  let totalReservedQuantity = 0;
  let totalReservedBuyerCash = 0;
  let exactReservedQuantity = EXACT_ZERO;
  let exactReservedBuyerCash = EXACT_ZERO;
  for (const [planIndex, c] of ranked.entries()) {
    capturePrefix(planIndex);
    const request = byPlan.get(c.tradePlanId)!;
    const ownCeiling = request.reservation.allocatedQuantity;
    const regionalQuantity = previewFeedback === undefined ? ownCeiling
      : previewFeedback.resolveRegionalCeiling(c.tradePlanId, ownCeiling);
    validNonnegative(regionalQuantity, "Phase-7 feedback regional ceiling");
    if (regionalQuantity > ownCeiling) {
      throw new Error("Phase-7 feedback regional ceiling exceeds original bound");
    }
    if (regionalQuantity === 0) {
      previewFeedback?.recordMatchedQuantity(c.tradePlanId, 0);
      continue;
    }
    const quote = request.landedGrossUnitCostDest;
    // Fairly split shared physical stock across all intents from an endpoint.
    // An intent's full potential is NOT a committed debit. Only actual matched
    // fills below will be consumed from the canonical residual preview maps.
    const sellerCaps: Cap[] = ordered(request.sellers).map((e) => ({
      evidence: e, cap: sellerRemain.get(e.intent.id)!,
    }));
    const sellers = fairSharedCaps(
      sellerCaps, (e) => phase7SellerEndpointKey(e.intent),
      (key) => endpoint.get(key)!, quantityEpsilon,
    );
    const buyerCaps: Cap[] = ordered(request.buyers).map((e) => {
      const cap = Math.min(
        buyerRemain.get(e.intent.id)!,
        quote > 0 ? buyerSpend.get(e.intent.id)! / quote : Number.POSITIVE_INFINITY,
      );
      if (!Number.isFinite(cap) || cap < 0) {
        throw new Error("Phase-7 buyer quantity bound invalid");
      }
      return { evidence: e, cap };
    });
    const buyers = fairSharedCaps(
      buyerCaps, (e) => phase7BuyerActorCashKey(e.intent.actor, c.destinationCurrencyId),
      (key) => quote > 0 ? actorCash.get(key)! / quote : Number.POSITIVE_INFINITY,
      quantityEpsilon,
    );
    // Only the diagnostic path may shrink a regional ceiling. Actual
    // reservations remain strict and must be resized by their owner.
    let quantity = regionalQuantity;
    let reservedBuyerCash = request.reservation.buyerCashReservedDest;
    let sellerFills: Fill[] | undefined;
    let buyerFills: Fill[] | undefined;
    if (minimumPreviewShipment !== undefined) {
      const sellerTotal = sellers.reduce((sum, entry) => sum + entry.cap, 0);
      const buyerTotal = buyers.reduce((sum, entry) => sum + entry.cap, 0);
      if (!Number.isFinite(sellerTotal) || !Number.isFinite(buyerTotal)) {
        throw new Error("Phase-7 preview actor capacity not finite");
      }
      quantity = Math.min(quantity, sellerTotal, buyerTotal);
      // Proportional shares can round above shared stock or cash, even when
      // the regional ceiling appears feasible. Check sequential and summed
      // owner debits in staged order. Only the detached preview may shrink.
      for (let attempt = 0; attempt < 8; attempt++) {
        if (quantity <= quantityEpsilon || quantity < minimumPreviewShipment) break;
        const proposedSellers = proportional(sellers, quantity, quantityEpsilon);
        const remainingEndpoint = new Map<string, number>();
        const usedByEndpoint = new Map<string, number>();
        let fits = true;
        for (const s of proposedSellers) {
          const id = s.evidence.intent.id;
          const key = phase7SellerEndpointKey(s.evidence.intent);
          const balance = endpoint.get(key)!;
          const remaining = remainingEndpoint.get(key) ?? balance;
          const total = (usedByEndpoint.get(key) ?? 0) + s.fill;
          if (s.fill > sellerRemain.get(id)! || s.fill > remaining || total > balance) {
            fits = false;
            break;
          }
          remainingEndpoint.set(key, remaining - s.fill);
          usedByEndpoint.set(key, total);
        }
        if (!fits) {
          quantity *= 1 - Number.EPSILON;
          continue;
        }
        const fills = proportional(buyers, quantity, quantityEpsilon);
        const remainingWallet = new Map<string, number>();
        const paidByWallet = new Map<string, number>();
        for (const b of fills) {
          const id = b.evidence.intent.id;
          const key = phase7BuyerActorCashKey(b.evidence.intent.actor, c.destinationCurrencyId);
          const payment = b.fill * quote;
          if (!Number.isFinite(payment) || (b.fill > 0 && quote > 0 && payment === 0)) {
            throw new Error("Phase-7 preview buyer cash lost numeric precision");
          }
          const balance = actorCash.get(key)!;
          const remaining = remainingWallet.get(key) ?? balance;
          const total = (paidByWallet.get(key) ?? 0) + payment;
          if (b.fill > buyerRemain.get(id)! || payment > buyerSpend.get(id)! ||
              payment > remaining || total > balance) {
            fits = false;
            break;
          }
          remainingWallet.set(key, remaining - payment);
          paidByWallet.set(key, total);
        }
        if (fits) {
          // The provisional proportional fills can fit while their concrete
          // bilateral decomposition exceeds an exact opening intent budget.
          // Trial only the current candidate on detached cumulative maps;
          // earlier ranked allocations and the regional cursor are unchanged.
          // Retry only this typed refusal, before recording any regional debit.
          try {
            recordConcreteLots(concreteLots(c.tradePlanId, proposedSellers, fills),
              quote, originalSeller, originalBuyer, originalSpend,
              new Map(allocatedSeller), new Map(allocatedBuyer), new Map(allocatedSpend),
               c, budgets, new Map(endpointDebits), new Map(walletDebits));
          } catch (error) {
            if (!(error instanceof Phase7ConcreteIntentBudgetError)) throw error;
            quantity *= 1 - Number.EPSILON;
            // Do not turn an exact authorization failure into a silent no-fill.
            if (quantity <= quantityEpsilon || quantity < minimumPreviewShipment ||
                attempt === 7) throw error;
            continue;
          }
          sellerFills = proposedSellers;
          buyerFills = fills;
          break;
        }
        quantity *= 1 - Number.EPSILON;
      }
      if (quantity <= quantityEpsilon || quantity < minimumPreviewShipment) {
        previewFeedback?.recordMatchedQuantity(c.tradePlanId, 0);
        continue;
      }
      if (!sellerFills || !buyerFills) throw new Error("Phase-7 preview cannot safely round actor debits");
      reservedBuyerCash = quantity * quote;
      if (!Number.isFinite(reservedBuyerCash) || (quote > 0 && reservedBuyerCash === 0)) {
        throw new Error("Phase-7 preview buyer cash lost numeric precision");
      }
    }
    sellerFills ??= proportional(sellers, quantity, quantityEpsilon);
    buyerFills ??= proportional(buyers, quantity, quantityEpsilon);
    // Stage every actor mutation in local copies. Nothing in canonical WorldState
    // or an external intent/budget Map changes on error.
    const nextEndpoints = new Map<string, number>();
    const nextCash = new Map<string, number>();
    const nextSeller = new Map<MarketIntentId, number>();
    const nextBuyer = new Map<MarketIntentId, number>();
    const nextSpend = new Map<MarketIntentId, number>();
    let stagedBuyerCash = 0;
    for (const s of sellerFills) {
      const id = s.evidence.intent.id;
      const key = phase7SellerEndpointKey(s.evidence.intent);
      nextSeller.set(id, consume(nextSeller.get(id) ?? sellerRemain.get(id)!, s.fill, quantityEpsilon, "seller intent"));
      nextEndpoints.set(key, consume(nextEndpoints.get(key) ?? endpoint.get(key)!, s.fill, quantityEpsilon, "seller physical endpoint"));
    }
    for (const b of buyerFills) {
      const id = b.evidence.intent.id;
      const key = phase7BuyerActorCashKey(b.evidence.intent.actor, c.destinationCurrencyId);
      const payment = b.fill * quote;
      if (!Number.isFinite(payment) || (b.fill > 0 && quote > 0 && payment === 0)) {
        throw new Error("Phase-7 buyer payment lost numeric precision");
      }
      nextBuyer.set(id, consume(nextBuyer.get(id) ?? buyerRemain.get(id)!, b.fill, quantityEpsilon, "buyer intent"));
      nextSpend.set(id, consume(nextSpend.get(id) ?? buyerSpend.get(id)!, payment, moneyEpsilon, "buyer intent spend"));
      nextCash.set(key, consume(nextCash.get(key) ?? actorCash.get(key)!, payment, moneyEpsilon, "buyer actor cash"));
      stagedBuyerCash += payment;
    }
    // Preserve the regional cash reservation through proportional splitting,
    // not merely the regional goods quantity.
    if (!Number.isFinite(stagedBuyerCash) ||
        Math.abs(stagedBuyerCash - reservedBuyerCash) > moneyEpsilon) {
      throw new Error("Phase-7 actor payments cannot reconcile accepted buyer cash reservation");
    }

    // Reconcile *observable* changes to unique owner balances, not merely
    // requested actor fills. Three individually legal ~0.3 debits from
    // 10_000_000 can cumulatively exceed the single 1e-9 tolerance.
    if (Math.abs(observableDebits(endpoint, nextEndpoints, "seller endpoint") - quantity) > quantityEpsilon ||
        Math.abs(observableDebits(actorCash, nextCash, "buyer wallet") -
          reservedBuyerCash) > moneyEpsilon) {
      throw new Error("Phase-7 observable actor debits cannot reconcile aggregate reservation");
    }

    const planned = concreteLots(c.tradePlanId, sellerFills, buyerFills);
    recordConcreteLots(planned, quote, originalSeller, originalBuyer, originalSpend,
      allocatedSeller, allocatedBuyer, allocatedSpend, c, budgets, endpointDebits, walletDebits);
    const totalLots = planned.reduce((acc, lot) => acc + lot.quantity, 0);
    if (!Number.isFinite(totalLots) || Math.abs(totalLots - quantity) > quantityEpsilon) {
      throw new Error("Phase-7 concrete lots cannot reconcile accepted reservation");
    }
    lots.push(...planned);
    for (const [k, v] of nextSeller) sellerRemain.set(k, v);
    for (const [k, v] of nextBuyer) buyerRemain.set(k, v);
    for (const [k, v] of nextSpend) buyerSpend.set(k, v);
    for (const [k, v] of nextEndpoints) endpoint.set(k, v);
    for (const [k, v] of nextCash) actorCash.set(k, v);
    totalReservedQuantity += quantity;
    totalReservedBuyerCash += reservedBuyerCash;
    exactReservedQuantity = exactAdd(exactReservedQuantity, exactFromNumber(quantity));
    exactReservedBuyerCash = exactAdd(exactReservedBuyerCash, exactFromNumber(reservedBuyerCash));
    previewFeedback?.recordMatchedQuantity(c.tradePlanId, quantity);
  }
  // Per-plan tolerated binary64 drift must not accumulate across plans.
  // Snapshot original physical owners (not intent IDs), including keys
  // shared by several accepted plans, to avoid double counting.
  if (!Number.isFinite(totalReservedQuantity) || !Number.isFinite(totalReservedBuyerCash) ||
      outsideDebitTolerance(exactObservableDebits(budgets.sellerExportableByEndpoint, endpoint, "seller endpoint"),
        exactReservedQuantity, quantityEpsilon) ||
      outsideDebitTolerance(exactObservableDebits(budgets.buyerCashByActorCurrency, actorCash, "buyer wallet"),
        exactReservedBuyerCash, moneyEpsilon)) {
    throw new Error("Phase-7 cumulative observable actor debits cannot reconcile reservations");
  }
  // An owner-level total alone cannot prove Phase-8 intent residuals: distinct
  // intents at one endpoint may have individually accumulated opposite drift.
  reconcileIntentDebits(originalSeller, sellerRemain, allocatedSeller, quantityEpsilon, "seller intent");
  reconcileIntentDebits(originalBuyer, buyerRemain, allocatedBuyer, quantityEpsilon, "buyer intent");
  reconcileIntentDebits(originalSpend, buyerSpend, allocatedSpend, moneyEpsilon, "buyer intent spend");
  reconcileConcreteOwnerDebits(budgets.sellerExportableByEndpoint, endpoint,
    endpointDebits, quantityEpsilon, "seller endpoint");
  reconcileConcreteOwnerDebits(budgets.buyerCashByActorCurrency, actorCash,
    walletDebits, moneyEpsilon, "buyer wallet");
  capturePrefix(ranked.length);
  return {
    lots,
    remainingSellerByIntent: sellerRemain,
    remainingBuyerByIntent: buyerRemain,
    remainingSellerByEndpoint: endpoint,
    remainingBuyerCashByActorCurrency: actorCash,
    remainingBuyerSpendByIntent: buyerSpend,
  };
}

/** Production matching never clips a reservation or relaxes reconciliation. */
export function matchPhase7ActorIntents(
  requests: readonly Phase7ActorMatchRequest[],
  budgets: Phase7ActorMatchBudgets,
  scoreEpsilon: number,
  quantityEpsilon: number,
  moneyEpsilon: number,
): Phase7ActorMatchResult {
  return matchActorIntents(requests, budgets, scoreEpsilon, quantityEpsilon, moneyEpsilon);
}

/**
 * Run the strict production matcher once and expose only explicitly requested
 * residual boundaries. A zero-fill finite plan still advances the boundary,
 * while multiple lots from one plan advance it only once. Excluded plans must
 * not be passed as actual requests. The caller must bind the returned order to
 * its authenticated finite candidate order before attributing desired demand.
 * This is diagnostic evidence; no regional reservation is resized.
 */
export function matchPhase7ActorIntentsWithPrefixes(
  requests: readonly Phase7ActorMatchRequest[],
  budgets: Phase7ActorMatchBudgets,
  scoreEpsilon: number,
  quantityEpsilon: number,
  moneyEpsilon: number,
  requestedPrefixes: ReadonlySet<number>,
): { readonly result: Phase7ActorMatchResult;
     readonly actualPlanOrder: readonly string[];
     readonly prefixes: ReadonlyMap<number, Phase7ActorMatchResult> } {
  const requested = new Set(requestedPrefixes);
  for (const length of requested) {
    if (!Number.isSafeInteger(length) || length < 0 || length > requests.length) {
      throw new Error("Phase-7 invalid actual actor prefix length");
    }
  }
  const snapshots = new Map<number, Phase7ActorMatchResult>();
  const order: string[] = [];
  const result = matchActorIntents(requests, budgets, scoreEpsilon, quantityEpsilon,
    moneyEpsilon, undefined, undefined, { requested, snapshots, order });
  return { result, actualPlanOrder: Object.freeze(order), prefixes: snapshots };
}

export interface Phase7PreFxActorDemandRequest extends Omit<Phase7ActorMatchRequest, "reservation"> {
  readonly desiredRegionalQuantity: number;
}

/**
 * Ordered, synchronous feedback for a detached joint regional/actor replay.
 * Both callbacks are invoked once per ranked plan (including domestic and
 * zero matches), resolve before matching and record after the staged match.
 * The caller must keep its regional bookkeeping ephemeral and discard it on
 * ANY error: final whole-call actor reconciliation can still refuse.
 * This is not a reservation or settlement API.
 */
export interface Phase7PreFxRegionalFeedback {
  readonly resolveRegionalCeiling: (tradePlanId: string, ownCeiling: number) => number;
  readonly recordMatchedQuantity: (tradePlanId: string, quantity: number) => void;
}

export interface Phase7PreFxActorDemandLot {
  readonly tradePlanId: string;
  readonly sellerIntentId: MarketIntentId;
  readonly buyerIntentId: MarketIntentId;
  readonly sourceCurrencyId: CurrencyId;
  readonly destinationCurrencyId: CurrencyId;
  readonly desiredQuantity: number;
}

/**
 * Intermediate counterfactual preview: upstream regional ceilings include
 * domestic competitors and are independent of FX rationing. Match all routes
 * against one actor residual ledger; expose foreign scalar evidence only.
 * No settlement authority, actor references or residual balances escape.
 * With feedback, a caller may reclaim unused regional capacity before the
 * next route. Without feedback, fixed ceilings retain their existing behavior.
 */
export function previewPhase7PreFxActorDemand(
  requests: readonly Phase7PreFxActorDemandRequest[],
  budgets: Phase7ActorMatchBudgets,
  scoreEpsilon: number,
  quantityEpsilon: number,
  moneyEpsilon: number,
  minimumShipment: number,
  feedback?: Phase7PreFxRegionalFeedback,
): readonly Phase7PreFxActorDemandLot[] {
  if (!Number.isFinite(minimumShipment) || minimumShipment <= 0) {
    throw new Error("Phase-7 preview requires positive finite minimum shipment");
  }
  // Internal synthetic ceilings use the matcher validation and allocation
  // machinery, but cannot be returned or consumed as dispatch reservations.
  const provisional: Phase7ActorMatchRequest[] = requests.map(({ desiredRegionalQuantity, ...request }) => ({
    ...request,
    reservation: {
      tradePlanId: request.candidate.tradePlanId,
      linkId: request.candidate.linkId,
      goodId: request.candidate.goodId,
      allocatedQuantity: desiredRegionalQuantity,
      buyerCashReservedDest: desiredRegionalQuantity * request.landedGrossUnitCostDest,
      cargoWeightReserved: 0,
      fxPoolOutputReservedSource: 0,
      refusal: null,
    },
  }));
  const result = matchActorIntents(provisional, budgets, scoreEpsilon, quantityEpsilon,
    moneyEpsilon, minimumShipment, feedback);
  const candidates = new Map(requests.map(r => [r.candidate.tradePlanId, r.candidate]));
  return Object.freeze(result.lots.flatMap(lot => {
    const candidate = candidates.get(lot.tradePlanId)!;
    if (candidate.sourceCurrencyId === candidate.destinationCurrencyId) return [];
    return [Object.freeze({
      tradePlanId: lot.tradePlanId,
      sellerIntentId: lot.sellerIntentId,
      buyerIntentId: lot.buyerIntentId,
      sourceCurrencyId: candidate.sourceCurrencyId,
      destinationCurrencyId: candidate.destinationCurrencyId,
      desiredQuantity: lot.quantity,
    })];
  }));
}
