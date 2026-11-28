/**
 * M5 #671: currency-valued evidence from detached pre-FX actor lots.
 * This is not a complete original demand set until shared regional and actor
 * allocation is integrated. No reservation or settlement authority escapes.
 */
import type { TransportLinkId } from "../domain/id";
import type { Phase7ActorMatchBudgets, Phase7PreFxActorDemandLot } from "./phase7IntentMatching";
import {
  previewPhase7RankedCandidatesBeforeFx,
  type Phase7CandidateEvidence, type Phase7CandidateScorePolicy,
  type Phase7PreFxRankedCandidate,
} from "./tradeCandidateSelection";
import {
  previewPhase7JointPreFxActorDemand,
  type Phase7AggregateBudgets, type Phase7JointActorInputs,
} from "./phase7AggregateReservation";
import type { Phase7DesiredFxFlow } from "./phase7AutoFxReservations";
import { quoteFx } from "./fxWorldPoolAuthority";
import { exactBinary64QuantityScaled } from "./marketClearing.exactBinary64Quantity";
import type { WorldState } from "./worldState";

export type Phase7ValuedPreFxDemandLot = Readonly<
  Phase7PreFxActorDemandLot & Phase7DesiredFxFlow
>;

function positive(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error("Phase-7 desired FX " + label + " must be finite and positive");
  }
  return value;
}

/**
 * The candidate and pair evidence must be the same owner-resolved quote
 * inputs used to construct the actor preview. The source NET price values
 * the seller invoice; transport and taxes are not currency-pool demand.
 *
 * Reconcile each plan's total lot quantity at the canonical absolute quantity
 * precision. Shared-resource consistency across different plans remains the
 * upstream matcher's responsibility.
 * Preserve input lot order (canonical matching order), not dispatch ordinals.
 * A zero input cap prevents the quote's feasible leg from being used as
 * demand; only the desired fields leave this function.
 */
export function valuePhase7PreFxActorDemand(
  world: WorldState,
  tick: number,
  lots: readonly Phase7PreFxActorDemandLot[],
  candidates: readonly Phase7PreFxRankedCandidate[],
  pairByPlan: ReadonlyMap<string, string>,
): readonly Phase7ValuedPreFxDemandLot[] {
  if (!Number.isSafeInteger(tick) || tick < 0) {
    throw new Error("Phase-7 desired FX invalid tick");
  }
  const byPlan = new Map<string, Phase7PreFxRankedCandidate>();
  for (const candidate of candidates) {
    if (!candidate.tradePlanId || byPlan.has(candidate.tradePlanId)) {
      throw new Error("Phase-7 desired FX duplicate or missing candidate ID");
    }
    byPlan.set(candidate.tradePlanId, candidate);
  }
  const quantityEpsilon = world.simulationConfig.numeric.quantityEpsilon;
  if (quantityEpsilon === undefined || !Number.isFinite(quantityEpsilon) || quantityEpsilon < 0) {
    throw new Error("Phase-7 desired FX requires resolved quantity epsilon");
  }
  // Sum represented quantities exactly; a small positive lot can disappear
  // when added to a large Number before the absolute epsilon comparison.
  const scaledEpsilon = exactBinary64QuantityScaled(quantityEpsilon);
  const totalByPlan = new Map<string, bigint>();
  const seen = new Set<string>();
  return Object.freeze(lots.map(lot => {
    const candidate = byPlan.get(lot.tradePlanId);
    const pair = pairByPlan.get(lot.tradePlanId);
    if (!candidate || !pair || !lot.sellerIntentId || !lot.buyerIntentId ||
        lot.sourceCurrencyId === lot.destinationCurrencyId ||
        lot.sourceCurrencyId !== candidate.sourceCurrencyId ||
        lot.destinationCurrencyId !== candidate.destinationCurrencyId) {
      throw new Error("Phase-7 desired FX missing or mismatched route evidence");
    }
    const key = JSON.stringify([lot.tradePlanId, lot.sellerIntentId, lot.buyerIntentId]);
    if (seen.has(key)) throw new Error("Phase-7 desired FX duplicate lot provenance");
    seen.add(key);
    const quantity = positive(lot.desiredQuantity, "quantity");
    const bound = positive(candidate.desiredOwnQuantity, "candidate bound");
    const total = (totalByPlan.get(lot.tradePlanId) ?? 0n) +
      exactBinary64QuantityScaled(quantity);
    if (total > exactBinary64QuantityScaled(bound) + scaledEpsilon) {
      throw new Error("Phase-7 desired FX aggregate lots exceed candidate bound");
    }
    totalByPlan.set(lot.tradePlanId, total);
    const invoice = positive(quantity *
      positive(candidate.sourceSellerNetUnitPrice, "source NET price"), "invoice");
    const q = quoteFx(world, pair, lot.destinationCurrencyId, lot.sourceCurrencyId,
      invoice, { maxInputAmount: 0 });
    const required = positive(q.requiredInputAmountAtDesiredOutput, "required input");
    return Object.freeze({
      tradePlanId: lot.tradePlanId,
      sellerIntentId: lot.sellerIntentId,
      buyerIntentId: lot.buyerIntentId,
      sourceCurrencyId: lot.sourceCurrencyId,
      destinationCurrencyId: lot.destinationCurrencyId,
      desiredQuantity: quantity,
      tick, pairId: q.pairId, direction: q.direction,
      desiredOutputAmount: invoice, requiredInputAmountAtDesiredOutput: required,
    });
  }));
}

/**
 * Value the entire detached joint regional/actor allocation from one supplied
 * evidence set. Both pure rank passes use the same world/config and inputs;
 * no independently supplied candidate or lot list can override this preview.
 * The caller still owns live residual-intent and legal/price quote hydration.
 * This is desired evidence, not a Phase-11 write or settlement authorization.
 */
export function previewPhase7JointPreFxCurrencyDemand(
  world: WorldState,
  tick: number,
  evidence: readonly Phase7CandidateEvidence[],
  regionalBudgets: Phase7AggregateBudgets,
  infrastructureFactors: ReadonlyMap<TransportLinkId, number>,
  phase1EligibleDirectedLinks: ReadonlySet<TransportLinkId>,
  policy: Phase7CandidateScorePolicy,
  pairByPlan: ReadonlyMap<string, string>,
  actorsByPlan: ReadonlyMap<string, Phase7JointActorInputs>,
  actorBudgets: Phase7ActorMatchBudgets,
): readonly Phase7ValuedPreFxDemandLot[] {
  const config = world.simulationConfig;
  const ranked = previewPhase7RankedCandidatesBeforeFx(world, config, evidence,
    infrastructureFactors, phase1EligibleDirectedLinks, policy);
  const lots = previewPhase7JointPreFxActorDemand(world, config, evidence,
    regionalBudgets, infrastructureFactors, phase1EligibleDirectedLinks, policy,
    pairByPlan, actorsByPlan, actorBudgets);
  return valuePhase7PreFxActorDemand(world, tick, lots, ranked, pairByPlan);
}
