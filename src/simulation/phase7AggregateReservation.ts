/**
 * M5 #670 — pure shared Phase-7 REGIONAL aggregate reservations.
 *
 * Candidate selection establishes independent upper bounds, but those bounds
 * cannot be added together: different routes compete for the same regional
 * export stock, import demand, buyer cash, link weight and FX pool output.
 *
 * Inputs are frozen, owner-supplied post-Phase-4 residual budgets and Phase-1
 * eligibility. This is not actor matching, shipment creation or settlement.
 * The remaining maps are the Phase-8 residual handoff; callers must still
 * allocate among actual buyers/sellers and commit atomically before claiming
 * economic stock has changed.
 */
import type { SimulationConfig } from "../config/simulationConfig";
import type { CurrencyId, GoodId, RegionId, TransportLinkId } from "../domain/id";
import {
  EXACT_ZERO, exactAdd, exactCompare, exactFromNumber, exactNegate, exactSubtract,
  type ExactStockAmount,
} from "../domain/exactStockAmount";
import { cargoCapacityUse, effectiveTransportLinkCapacity, hasUsableTransportCapacity } from "./transportCapacity";
import {
  rankWithEpsilonTies, previewPhase7RankedCandidatesBeforeFx,
  type Phase7EligibleTradeCandidate, type Phase7CandidateEvidence,
  type Phase7CandidateScorePolicy,
} from "./tradeCandidateSelection";
import type { WorldState } from "./worldState";
import { matchPhase7ActorIntentsWithPrefixes, previewPhase7PreFxActorDemand, type Phase7ActorMatchRequest, type Phase7ActorMatchBudgets,
  type Phase7PreFxActorDemandRequest, type Phase7PreFxActorDemandLot, type Phase7ActorMatchResult } from "./phase7IntentMatching";

export function phase7RegionGoodKey(region: RegionId, good: GoodId): string {
  return JSON.stringify([region, good]);
}

export function phase7RegionCashKey(region: RegionId, currency: CurrencyId): string {
  return JSON.stringify([region, currency]);
}

export function phase7FxOutputKey(pair: string, currency: CurrencyId): string {
  return JSON.stringify([pair, currency]);
}

/** All four budgets are ALREADY NET of earlier same-tick commitments. */
export interface Phase7AggregateBudgets {
  readonly exportableByOriginGood: ReadonlyMap<string, number>;
  readonly importDemandByDestinationGood: ReadonlyMap<string, number>;
  readonly buyerCashByDestinationCurrency: ReadonlyMap<string, number>;
  /** Spendable pool output after its operational floor and prior reservations. */
  readonly fxOutputByPairCurrency: ReadonlyMap<string, number>;
}

export interface Phase7AggregateReservationRequest {
  /** Output of selectPhase7TradeCandidates, not an unvetted opportunity. */
  readonly candidate: Phase7EligibleTradeCandidate;
  readonly cargoWeightPerUnit: number;
  /** Buyer total debit per unit, including transport, tariffs and FX spread. */
  readonly landedGrossUnitCostDest: number;
  /** Required only for cross-currency purchases; pair direction is explicit. */
  readonly fxPoolPairId?: string;
}

export type Phase7AggregateRefusal =
  | "LINK_NOT_ELIGIBLE"
  | "LINK_UNUSABLE"
  | "INSUFFICIENT_SHARED_RESIDUAL";

export interface Phase7AggregateReservation {
  readonly tradePlanId: string;
  readonly linkId: TransportLinkId;
  readonly goodId: GoodId;
  readonly allocatedQuantity: number;
  readonly cargoWeightReserved: number;
  readonly buyerCashReservedDest: number;
  readonly fxPoolOutputReservedSource: number;
  readonly refusal: Phase7AggregateRefusal | null;
}

export interface Phase7AggregateReservationResult {
  readonly reservations: readonly Phase7AggregateReservation[];
  /** Phase-8 must use these, not the pre-Phase-7 raw local offers/demand. */
  readonly remainingExportableByOriginGood: ReadonlyMap<string, number>;
  readonly remainingImportDemandByDestinationGood: ReadonlyMap<string, number>;
  readonly remainingBuyerCashByDestinationCurrency: ReadonlyMap<string, number>;
  readonly remainingFxOutputByPairCurrency: ReadonlyMap<string, number>;
  readonly remainingCargoWeightByLink: ReadonlyMap<TransportLinkId, number>;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function nonnegative(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(label + " must be non-negative and finite");
  }
}

function positive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(label + " must be positive and finite");
  }
}

function copyBudgets(budget: ReadonlyMap<string, number>): Map<string, number> {
  return new Map([...budget].sort(([a], [b]) => cmp(a, b)));
}

function requiredBudget(budgets: ReadonlyMap<string, number>, key: string, label: string): number {
  if (!budgets.has(key)) {
    throw new Error("missing explicit Phase-7 " + label + " budget for " + key);
  }
  const amount = budgets.get(key)!;
  nonnegative(amount, label);
  return amount;
}

function consume(budget: number, used: number, label: string, precisionTolerance: number): number {
  if (used === 0) return budget;
  positive(used, label + " use");
  if (used > budget) throw new Error(label + " reservation would overdraw shared budget");
  const next = budget - used;
  // An observable change is not necessarily the requested debit: IEEE-754
  // rounds 1e16 - 3 to a decrement of FOUR. Do not publish a residual
  // that consumes more (or less) than the allocation actually reserved.
  const observedUse = budget - next;
  if (next === budget || next < 0 || !Number.isFinite(next) ||
      !Number.isFinite(observedUse) ||
      Math.abs(observedUse - used) > precisionTolerance) {
    throw new Error(label + " reservation lost numeric precision");
  }
  return next;
}

/**
 * Exact dyadic sum of accepted allocations. Projecting the compensated sum
 * and opening-minus-closing to Number can hide tail drift after a large
 * earlier reservation. Keep both operands exact until the fixed absolute
 * tolerance comparison; the ephemeral planning budgets remain Numbers.
 */
type DebitSum = ExactStockAmount;

function recordDebit(totals: Map<string, DebitSum>, key: string, used: number): void {
  if (used === 0) return;
  totals.set(key, exactAdd(totals.get(key) ?? EXACT_ZERO, exactFromNumber(used)));
}

function validateCumulativeDebits(
  original: ReadonlyMap<string, number>,
  remaining: ReadonlyMap<string, number>,
  totals: ReadonlyMap<string, DebitSum>,
  label: string,
  tolerance: number,
): void {
  const epsilon = exactFromNumber(tolerance);
  const negativeEpsilon = exactNegate(epsilon);
  for (const [key, committed] of totals) {
    const opening = exactFromNumber(requiredBudget(original, key, label));
    const observed = exactSubtract(
      opening,
      exactFromNumber(requiredBudget(remaining, key, label)),
    );
    const error = exactSubtract(observed, committed);
    if (exactCompare(error, epsilon) > 0 || exactCompare(error, negativeEpsilon) < 0) {
      throw new Error(label + " cumulative reservation lost numeric precision");
    }
    // A tolerated reconciliation error never increases the finite budget.
    if (exactCompare(committed, opening) > 0) {
      throw new Error(label + " exact reservation exceeds opening budget");
    }
  }
}

/**
 * Reserves the SAME scored candidate order across all shared budgets. Never
 * reserves cargo capacity before checking money, goods, demand and FX: a
 * refused candidate must not take capacity away from the following one.
 */
/**
 * Earliest finite prefix containing all full-rank finite predecessors.
 * Finite candidates themselves observe their own ordinary reservation index.
 */
function actualAttemptPrefixes(
  fullRank: readonly Phase7EligibleTradeCandidate[],
  actualPlanOrder: readonly string[],
): Map<string, number> {
  const actualPositions = new Map(actualPlanOrder.map((id, i) => [id, i]));
  const prefixes = new Map<string, number>();
  let predecessorPrefix = 0;
  for (const candidate of fullRank) {
    const id = candidate.tradePlanId;
    const index = actualPositions.get(id);
    if (index === undefined) {
      prefixes.set(id, predecessorPrefix);
    } else {
      prefixes.set(id, index);
      predecessorPrefix = Math.max(predecessorPrefix, index + 1);
    }
  }
  return prefixes;
}

function* allocatePhase7AggregateTradesCursor(
  world: Pick<WorldState, "regions" | "transportLinks">,
  config: Pick<SimulationConfig, "numeric" | "trade">,
  requests: readonly Phase7AggregateReservationRequest[],
  budgets: Phase7AggregateBudgets,
  infrastructureFactors: ReadonlyMap<TransportLinkId, number>,
  phase1EligibleDirectedLinks: ReadonlySet<TransportLinkId>,
  beforeFxRationing: boolean,
  actorQuantityCeilings?: ReadonlyMap<string, number>,
  joint = false,
  attemptTrace?: {
    readonly fxLimitedOwnQuantityByPlan: ReadonlyMap<string, number>;
    readonly attempts: Phase7RegionalFxAttempt[];
    readonly actualPlanOrder: string[];
    hasRankConflict: boolean;
  },
): Generator<{ tradePlanId: string; quantity: number }, Phase7AggregateReservationResult, number> {
  if (!budgets || !infrastructureFactors || !phase1EligibleDirectedLinks) {
    throw new Error("Phase-7 requires explicit shared budgets, infrastructure and frozen Phase-1 eligibility");
  }
  const scoreEpsilon = config.numeric.rateEpsilon;
  const quantityEpsilon = config.numeric.quantityEpsilon;
  const moneyEpsilon = config.numeric.moneyEpsilon;
  const minimumShipment = config.trade.shipmentMinimumQuantity;
  if (scoreEpsilon === undefined || quantityEpsilon === undefined ||
      moneyEpsilon === undefined || minimumShipment === undefined) {
    throw new Error("Phase-7 requires resolved score, quantity and shipment minimum thresholds");
  }
  positive(scoreEpsilon, "rateEpsilon");
  nonnegative(quantityEpsilon, "quantityEpsilon");
  nonnegative(moneyEpsilon, "moneyEpsilon");
  positive(minimumShipment, "shipmentMinimumQuantity");

  const remainingStock = copyBudgets(budgets.exportableByOriginGood);
  const remainingDemand = copyBudgets(budgets.importDemandByDestinationGood);
  const remainingCash = copyBudgets(budgets.buyerCashByDestinationCurrency);
  const remainingFx = copyBudgets(budgets.fxOutputByPairCurrency);
  const links = new Map<TransportLinkId, number>();
  const linkUsable = new Map<TransportLinkId, boolean>();
  const seen = new Set<string>();
  // A scored aggregate candidate is unique per directed link and good.
  // Different plan IDs cannot replay one route/good's legal or policy cap.
  const seenDirectedLinkGoods = new Set<string>();
  const prepared = requests.map((request) => {
    const c = request.candidate;
    if (!c || typeof c.tradePlanId !== "string" || !c.tradePlanId.trim() || seen.has(c.tradePlanId)) {
      throw new Error("Phase-7 aggregate planId must be unique and nonempty");
    }
    seen.add(c.tradePlanId);
    if (typeof c.goodId !== "string" || !c.goodId || !Number.isFinite(c.score)) {
      throw new Error("Phase-7 aggregate candidate good/score is invalid");
    }
    const directedLinkGood = JSON.stringify([c.linkId, c.goodId]);
    if (seenDirectedLinkGoods.has(directedLinkGood)) {
      throw new Error("duplicate aggregate Phase-7 candidate for directed link and good");
    }
    seenDirectedLinkGoods.add(directedLinkGood);
    positive(c.maximumOwnQuantity, "maximumOwnQuantity");
    if (attemptTrace !== undefined) {
      const actualOwn = requiredBudget(attemptTrace.fxLimitedOwnQuantityByPlan,
        c.tradePlanId, "FX-limited own quantity");
      if (actualOwn > c.maximumOwnQuantity ||
          (c.sourceCurrencyId === c.destinationCurrencyId && actualOwn !== c.maximumOwnQuantity)) {
        throw new Error("Phase-7 attempt own bound contradicts eligible candidate");
      }
    }
    positive(request.cargoWeightPerUnit, "cargoWeightPerUnit");
    nonnegative(request.landedGrossUnitCostDest, "landedGrossUnitCostDest");
    const link = world.transportLinks.get(c.linkId);
    const origin = world.regions.get(c.originRegionId);
    const destination = world.regions.get(c.destinationRegionId);
    if (!link || !origin || !destination ||
        link.fromRegionId !== c.originRegionId || link.toRegionId !== c.destinationRegionId ||
        origin.settlementCurrencyId !== c.sourceCurrencyId ||
        destination.settlementCurrencyId !== c.destinationCurrencyId) {
      throw new Error("Phase-7 aggregate candidate has stale region, currency or directed link");
    }
    if (!infrastructureFactors.has(c.linkId)) {
      throw new Error("Phase-7 aggregate missing infrastructure factor");
    }
    if (!links.has(c.linkId)) {
      const factor = infrastructureFactors.get(c.linkId)!;
      links.set(c.linkId, effectiveTransportLinkCapacity(link, factor));
      linkUsable.set(c.linkId, hasUsableTransportCapacity(link, config, factor));
    }

    const stockKey = phase7RegionGoodKey(c.originRegionId, c.goodId);
    const demandKey = phase7RegionGoodKey(c.destinationRegionId, c.goodId);
    const cashKey = phase7RegionCashKey(c.destinationRegionId, c.destinationCurrencyId);
    requiredBudget(remainingStock, stockKey, "export stock");
    requiredBudget(remainingDemand, demandKey, "import demand");
    requiredBudget(remainingCash, cashKey, "buyer cash");

    let fxKey: string | null = null;
    if (c.sourceCurrencyId !== c.destinationCurrencyId) {
      if (!request.fxPoolPairId || !String(request.fxPoolPairId).trim()) {
        throw new Error("cross-currency trade requires an explicit FX pair");
      }
      positive(c.sourceSellerNetUnitPrice, "cross-currency seller invoice per unit");
      fxKey = phase7FxOutputKey(request.fxPoolPairId, c.sourceCurrencyId);
      requiredBudget(remainingFx, fxKey, "FX pool output");
      if (beforeFxRationing) fxKey = null;
    } else if (request.fxPoolPairId !== undefined) {
      throw new Error("same-currency trade must not reserve an FX pool");
    }
    return { request, stockKey, demandKey, cashKey, fxKey };
  });

  const byId = new Map(prepared.map((item) => [item.request.candidate.tradePlanId, item]));
  // Frozen initial budgets are witnesses for whole-call conservation. These are
  // independent copies, never the caller-owned maps or WorldState.
  const initialStock = new Map(remainingStock);
  const initialDemand = new Map(remainingDemand);
  const initialCash = new Map(remainingCash);
  const initialFx = new Map(remainingFx);
  const initialLinks = new Map(links);
  const stockDebits = new Map<string, DebitSum>();
  const demandDebits = new Map<string, DebitSum>();
  const cashDebits = new Map<string, DebitSum>();
  const linkDebits = new Map<string, DebitSum>();
  const fxDebits = new Map<string, DebitSum>();
  const reservations: Phase7AggregateReservation[] = [];
  const candidates = requests.map(request => request.candidate);
  const fullRank = rankWithEpsilonTies(candidates, scoreEpsilon);
  let ordered = fullRank;
  if (attemptTrace !== undefined) {
    // An FX-only excluded route must never become an epsilon-band anchor
    // for the production allocation. Preserve the rank of the candidates
    // that pass the ordinary finite own-quantity eligibility gate.
    const isActual = (candidate: Phase7EligibleTradeCandidate): boolean => {
      const bound = attemptTrace.fxLimitedOwnQuantityByPlan.get(candidate.tradePlanId)!;
      return bound > quantityEpsilon && bound >= minimumShipment;
    };
    const actualRank = rankWithEpsilonTies(candidates.filter(isActual), scoreEpsilon);
    attemptTrace.actualPlanOrder.push(...actualRank.map(candidate => candidate.tradePlanId));
    attemptTrace.hasRankConflict = fullRank.filter(isActual).some((candidate, i) =>
      candidate.tradePlanId !== actualRank[i]!.tradePlanId);
    // HANDOFF-REPAIR-M5-006: bucket excluded attempts at the earliest
    // actual prefix containing all their full-rank finite predecessors.
    // The full-rank traversal preserves order within a shared prefix.
    const prefixes = actualAttemptPrefixes(fullRank, attemptTrace.actualPlanOrder);
    const excludedByPrefix: Phase7EligibleTradeCandidate[][] =
      Array.from({ length: actualRank.length + 1 }, () => []);
    for (const candidate of fullRank) {
      if (!isActual(candidate)) excludedByPrefix[prefixes.get(candidate.tradePlanId)!]!.push(candidate);
    }
    ordered = [];
    for (const [index, candidate] of actualRank.entries()) {
      for (const excluded of excludedByPrefix[index]!) ordered.push(excluded);
      ordered.push(candidate);
    }
    for (const excluded of excludedByPrefix[actualRank.length]!) ordered.push(excluded);
  }
  let actualPrefixLength = 0;
  for (const candidate of ordered) {
    const item = byId.get(candidate.tradePlanId)!;
    const linkId = candidate.linkId;
    const stock = remainingStock.get(item.stockKey)!;
    const demand = remainingDemand.get(item.demandKey)!;
    const cash = remainingCash.get(item.cashKey)!;
    const capacity = links.get(linkId)!;
    const fx = item.fxKey === null ? Number.POSITIVE_INFINITY : remainingFx.get(item.fxKey)!;
    const weight = item.request.cargoWeightPerUnit;
    const unitCost = item.request.landedGrossUnitCostDest;
    const sourceInvoicePerUnit = item.fxKey === null ? 0 : candidate.sourceSellerNetUnitPrice;
    const authorized = phase1EligibleDirectedLinks.has(linkId);
    const usable = linkUsable.get(linkId)!;
    let quantity = 0;
    let cargoUse = 0;
    let cashUse = 0;
    let fxUse = 0;
    let refusal: Phase7AggregateRefusal | null = !authorized ? "LINK_NOT_ELIGIBLE"
      : !usable ? "LINK_UNUSABLE" : null;

    if (refusal === null) {
      const ownQuantity = attemptTrace === undefined ? candidate.maximumOwnQuantity
        : attemptTrace.fxLimitedOwnQuantityByPlan.get(candidate.tradePlanId)!;
      if (attemptTrace !== undefined && item.fxKey !== null) {
        const desired = Math.min(
          candidate.maximumOwnQuantity, stock, demand, capacity / weight,
          unitCost > 0 ? cash / unitCost : Number.POSITIVE_INFINITY,
        );
        nonnegative(desired, "Phase-7 pre-FX regional attempt");
        if (desired > quantityEpsilon && desired >= minimumShipment) {
          attemptTrace.attempts.push(Object.freeze({
            tradePlanId: candidate.tradePlanId,
            sourceCurrencyId: candidate.sourceCurrencyId,
            destinationCurrencyId: candidate.destinationCurrencyId,
            desiredRegionalQuantity: desired,
            actualPrefixLength,
          }));
        }
      }
      quantity = Math.min(
        ownQuantity, stock, demand, capacity / weight,
        actorQuantityCeilings?.get(candidate.tradePlanId) ?? Number.POSITIVE_INFINITY,
        unitCost > 0 ? cash / unitCost : Number.POSITIVE_INFINITY,
        sourceInvoicePerUnit > 0 ? fx / sourceInvoicePerUnit : Number.POSITIVE_INFINITY,
      );
      if (!Number.isFinite(quantity) || quantity < 0) {
        throw new Error("Phase-7 aggregate allocated quantity must be finite and non-negative");
      }
      if (quantity <= quantityEpsilon || quantity < minimumShipment) {
        refusal = "INSUFFICIENT_SHARED_RESIDUAL";
        quantity = 0;
      } else {
        let fits = false;
        for (let attempt = 0; attempt < 8; attempt++) {
          cargoUse = cargoCapacityUse(quantity, weight);
          cashUse = quantity * unitCost;
          fxUse = quantity * sourceInvoicePerUnit;
          // Even finite, strictly positive unit costs can underflow to zero
          // when multiplied by a legitimate shipment quantity. Never grant
          // a positive shipment free cargo, FX output or payable cash.
          if (cargoUse === 0 || (unitCost > 0 && cashUse === 0) ||
              (item.fxKey !== null && fxUse === 0)) {
            throw new Error("Phase-7 aggregate required positive resource use lost numeric precision");
          }
          if (Number.isFinite(cashUse) && Number.isFinite(fxUse) &&
              cargoUse <= capacity && cashUse <= cash && fxUse <= fx) {
            fits = true;
            break;
          }
          quantity *= 1 - Number.EPSILON;
        }
        if (!fits) throw new Error("Phase-7 aggregate cannot safely round a shared reservation");
        if (quantity <= quantityEpsilon || quantity < minimumShipment) {
          refusal = "INSUFFICIENT_SHARED_RESIDUAL";
          quantity = cargoUse = cashUse = fxUse = 0;
        }
      }
    }
    if (joint) {
      const ceiling = quantity;
      quantity = yield { tradePlanId: candidate.tradePlanId, quantity: ceiling };
      nonnegative(quantity, "Phase-7 joint matched quantity");
      if (quantity > ceiling || (quantity > 0 &&
          (quantity <= quantityEpsilon || quantity < minimumShipment))) {
        throw new Error("Phase-7 joint matched quantity exceeds regional ceiling or violates minimum");
      }
      cargoUse = quantity === 0 ? 0 : cargoCapacityUse(quantity, weight);
      cashUse = quantity * unitCost;
      fxUse = quantity * sourceInvoicePerUnit;
      if (quantity > 0 && (cargoUse === 0 || (unitCost > 0 && cashUse === 0) ||
          cargoUse > capacity || cashUse > cash ||
          (item.fxKey !== null && (fxUse === 0 || !Number.isFinite(fxUse) || fxUse > fx)) ||
          !Number.isFinite(cashUse))) {
        throw new Error("Phase-7 joint matched quantity cannot safely debit regional resources");
      }
      if (quantity === 0 && refusal === null) refusal = "INSUFFICIENT_SHARED_RESIDUAL";
    }
    if (quantity > 0) {
      // Commit only to LOCAL ephemeral maps after every leg is proven.
      const afterStock = consume(stock, quantity, "export stock", quantityEpsilon);
      const afterDemand = consume(demand, quantity, "import demand", quantityEpsilon);
      const afterCash = consume(cash, cashUse, "buyer cash", moneyEpsilon);
      const afterLink = consume(capacity, cargoUse, "cargo weight", quantityEpsilon);
      const afterFx = item.fxKey === null ? null : consume(fx, fxUse, "FX pool output", moneyEpsilon);
      remainingStock.set(item.stockKey, afterStock);
      remainingDemand.set(item.demandKey, afterDemand);
      remainingCash.set(item.cashKey, afterCash);
      links.set(linkId, afterLink);
      if (item.fxKey !== null) remainingFx.set(item.fxKey, afterFx!);
      recordDebit(stockDebits, item.stockKey, quantity);
      recordDebit(demandDebits, item.demandKey, quantity);
      recordDebit(cashDebits, item.cashKey, cashUse);
      recordDebit(linkDebits, linkId, cargoUse);
      if (item.fxKey !== null) recordDebit(fxDebits, item.fxKey, fxUse);
    }
    reservations.push({
      tradePlanId: candidate.tradePlanId,
      linkId,
      goodId: candidate.goodId,
      allocatedQuantity: quantity,
      cargoWeightReserved: cargoUse,
      buyerCashReservedDest: cashUse,
      fxPoolOutputReservedSource: fxUse,
      refusal,
    });
    if (attemptTrace !== undefined &&
        attemptTrace.actualPlanOrder[actualPrefixLength] === candidate.tradePlanId) {
      actualPrefixLength++;
    }
  }

  // An individually acceptable binary64 subtraction can still accumulate
  // beyond ONE absolute epsilon: e.g. two 0.3 debits from 10_000_000 each
  // deviate < 1e-9, while their combined observed debit deviates > 1e-9.
  // Fail closed before publishing any provisional Phase-8 residuals.
  validateCumulativeDebits(initialStock, remainingStock, stockDebits, "export stock", quantityEpsilon);
  validateCumulativeDebits(initialDemand, remainingDemand, demandDebits, "import demand", quantityEpsilon);
  validateCumulativeDebits(initialCash, remainingCash, cashDebits, "buyer cash", moneyEpsilon);
  validateCumulativeDebits(initialLinks, links, linkDebits, "cargo weight", quantityEpsilon);
  validateCumulativeDebits(initialFx, remainingFx, fxDebits, "FX pool output", moneyEpsilon);

  return {
    reservations,
    remainingExportableByOriginGood: remainingStock,
    remainingImportDemandByDestinationGood: remainingDemand,
    remainingBuyerCashByDestinationCurrency: remainingCash,
    remainingFxOutputByPairCurrency: remainingFx,
    remainingCargoWeightByLink: new Map([...links].sort(([a], [b]) => cmp(a, b))),
  };
}

// Ordinary reservation and fixed-ceiling preview never suspend the cursor.
function allocatePhase7AggregateTrades(
  ...args: Parameters<typeof allocatePhase7AggregateTradesCursor>
): Phase7AggregateReservationResult {
  const step = allocatePhase7AggregateTradesCursor(...args).next();
  if (!step.done) throw new Error("unexpected suspended Phase-7 regional allocation");
  return step.value;
}

/** Production reservations always enforce finite FX output. */
export function reservePhase7AggregateTrades(
  world: Pick<WorldState, "regions" | "transportLinks">,
  config: Pick<SimulationConfig, "numeric" | "trade">,
  requests: readonly Phase7AggregateReservationRequest[],
  budgets: Phase7AggregateBudgets,
  infrastructureFactors: ReadonlyMap<TransportLinkId, number>,
  phase1EligibleDirectedLinks: ReadonlySet<TransportLinkId>,
): Phase7AggregateReservationResult {
  return allocatePhase7AggregateTrades(world, config, requests, budgets,
    infrastructureFactors, phase1EligibleDirectedLinks, false);
}

/** Pre-FX regional ceiling observed before the actual candidate debit.
 * This is not actor-lot demand, a reservation, or currency-valued evidence.
 */
export interface Phase7RegionalFxAttempt {
  readonly tradePlanId: string;
  readonly sourceCurrencyId: CurrencyId;
  readonly destinationCurrencyId: CurrencyId;
  readonly desiredRegionalQuantity: number;
  /** Number of finite-ranked plans processed before this attempt (not a fill count). */
  readonly actualPrefixLength: number;
}

/**
 * Opt-in regional allocation seam for ordered desired-flow attribution.
 * Requests carry pre-FX eligible own bounds; the separately supplied actual
 * own bounds retain the finite FX cap (zero is allowed). The original
 * cursor performs the actual debits and records eligible regional ceilings
 * immediately before each debit. No unlimited allocation is replayed.
 * This is deliberately not yet the live actor/FX-close integration: the
 * caller must supply canonical eligible requests and size actual actor lots.
 */
export function reservePhase7AggregateTradesWithAttempts(
  world: Pick<WorldState, "regions" | "transportLinks">,
  config: Pick<SimulationConfig, "numeric" | "trade">,
  requests: readonly Phase7AggregateReservationRequest[],
  budgets: Phase7AggregateBudgets,
  infrastructureFactors: ReadonlyMap<TransportLinkId, number>,
  phase1EligibleDirectedLinks: ReadonlySet<TransportLinkId>,
  fxLimitedOwnQuantityByPlan: ReadonlyMap<string, number>,
  actorSizing?: { readonly actorsByPlan: ReadonlyMap<string, Phase7JointActorInputs>;
    readonly budgets: Phase7ActorMatchBudgets },
  concreteQuantityCeilings?: ReadonlyMap<string, number>,
): { readonly aggregate: Phase7AggregateReservationResult;
     readonly attempts: readonly Phase7RegionalFxAttempt[];
     readonly actualPlanOrder: readonly string[];
     readonly hasRankConflict: boolean } {
  const ids = new Set(requests.map(request => request.candidate.tradePlanId));
  for (const id of fxLimitedOwnQuantityByPlan.keys()) {
    if (!ids.has(id)) throw new Error("Phase-7 attempt bound for unknown plan");
  }
  // Quotation retries are distinct from FX-only eligibility. Keep the
  // original pre-FX bound for demand and the original finite bound for rank.
  // Only actual reservation sizing consumes the final concrete ceiling.
  const concrete = new Map(concreteQuantityCeilings);
  for (const [id, ceiling] of concrete) {
    const finite = fxLimitedOwnQuantityByPlan.get(id);
    if (!ids.has(id) || finite === undefined || !Number.isFinite(ceiling) ||
        ceiling <= config.numeric.quantityEpsilon! ||
        ceiling < config.trade.shipmentMinimumQuantity! || ceiling > finite) {
      throw new Error("Phase-7 invalid actual attempt concrete quantity ceiling");
    }
  }
  const attempts: Phase7RegionalFxAttempt[] = [];
  const trace = { fxLimitedOwnQuantityByPlan: new Map(fxLimitedOwnQuantityByPlan),
    attempts, actualPlanOrder: [] as string[], hasRankConflict: false };
  let aggregate: Phase7AggregateReservationResult;
  if (actorSizing === undefined) {
    aggregate = allocatePhase7AggregateTrades(world, config, requests, budgets,
      infrastructureFactors, phase1EligibleDirectedLinks, false, concrete, false, trace);
  } else {
    // The regional cursor owns final finite reservations. Size each finite
    // candidate with the same actor allocator before committing its regional
    // debit; trace-only FX exclusions must never consume actor resources.
    for (const id of actorSizing.actorsByPlan.keys()) {
      if (!ids.has(id)) throw new Error("Phase-7 joint actor inputs for unknown plan");
    }
    const cursor = allocatePhase7AggregateTradesCursor(world, config, requests, budgets,
      infrastructureFactors, phase1EligibleDirectedLinks, false, concrete, true, trace);
    let step = cursor.next();
    const actualIds = new Set(trace.actualPlanOrder);
    const skipExcluded = (): void => {
      while (!step.done && !actualIds.has(step.value.tradePlanId)) {
        if (step.value.quantity !== 0) {
          throw new Error("Phase-7 excluded attempt has a finite regional ceiling");
        }
        step = cursor.next(0);
      }
    };
    skipExcluded();
    const actorRequests = requests.filter(r => actualIds.has(r.candidate.tradePlanId)).map(r => {
      const id = r.candidate.tradePlanId;
      const actors = actorSizing.actorsByPlan.get(id);
      if (!actors) throw new Error("missing Phase-7 finite actor inputs for " + id);
      return { candidate: r.candidate, sellers: actors.sellers, buyers: actors.buyers,
        landedGrossUnitCostDest: r.landedGrossUnitCostDest,
        desiredRegionalQuantity: concrete.get(id) ?? trace.fxLimitedOwnQuantityByPlan.get(id)! };
    });
    previewPhase7PreFxActorDemand(actorRequests, actorSizing.budgets,
      config.numeric.rateEpsilon!, config.numeric.quantityEpsilon!,
      config.numeric.moneyEpsilon!, config.trade.shipmentMinimumQuantity!, {
        resolveRegionalCeiling(id, ownCeiling) {
          if (step.done || step.value.tradePlanId !== id || step.value.quantity > ownCeiling) {
            throw new Error("Phase-7 finite joint regional and actor rank mismatch");
          }
          return step.value.quantity;
        },
        recordMatchedQuantity(id, quantity) {
          if (step.done || step.value.tradePlanId !== id) {
            throw new Error("Phase-7 finite joint regional and actor record mismatch");
          }
          step = cursor.next(quantity);
          skipExcluded();
        },
      });
    if (!step.done) throw new Error("Phase-7 finite joint allocation did not finish");
    aggregate = step.value;
  }
  // Expose the finite production order independently of trace-only insertion.
  // Rank disagreement is diagnostic; the canonical prefix rule resolves placement.
  return { aggregate, attempts: Object.freeze(attempts),
    actualPlanOrder: Object.freeze(trace.actualPlanOrder),
    hasRankConflict: trace.hasRankConflict };
}

export interface Phase7PreFxRegionalDemand {
  readonly tradePlanId: string;
  readonly sourceCurrencyId: CurrencyId;
  readonly destinationCurrencyId: CurrencyId;
  readonly desiredRegionalQuantity: number;
}

/**
 * Counterfactual regional allocation before FX rationing. Domestic candidates
 * participate in the same ranked competition. Only desired cross-currency
 * quantities escape this diagnostic: no reservation, residual, or settlement
 * authority. Optional actor ceilings must be independently established from
 * the same frozen evidence and cover every ranked route, including domestic
 * routes. Apply them before debiting shared regional resources, not by
 * reranking or clipping the output. Independent ceilings do not prove shared
 * actor feasibility; joint actor residual matching remains a separate step.
 */
export function previewPhase7PreFxRegionalDemand(
  world: Pick<WorldState, "regions" | "transportLinks">,
  config: Pick<SimulationConfig, "numeric" | "trade">,
  evidence: readonly Phase7CandidateEvidence[],
  budgets: Phase7AggregateBudgets,
  infrastructureFactors: ReadonlyMap<TransportLinkId, number>,
  phase1EligibleDirectedLinks: ReadonlySet<TransportLinkId>,
  policy: Phase7CandidateScorePolicy,
  fxPairIdByTradePlanId: ReadonlyMap<string, string>,
  actorQuantityCeilings?: ReadonlyMap<string, number>,
): readonly Phase7PreFxRegionalDemand[] {
  const ranked = previewPhase7RankedCandidatesBeforeFx(world, config, evidence,
    infrastructureFactors, phase1EligibleDirectedLinks, policy);
  const ceilings = actorQuantityCeilings === undefined ? undefined : new Map(actorQuantityCeilings);
  if (ceilings !== undefined) {
    const rankedIds = new Set(ranked.map(candidate => candidate.tradePlanId));
    for (const [planId, ceiling] of ceilings) {
      if (!rankedIds.has(planId)) throw new Error("Phase-7 actor ceiling for unranked plan " + planId);
      nonnegative(ceiling, "Phase-7 actor quantity ceiling");
    }
    for (const planId of rankedIds) {
      if (!ceilings.has(planId)) throw new Error("missing explicit Phase-7 actor ceiling for " + planId);
    }
  }
  const requests = preFxAggregateRequests(ranked, evidence, fxPairIdByTradePlanId);
  const result = allocatePhase7AggregateTrades(world, config, requests, budgets,
    infrastructureFactors, phase1EligibleDirectedLinks, true, ceilings);
  const byId = new Map(ranked.map(candidate => [candidate.tradePlanId, candidate]));
  return Object.freeze(result.reservations.flatMap(reservation => {
    const candidate = byId.get(reservation.tradePlanId)!;
    if (candidate.sourceCurrencyId === candidate.destinationCurrencyId ||
        reservation.allocatedQuantity === 0) return [];
    return [Object.freeze({
      tradePlanId: reservation.tradePlanId,
      sourceCurrencyId: candidate.sourceCurrencyId,
      destinationCurrencyId: candidate.destinationCurrencyId,
      desiredRegionalQuantity: reservation.allocatedQuantity,
    })];
  }));
}

function preFxAggregateRequests(
  ranked: ReturnType<typeof previewPhase7RankedCandidatesBeforeFx>,
  evidence: readonly Phase7CandidateEvidence[],
  fxPairIdByTradePlanId: ReadonlyMap<string, string>,
): Phase7AggregateReservationRequest[] {
  const originals = new Map(evidence.map(entry => [entry.planId, entry]));
  return ranked.map(
    ({ desiredOwnQuantity, ...candidate }) => {
      const original = originals.get(candidate.tradePlanId)!;
      const pair = fxPairIdByTradePlanId.get(candidate.tradePlanId);
      return {
        candidate: { ...candidate, maximumOwnQuantity: desiredOwnQuantity },
        cargoWeightPerUnit: original.cargoWeightPerUnit,
        landedGrossUnitCostDest: original.landedGrossUnitCostDest,
        ...(pair !== undefined ? { fxPoolPairId: pair } : {}),
      };
    },
  );
}

/** Actor inputs are owner-verified residual intents, keyed by the ranked plan. */
export type Phase7JointActorInputs = Pick<Phase7PreFxActorDemandRequest, "sellers" | "buyers">;

/**
 * Detached, single ordered regional/actor allocation before FX rationing.
 * Regional and actor cursors share the same canonical candidate ranking.
 * No external callback, residual balance or settlement authority escapes;
 * both allocators must finish their whole-call reconciliation before return.
 */
export function previewPhase7JointPreFxActorDemand(
  world: Pick<WorldState, "regions" | "transportLinks">,
  config: Pick<SimulationConfig, "numeric" | "trade">,
  evidence: readonly Phase7CandidateEvidence[],
  regionalBudgets: Phase7AggregateBudgets,
  infrastructureFactors: ReadonlyMap<TransportLinkId, number>,
  phase1EligibleDirectedLinks: ReadonlySet<TransportLinkId>,
  policy: Phase7CandidateScorePolicy,
  fxPairIdByTradePlanId: ReadonlyMap<string, string>,
  actorsByPlan: ReadonlyMap<string, Phase7JointActorInputs>,
  actorBudgets: Phase7ActorMatchBudgets,
): readonly Phase7PreFxActorDemandLot[] {
  const ranked = previewPhase7RankedCandidatesBeforeFx(world, config, evidence,
    infrastructureFactors, phase1EligibleDirectedLinks, policy);
  const requests = preFxAggregateRequests(ranked, evidence, fxPairIdByTradePlanId);
  const ids = new Set(requests.map(r => r.candidate.tradePlanId));
  for (const id of actorsByPlan.keys()) {
    if (!ids.has(id)) throw new Error("Phase-7 joint actor inputs for unranked plan " + id);
  }
  const actorRequests = requests.map(r => {
    const actors = actorsByPlan.get(r.candidate.tradePlanId);
    if (!actors) throw new Error("missing Phase-7 joint actor inputs for " + r.candidate.tradePlanId);
    return { candidate: r.candidate, sellers: actors.sellers, buyers: actors.buyers,
      landedGrossUnitCostDest: r.landedGrossUnitCostDest,
      desiredRegionalQuantity: r.candidate.maximumOwnQuantity };
  });
  const cursor = allocatePhase7AggregateTradesCursor(world, config, requests,
    regionalBudgets, infrastructureFactors, phase1EligibleDirectedLinks, true, undefined, true);
  let step = cursor.next();
  const lots = previewPhase7PreFxActorDemand(actorRequests, actorBudgets,
    config.numeric.rateEpsilon!, config.numeric.quantityEpsilon!,
    config.numeric.moneyEpsilon!, config.trade.shipmentMinimumQuantity!, {
      resolveRegionalCeiling(id, ownCeiling) {
        if (step.done || step.value.tradePlanId !== id || step.value.quantity > ownCeiling) {
          throw new Error("Phase-7 joint regional and actor rank mismatch");
        }
        return step.value.quantity;
      },
      recordMatchedQuantity(id, quantity) {
        if (step.done || step.value.tradePlanId !== id) {
          throw new Error("Phase-7 joint regional and actor record mismatch");
        }
        step = cursor.next(quantity);
      },
    });
  if (!step.done) throw new Error("Phase-7 joint regional replay did not finish");
  return lots;
}


/**
 * Preview a SINGLE eligible foreign attempt against the actor residuals of
 * the actual preceding match prefix, not a counterfactual unlimited-FX run.
 * The orchestration layer must establish the order, regional ceiling and
 * prefix from its own authenticated matcher. This helper neither selects
 * that order nor grants settlement authority.
 *
 * Intents absent from the prefix have not participated in earlier matches;
 * keep their opening intent residuals, but always use the prefix's shared
 * endpoint and wallet budgets (including aliases of those untouched intents).
 */
export function previewPhase7ActorDemandAfterActualPrefix(
  request: Phase7PreFxActorDemandRequest,
  prefix: Phase7ActorMatchResult,
  config: Pick<SimulationConfig, "numeric" | "trade">,
): readonly Phase7PreFxActorDemandLot[] {
  const { rateEpsilon, quantityEpsilon, moneyEpsilon } = config.numeric;
  const minimum = config.trade.shipmentMinimumQuantity;
  if (rateEpsilon === undefined || quantityEpsilon === undefined ||
      moneyEpsilon === undefined || minimum === undefined) {
    throw new Error("Phase-7 actual-prefix preview requires resolved tolerances");
  }
  function remaining(opening: number, observed: number | undefined): number {
    nonnegative(opening, "Phase-7 actual-prefix opening intent residual");
    const amount = observed ?? opening;
    nonnegative(amount, "Phase-7 actual-prefix intent residual");
    if (amount > opening) throw new Error("Phase-7 actual-prefix intent residual increased");
    return amount;
  }
  return previewPhase7PreFxActorDemand([{
    ...request,
    sellers: request.sellers.map(entry => ({
      ...entry,
      residualQuantity: remaining(entry.residualQuantity,
        prefix.remainingSellerByIntent.get(entry.intent.id)),
    })),
    buyers: request.buyers.map(entry => {
      if (entry.remainingBuyerSpend === undefined) {
        throw new Error("Phase-7 actual-prefix preview missing opening buyer spend");
      }
      return {
        ...entry,
        residualQuantity: remaining(entry.residualQuantity,
          prefix.remainingBuyerByIntent.get(entry.intent.id)),
        remainingBuyerSpend: remaining(entry.remainingBuyerSpend,
          prefix.remainingBuyerSpendByIntent.get(entry.intent.id)),
      };
    }),
  }], {
    sellerExportableByEndpoint: prefix.remainingSellerByEndpoint,
    buyerCashByActorCurrency: prefix.remainingBuyerCashByActorCurrency,
  }, rateEpsilon, quantityEpsilon, moneyEpsilon, minimum);
}


/**
 * Bind regional attempts to strict finite reservations and actor prefixes.
 * Both sides must describe the same actual plan order and reservation values.
 * Validate the canonical prefix for every attempt, including rank inversions.
 * No attempt may debit stock, grant settlement authority, or become a duplicate request.
 */
export function previewPhase7ActorDemandFromActualAttempts(
  trace: ReturnType<typeof reservePhase7AggregateTradesWithAttempts>,
  actual: readonly Phase7ActorMatchRequest[],
  preFx: readonly Phase7PreFxActorDemandRequest[],
  budgets: Phase7ActorMatchBudgets,
  config: Pick<SimulationConfig, "numeric" | "trade">,
): readonly Phase7PreFxActorDemandLot[] {
  const { rateEpsilon, quantityEpsilon, moneyEpsilon } = config.numeric;
  if (rateEpsilon === undefined || quantityEpsilon === undefined || moneyEpsilon === undefined) {
    throw new Error("Phase-7 actual attempts require resolved tolerances");
  }
  const actualById = new Map(actual.map(request => [request.candidate.tradePlanId, request]));
  const originalById = new Map(preFx.map(request => [request.candidate.tradePlanId, request]));
  const tracedById = new Map(trace.aggregate.reservations.map(r => [r.tradePlanId, r]));
  if (actualById.size !== actual.length || originalById.size !== preFx.length ||
      tracedById.size !== trace.aggregate.reservations.length ||
      trace.actualPlanOrder.length !== actual.length ||
      new Set(trace.actualPlanOrder).size !== actual.length) {
    throw new Error("Phase-7 actual attempt plan identity mismatch");
  }
  for (const id of trace.actualPlanOrder) {
    const reservation = actualById.get(id)?.reservation;
    const observed = tracedById.get(id);
    if (!reservation || !observed ||
        reservation.tradePlanId !== observed.tradePlanId ||
        reservation.linkId !== observed.linkId || reservation.goodId !== observed.goodId ||
        reservation.allocatedQuantity !== observed.allocatedQuantity ||
        reservation.cargoWeightReserved !== observed.cargoWeightReserved ||
        reservation.buyerCashReservedDest !== observed.buyerCashReservedDest ||
        reservation.fxPoolOutputReservedSource !== observed.fxPoolOutputReservedSource ||
        reservation.refusal !== observed.refusal) {
      throw new Error("Phase-7 actual attempt reservation mismatch");
    }
  }
  for (const reservation of trace.aggregate.reservations) {
    if (!actualById.has(reservation.tradePlanId) && reservation.allocatedQuantity !== 0) {
      throw new Error("Phase-7 excluded attempt has an actual reservation");
    }
  }
  const fullRank = rankWithEpsilonTies(preFx.map(request => request.candidate), rateEpsilon);
  const fullFiniteOrder = fullRank.filter(candidate => actualById.has(candidate.tradePlanId));
  if (fullFiniteOrder.length !== actual.length ||
      trace.hasRankConflict !== fullFiniteOrder.some((candidate, i) =>
        candidate.tradePlanId !== trace.actualPlanOrder[i])) {
    throw new Error("Phase-7 actual attempt rank conflict evidence mismatch");
  }
  const expectedPrefixes = actualAttemptPrefixes(fullRank, trace.actualPlanOrder);
  const matched = matchPhase7ActorIntentsWithPrefixes(actual, budgets,
    rateEpsilon, quantityEpsilon, moneyEpsilon,
    new Set(trace.attempts.map(attempt => attempt.actualPrefixLength)));
  if (matched.actualPlanOrder.some((id, i) => id !== trace.actualPlanOrder[i])) {
    throw new Error("Phase-7 actual attempt actor order mismatch");
  }
  const seen = new Set<string>();
  const lots: Phase7PreFxActorDemandLot[] = [];
  for (const attempt of trace.attempts) {
    const original = originalById.get(attempt.tradePlanId);
    const prefix = matched.prefixes.get(attempt.actualPrefixLength);
    if (!original || !prefix || seen.has(attempt.tradePlanId) ||
        expectedPrefixes.get(attempt.tradePlanId) !== attempt.actualPrefixLength ||
        original.candidate.sourceCurrencyId !== attempt.sourceCurrencyId ||
        original.candidate.destinationCurrencyId !== attempt.destinationCurrencyId ||
        attempt.sourceCurrencyId === attempt.destinationCurrencyId ||
        attempt.desiredRegionalQuantity > original.desiredRegionalQuantity) {
      throw new Error("Phase-7 actual attempt identity or prefix mismatch");
    }
    seen.add(attempt.tradePlanId);
    lots.push(...previewPhase7ActorDemandAfterActualPrefix({
      ...original, desiredRegionalQuantity: attempt.desiredRegionalQuantity,
    }, prefix, config));
  }
  return Object.freeze(lots);
}
