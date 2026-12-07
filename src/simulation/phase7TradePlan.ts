/**
 * M5 / #673 — pure, deterministic Phase-7 PREPARED trade plan.
 *
 * Compose three existing independent ownership boundaries in canonical order:
 * Phase-1 legal/price candidate selection -> shared regional/FX reservations ->
 * actual seller/buyer intent matching. Every input budget is caller-verified
 * post-Phase-4 evidence; this preview never spends cash, moves goods, reduces
 * Phase-8 intents or creates shipments.
 *
 * IMPORTANT: a successful prepared plan is NOT a committed trade. Phase-8 may
 * consume only actual successful dispatch receipts, never these reservations.
 * The atomic same-currency/FX dispatchers remain the sole economic writers.
 */
import type { SimulationConfig } from "../config/simulationConfig";
import type { TransportLinkId } from "../domain/id";
import {
  selectPhase7TradeCandidates,
  type Phase7CandidateEvidence,
  type Phase7CandidateScorePolicy,
  type Phase7EligibleTradeCandidate,
} from "./tradeCandidateSelection";
import {
  reservePhase7AggregateTrades,
  type Phase7AggregateBudgets,
  type Phase7AggregateReservationResult,
  type Phase7AggregateReservationRequest,
} from "./phase7AggregateReservation";
import {
  matchPhase7ActorIntents, Phase7ConcreteIntentBudgetError,
  type Phase7ActorMatchBudgets,
  type Phase7ActorMatchResult,
  type Phase7ActorResidualIntent,
  type Phase7ActorMatchRequest,
} from "./phase7IntentMatching";
import type { WorldState } from "./worldState";

export interface Phase7TradePlanActors {
  readonly sellers: readonly Phase7ActorResidualIntent[];
  readonly buyers: readonly Phase7ActorResidualIntent[];
}

export interface Phase7PreparedTradePlanInput {
  /** Frozen Phase-1 legally assessed, post-Phase-4/6 priced opportunities. */
  readonly opportunities: readonly Phase7CandidateEvidence[];
  readonly scorePolicy: Phase7CandidateScorePolicy;
  readonly infrastructureFactors: ReadonlyMap<TransportLinkId, number>;
  readonly eligibleDirectedLinkIdsAtPhase1: ReadonlySet<TransportLinkId>;
  /** Post-prior-commit regional resource balances; not a second stock owner. */
  readonly aggregateBudgets: Phase7AggregateBudgets;
  /** Owner-verified physical endpoints and real spendable buyer wallets. */
  readonly actorBudgets: Phase7ActorMatchBudgets;
  /** Complete seller/buyer post-Phase-4 residual intents for each selected plan. */
  readonly actorsByTradePlanId: ReadonlyMap<string, Phase7TradePlanActors>;
  /** Explicit FX pair association for mixed-currency opportunities only. */
  readonly fxPairIdByTradePlanId?: ReadonlyMap<string, string>;
  /** Detached numeric ceilings; never increase or replace legal/resource authority. */
  readonly concreteQuantityCeilings?: ReadonlyMap<string, number>;
}

export interface Phase7PreparedTradePlan {
  readonly rankedCandidates: readonly Phase7EligibleTradeCandidate[];
  readonly aggregate: Phase7AggregateReservationResult;
  readonly actorMatches: Phase7ActorMatchResult;
}

/**
 * Fail closed if regional reservations cannot be represented by real actor
 * residuals. All intermediate debits are ephemeral and discarded on failure.
 * The eventual dispatch executor must re-preflight each lot against live state.
 */
export function preparePhase7TradePlan(
  world: Pick<WorldState, "regions" | "transportLinks">,
  config: Pick<SimulationConfig, "numeric" | "trade">,
  input: Phase7PreparedTradePlanInput,
): Phase7PreparedTradePlan {
  const rankedCandidates = selectPhase7TradeCandidates(
    world, config, input.opportunities, input.infrastructureFactors,
    input.eligibleDirectedLinkIdsAtPhase1, input.scorePolicy,
  );
  const originalByPlanId = new Map(input.opportunities.map((entry) => [entry.planId, entry]));
  const ceilings = input.concreteQuantityCeilings;
  const rankedById = new Map(rankedCandidates.map(candidate => [candidate.tradePlanId, candidate]));
  for (const [id, ceiling] of ceilings ?? []) {
    const candidate = rankedById.get(id);
    if (!candidate || !Number.isFinite(ceiling) ||
        ceiling <= config.numeric.quantityEpsilon! ||
        ceiling < config.trade.shipmentMinimumQuantity! ||
        ceiling > candidate.maximumOwnQuantity) {
      throw new Error("Phase-7 invalid concrete quantity ceiling");
    }
  }
  const reservationRequests: Phase7AggregateReservationRequest[] = rankedCandidates.map((candidate) => {
    const original = originalByPlanId.get(candidate.tradePlanId);
    if (!original) throw new Error("Phase-7 selected candidate has no original quote");
    const ceiling = ceilings?.get(candidate.tradePlanId);
    return {
      candidate: ceiling === undefined ? candidate : { ...candidate, maximumOwnQuantity: ceiling },
      cargoWeightPerUnit: original.cargoWeightPerUnit,
      landedGrossUnitCostDest: original.landedGrossUnitCostDest,
      ...(input.fxPairIdByTradePlanId?.has(candidate.tradePlanId)
        ? { fxPoolPairId: input.fxPairIdByTradePlanId.get(candidate.tradePlanId)! }
        : {}),
    };
  });
  const aggregate = reservePhase7AggregateTrades(
    world, config, reservationRequests, input.aggregateBudgets,
    input.infrastructureFactors, input.eligibleDirectedLinkIdsAtPhase1,
  );
  const reservationsByPlanId = new Map(
    aggregate.reservations.map((reservation) => [reservation.tradePlanId, reservation]),
  );
  const matchRequests: Phase7ActorMatchRequest[] = reservationRequests.map(({ candidate, landedGrossUnitCostDest }) => {
    const reservation = reservationsByPlanId.get(candidate.tradePlanId);
    const actors = input.actorsByTradePlanId.get(candidate.tradePlanId);
    if (!reservation || !actors) {
      throw new Error("Phase-7 selected trade lacks reservation or actor residual evidence");
    }
    return {
      candidate, reservation,
      sellers: actors.sellers, buyers: actors.buyers, landedGrossUnitCostDest,
    };
  });
  const { rateEpsilon, quantityEpsilon, moneyEpsilon } = config.numeric;
  if (rateEpsilon === undefined || quantityEpsilon === undefined || moneyEpsilon === undefined) {
    throw new Error("Phase-7 prepared trade plan requires resolved numeric tolerances");
  }
  try {
    const actorMatches = matchPhase7ActorIntents(
      matchRequests, input.actorBudgets, rateEpsilon, quantityEpsilon, moneyEpsilon,
    );
    return { rankedCandidates, aggregate, actorMatches };
  } catch (error) {
    // Strict callers still refuse. The owning quotation replay needs the
    // actual allocated ceiling, not the independent candidate maximum.
    if (ceilings !== undefined && error instanceof Phase7ConcreteIntentBudgetError) {
      const reservation = reservationsByPlanId.get(error.tradePlanId);
      if (reservation && reservation.allocatedQuantity > 0) {
        throw new Phase7PlanSizingRefusal(error, reservation.allocatedQuantity);
      }
    }
    throw error;
  }
}

class Phase7PlanSizingRefusal extends Phase7ConcreteIntentBudgetError {
  constructor(error: Phase7ConcreteIntentBudgetError, readonly attemptedQuantity: number) {
    super(error.tradePlanId, error.intentId, error.budgetKind);
  }
}

/** A real positive quoted debit is too small to change its staged balance. */
export class Phase7UnobservableQuotedDebitError extends Error {
  constructor(readonly tradePlanId: string, label: string) {
    super("Phase-7 actual lot " + label + " lost numeric precision");
    this.name = "Phase7UnobservableQuotedDebitError";
  }
}

/** A resized FX candidate cannot survive its own strict dispatch bounds. */
export class Phase7QuotedFxReplayError extends Error {
  constructor(readonly tradePlanId: string, reason: string) {
    super("Phase-7 resized FX quote cannot replay: " + reason);
    this.name = "Phase7QuotedFxReplayError";
  }
}

/** Immediately smaller positive binary64; no relative haircut or assumed monotonic feasibility. */
function previousQuantity(quantity: number): number {
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, quantity);
  bits.setBigUint64(0, bits.getBigUint64(0) - 1n);
  return bits.getFloat64(0);
}

/**
 * The owner of detached quotation may recompute a rejected numerical ceiling
 * before any FX reservation or settlement. Every attempt replays ALL ranked
 * regional and actor budgets from opening evidence, then invokes fresh
 * quotation. Never clip a strict result, remove dust, or retry arbitrary
 * validation/reconciliation failures. The finite retry bound is not a proof
 * that a feasible positive quantity always exists.
 */
export function preparePhase7TradePlanForQuotation<T>(
  world: Pick<WorldState, "regions" | "transportLinks">,
  config: Pick<SimulationConfig, "numeric" | "trade">,
  input: Phase7PreparedTradePlanInput,
  preflight: (preparedPlan: Phase7PreparedTradePlan,
    concreteQuantityCeilings: ReadonlyMap<string, number>) => T,
): { preparedPlan: Phase7PreparedTradePlan; preflightResult: T;
  concreteQuantityCeilings: ReadonlyMap<string, number> } {
  if (input.concreteQuantityCeilings !== undefined) {
    throw new Error("Phase-7 quotation sizing requires original opening evidence");
  }
  const ceilings = new Map<string, number>();
  const attempts = new Map<string, number>();
  for (;;) {
    let preparedPlan: Phase7PreparedTradePlan | undefined;
    try {
      preparedPlan = preparePhase7TradePlan(world, config, {
        ...input, concreteQuantityCeilings: ceilings,
      });
      const preflightResult = preflight(preparedPlan, ceilings);
      return { preparedPlan, preflightResult, concreteQuantityCeilings: new Map(ceilings) };
    } catch (error) {
      // Only a typed exact intent overcommit, or a concrete unobservable
      // debit/strict FX replay refusal on that same resized plan, permits
      // another attempt.
      let id: string;
      let quantity: number | undefined;
      if (error instanceof Phase7PlanSizingRefusal) {
        id = error.tradePlanId;
        quantity = error.attemptedQuantity;
      } else if ((error instanceof Phase7UnobservableQuotedDebitError ||
                  error instanceof Phase7QuotedFxReplayError) &&
                 ceilings.has(error.tradePlanId)) {
        id = error.tradePlanId;
        quantity = preparedPlan?.aggregate.reservations.find(r => r.tradePlanId === id)
          ?.allocatedQuantity;
      } else {
        throw error;
      }
      const count = attempts.get(id) ?? 0;
      if (count >= 24 || quantity === undefined || !Number.isFinite(quantity) || quantity <= 0) {
        throw error;
      }
      const next = previousQuantity(quantity);
      if (!(next < (ceilings.get(id) ?? Number.POSITIVE_INFINITY)) ||
          next <= config.numeric.quantityEpsilon! ||
          next < config.trade.shipmentMinimumQuantity!) {
        throw error;
      }
      ceilings.set(id, next);
      attempts.set(id, count + 1);
    }
  }
}
