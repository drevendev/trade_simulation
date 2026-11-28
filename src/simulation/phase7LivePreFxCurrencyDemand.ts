/**
 * M5 #671: detached original currency demand from the live Phase-7 owners.
 * This is evidence only, not settlement or a Phase-11 state write.
 */
import {
  buildPhase7LiveWorldPlanInput,
  type Phase7LivePricingContext,
  type Phase7LiveWorldPlanInput,
} from "./phase7LiveWorldPlan";
import {
  previewPhase7JointPreFxCurrencyDemand,
  type Phase7ValuedPreFxDemandLot,
} from "./phase7PreFxCurrencyDemand";
import { previewPhase7RankedCandidatesBeforeFx } from "./tradeCandidateSelection";
import type { Phase7TradePlanActors } from "./phase7TradePlan";
import type { WorldState } from "./worldState";

export function previewPhase7LivePreFxCurrencyDemand(
  world: WorldState,
  context: Phase7LivePricingContext,
  input: Phase7LiveWorldPlanInput,
): readonly Phase7ValuedPreFxDemandLot[] {
  if (context.phase !== 7 || !Number.isSafeInteger(context.tick) || context.tick < 0) {
    throw new Error("Phase-7 live desired FX requires current Phase-7 context");
  }
  const live = buildPhase7LiveWorldPlanInput(world, context, input);
  const ranked = previewPhase7RankedCandidatesBeforeFx(
    world, world.simulationConfig, live.opportunities, live.infrastructureFactors,
    live.eligibleDirectedLinkIdsAtPhase1, live.scorePolicy,
  );
  // The live builder groups actors for every quote, including refused routes.
  // Use the pre-rationing ranking, never the liquidity-capped production rank.
  const actors = new Map<string, Phase7TradePlanActors>();
  for (const candidate of ranked) {
    const entry = live.actorsByTradePlanId.get(candidate.tradePlanId);
    if (!entry) throw new Error("Phase-7 live desired FX missing ranked actor evidence");
    actors.set(candidate.tradePlanId, entry);
  }
  return previewPhase7JointPreFxCurrencyDemand(
    world, context.tick, live.opportunities, live.aggregateBudgets,
    live.infrastructureFactors, live.eligibleDirectedLinkIdsAtPhase1, live.scorePolicy,
    live.fxPairIdByTradePlanId ?? new Map(), actors, live.actorBudgets,
  );
}
