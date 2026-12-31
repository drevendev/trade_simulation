/**
 * M5 / #673: opt-in live-quoted Phase-7 settlement inside the canonical tick.
 *
 * The caller owns Phase-1 policy snapshots, eligible routes, residual intents,
 * explicit FX reservations (or opts into canonical auto-reservation) and capacity. It does NOT own
 * the tick, market prices, jurisdiction, transaction journal or settlement
 * prices: all of those are rebound from the live post-Phase-6 TickContext.
 *
 * This is a phase-close integration seam, not an autonomous Phase-2/4 market
 * planner. Opt-in auto-reservation requires full FX funding; scarcity shrink
 * still belongs upstream before any stock or cash mutation.
 */
import type { WorldState } from "./worldState";
import {
  composePhaseHandlers, type EconomicTransaction, type PhaseHandler, type TickContext,
} from "./tickOrchestrator";
import type { ShipmentId } from "../domain/id";
import { sameEvidenceValue } from "./plainEvidence";
import { assertShipmentRegistry, frozenShipment, type TradeShipmentState } from "./tradeShipmentState";
import { createPhase6CanonicalPostProcurementPriceHandler } from "./phase6CanonicalPostProcurementPrices";
import type { Phase6PriceConfig } from "./phase6MarketPriceFormation";
import {
  executeStatefulTick,
  type PhaseWorldTransition,
  type PhaseWorldTransitionObserver,
  type StatefulTickExecutionResult,
} from "./statefulTickOrchestrator";
import {
  executePhase7LiveQuotedMixedTradePlan,
  type Phase7LiveQuotedExecutionState,
} from "./phase7LiveQuotedExecution";
import type {
  Phase7LivePricingContext, Phase7LiveWorldPlanInput,
} from "./phase7LiveWorldPlan";
import { deliverDueTradeShipments } from "./tradeShipmentDelivery";
import { quotePhase7ActualMatchedLots } from "./phase7ActualLotQuote";
import { reservePhase7QuotedFxLots, type Phase7DesiredFxFlow } from "./phase7AutoFxReservations";
import { buildPhase7LiveWorldPlanInput } from "./phase7LiveWorldPlan";
import { previewPhase7RankedCandidatesBeforeFx } from "./tradeCandidateSelection";
import { reservePhase7AggregateTradesWithAttempts, previewPhase7ActorDemandFromActualAttempts } from "./phase7AggregateReservation";
import { valuePhase7PreFxActorDemand } from "./phase7PreFxCurrencyDemand";
import type { Phase7PreparedTradePlan } from "./phase7TradePlan";
import type { FxReservation } from "./fxQuoteReservation";
import { derivePhase7PostProcurementIntents } from "./phase7PostProcurementIntents";
import {
  bindPhase7DiscoveredCargoCapacity, bindPhase7DiscoveredRouteQuotes,
} from "./phase7CanonicalRouteBridge";
import {
  capturePhase7DirectedTradePermissionsAtPhase1,
  type Phase7FrozenDirectedTradePermissions,
  type Phase7Phase1TradeLawProvider,
} from "./phase7AuthorizedRouteDiscovery";
import { derivePhase7CanonicalCargoResiduals } from "./phase7CanonicalCargoResiduals";
import {
  capturePhase7ImportTariffsAtPhase1,
  type Phase7Phase1TariffLawProvider,
} from "./phase7Phase1TariffCapture";
import { capturePhase7ConsumptionTaxesAtPhase1 } from "./phase7Phase1ConsumptionTaxCapture";
import type { TaxPolicyProvider } from "./marketSettlement";
import type {
  Phase7FrozenImportTariffSnapshot, Phase7FrozenConsumptionTaxSnapshot,
} from "./phase7LiveWorldPlan";
import {
  derivePhase7CanonicalFxOutputBudgets,
  derivePhase7UnambiguousCanonicalFxPairs,
} from "./phase7CanonicalFxPairDiscovery";

/**
 * Attribute desired foreign lots to the actual finite reservation prefix.
 * Replay only detached regional evidence and require exact agreement with
 * the ordinary, strict owner plan; never resize that plan or alter settlement.
 * FX-only excluded candidates are evidence, not actual resource consumers.
 */
function capturePhase7DesiredFromFinitePlan(
  world: WorldState,
  pricing: Phase7LivePricingContext,
  input: Phase7LiveWorldPlanInput,
  actual: Phase7PreparedTradePlan,
  concreteQuantityCeilings: ReadonlyMap<string, number>,
) {
  const config = world.simulationConfig;
  const built = buildPhase7LiveWorldPlanInput(world, pricing, input);
  const ranked = previewPhase7RankedCandidatesBeforeFx(
    world, config, built.opportunities, built.infrastructureFactors,
    built.eligibleDirectedLinkIdsAtPhase1, built.scorePolicy,
  );
  const originalById = new Map(built.opportunities.map(q => [q.planId, q]));
  const finiteById = new Map(actual.rankedCandidates.map(q => [q.tradePlanId, q]));
  const reservationById = new Map(actual.aggregate.reservations.map(r => [r.tradePlanId, r]));
  const pairByPlan = built.fxPairIdByTradePlanId ?? new Map<string, string>();
  const regionalRequests = ranked.map(({ desiredOwnQuantity, ...candidate }) => {
    const original = originalById.get(candidate.tradePlanId);
    if (!original) throw new Error("Phase-7 actual demand lacks frozen quote");
    const pair = pairByPlan.get(candidate.tradePlanId);
    return {
      candidate: { ...candidate, maximumOwnQuantity: desiredOwnQuantity },
      cargoWeightPerUnit: original.cargoWeightPerUnit,
      landedGrossUnitCostDest: original.landedGrossUnitCostDest,
      ...(pair === undefined ? {} : { fxPoolPairId: pair }),
    };
  });
  const trace = reservePhase7AggregateTradesWithAttempts(
    world, config, regionalRequests, built.aggregateBudgets,
    built.infrastructureFactors, built.eligibleDirectedLinkIdsAtPhase1,
    new Map(ranked.map(q => [
      q.tradePlanId, finiteById.get(q.tradePlanId)?.maximumOwnQuantity ?? 0,
    ] as const)),
    undefined, concreteQuantityCeilings,
  );
  const actualRequests = actual.rankedCandidates.map(candidate => {
    const id = candidate.tradePlanId;
    const actors = built.actorsByTradePlanId.get(id);
    const original = originalById.get(id);
    const reservation = reservationById.get(id);
    if (!actors || !original || !reservation) {
      throw new Error("Phase-7 actual demand lacks finite owner evidence");
    }
    const ceiling = concreteQuantityCeilings.get(id);
    return { candidate: ceiling === undefined ? candidate : { ...candidate, maximumOwnQuantity: ceiling },
      reservation, ...actors, landedGrossUnitCostDest: original.landedGrossUnitCostDest };
  });
  const preFxRequests = regionalRequests.map(r => {
    const actors = built.actorsByTradePlanId.get(r.candidate.tradePlanId);
    if (!actors) throw new Error("Phase-7 actual demand lacks pre-FX actor evidence");
    return { candidate: r.candidate, ...actors,
      landedGrossUnitCostDest: r.landedGrossUnitCostDest,
      desiredRegionalQuantity: r.candidate.maximumOwnQuantity };
  });
  const desired = previewPhase7ActorDemandFromActualAttempts(
    trace, actualRequests, preFxRequests, built.actorBudgets, config,
  );
  return valuePhase7PreFxActorDemand(world, pricing.tick, desired, ranked, pairByPlan);
}

/** Explicit frozen policy-owner facts; the live tick supplies all other context. */
export type Phase7LiveTickPolicy = Pick<
  Phase7LivePricingContext,
  "phase1ImportTariffs" | "phase1ConsumptionTaxes" | "transportFeeCostPolicy"
>;

/** A caller may supply its OWN tick-local FX promises, or explicitly opt in
 * to read-only canonical reservation generation for fully fundable matched lots.
 * Missing promises do NOT silently select automatic mode. */
export type Phase7LiveTickDispatch = Pick<
  Phase7LiveQuotedExecutionState, "remainingCargoWeightByLink" | "phase8MainIntents"
> & (
  | { readonly fxReservationByLotOrdinal: ReadonlyMap<number, FxReservation>;
      readonly autoReserveFx?: never }
  | { readonly autoReserveFx: true; readonly fxReservationByLotOrdinal?: never }
);

export interface Phase7LiveTickRequest {
  readonly policy: Phase7LiveTickPolicy;
  readonly plan: Phase7LiveWorldPlanInput;
  readonly dispatch: Phase7LiveTickDispatch;
}

/** Null means no Phase-7 opportunity; never infer a policy or FX reservation. */
export type Phase7LiveTickRequestBuilder = (
  world: WorldState,
  context: TickContext,
) => Phase7LiveTickRequest | null;

/** Protect the captured policy against replacement by later tick handlers. */
function matchesCapturedTariffs(
  captured: Phase7FrozenImportTariffSnapshot | undefined,
  observed: Phase7FrozenImportTariffSnapshot | undefined,
  tick: number,
): boolean {
  return captured !== undefined && observed !== undefined &&
    captured.tick === tick && observed.tick === tick &&
    observed.ratesByDestinationStateGood instanceof Map &&
    captured.ratesByDestinationStateGood.size === observed.ratesByDestinationStateGood.size &&
    [...captured.ratesByDestinationStateGood].every(([key, rate]) =>
      observed.ratesByDestinationStateGood.get(key) === rate);
}

/** A frozen tariff is still backed by a mutable Map at runtime. */
function copyTariffs(source: Phase7FrozenImportTariffSnapshot): Phase7FrozenImportTariffSnapshot {
  return {
    tick: source.tick,
    ratesByDestinationStateGood: new Map(source.ratesByDestinationStateGood),
  };
}

/** Two Maps constitute one immutable-in-contract consumption-tax snapshot. */
function copyConsumptionTaxes(
  source: Phase7FrozenConsumptionTaxSnapshot,
): Phase7FrozenConsumptionTaxSnapshot {
  return {
    tick: source.tick,
    ratesByDestinationStateGood: new Map(source.ratesByDestinationStateGood),
    collectionEfficiencyByState: new Map(source.collectionEfficiencyByState),
  };
}

function sameConsumptionTaxes(
  captured: Phase7FrozenConsumptionTaxSnapshot | undefined,
  observed: Phase7FrozenConsumptionTaxSnapshot | undefined,
  tick: number,
): boolean {
  return captured !== undefined && observed !== undefined &&
    captured.tick === tick && observed.tick === tick &&
    observed.ratesByDestinationStateGood instanceof Map &&
    observed.collectionEfficiencyByState instanceof Map &&
    captured.ratesByDestinationStateGood.size === observed.ratesByDestinationStateGood.size &&
    captured.collectionEfficiencyByState.size === observed.collectionEfficiencyByState.size &&
    [...captured.ratesByDestinationStateGood].every(([key, rate]) =>
      observed.ratesByDestinationStateGood.has(key) &&
      Object.is(observed.ratesByDestinationStateGood.get(key), rate)) &&
    [...captured.collectionEfficiencyByState].every(([stateId, rate]) =>
      observed.collectionEfficiencyByState.has(stateId) &&
      Object.is(observed.collectionEfficiencyByState.get(stateId), rate));
}

function sameOptionalConsumptionTaxes(
  captured: Phase7FrozenConsumptionTaxSnapshot | undefined,
  observed: Phase7FrozenConsumptionTaxSnapshot | undefined,
): boolean {
  return captured === undefined || observed === undefined
    ? captured === observed
    : sameConsumptionTaxes(captured, observed, captured.tick);
}

/** Deep-copy Map values; a handler or request builder must not own the law source. */
function copyTradeLaw(source: Phase7FrozenDirectedTradePermissions): Phase7FrozenDirectedTradePermissions {
  return {
    tick: source.tick,
    permittedGoodsByDirectedLink: new Map(
      [...source.permittedGoodsByDirectedLink].map(([link, goods]) =>
        [link, new Map(goods)] as const),
    ),
  };
}

function sameTradeLaw(
  source: Phase7FrozenDirectedTradePermissions | undefined,
  shown: Phase7FrozenDirectedTradePermissions | undefined,
  tick: number,
): boolean {
  return source !== undefined && shown !== undefined &&
    source.tick === tick && shown.tick === tick &&
    shown.permittedGoodsByDirectedLink instanceof Map &&
    source.permittedGoodsByDirectedLink.size === shown.permittedGoodsByDirectedLink.size &&
    [...source.permittedGoodsByDirectedLink].every(([link, goods]) => {
      const visible = shown.permittedGoodsByDirectedLink.get(link);
      return visible instanceof Map && visible.size === goods.size &&
        [...goods].every(([good, cap]) => visible.has(good) && visible.get(good) === cap);
    });
}

/** Compare optional Phase-1 snapshots without inventing policy when absent. */
function sameOptionalTariffs(
  captured: Phase7FrozenImportTariffSnapshot | undefined,
  observed: Phase7FrozenImportTariffSnapshot | undefined,
): boolean {
  return captured === undefined || observed === undefined
    ? captured === observed
    : matchesCapturedTariffs(captured, observed, captured.tick);
}

function sameOptionalTradeLaw(
  captured: Phase7FrozenDirectedTradePermissions | undefined,
  observed: Phase7FrozenDirectedTradePermissions | undefined,
): boolean {
  return captured === undefined || observed === undefined
    ? captured === observed
    : sameTradeLaw(captured, observed, captured.tick);
}

/** Protect raw live-quote callers too: captured permission cannot be bypassed. */
function assertTradeQuotesAllowed(
  request: Phase7LiveTickRequest,
  law: Phase7FrozenDirectedTradePermissions,
): void {
  if (!Array.isArray(request.plan.opportunityQuotes)) {
    throw new Error("Phase-7 captured trade law requires explicit route quotes");
  }
  for (const quote of request.plan.opportunityQuotes) {
    const goods = law.permittedGoodsByDirectedLink.get(quote.linkId);
    if (!(goods instanceof Map) || !goods.has(quote.goodId)) {
      throw new Error("Phase-7 quote lacks captured Phase-1 directed trade permission");
    }
    const cap = goods.get(quote.goodId);
    if (quote.legalQuantityCap !== (cap === null ? undefined : cap)) {
      throw new Error("Phase-7 quote cannot override captured Phase-1 legal quantity cap");
    }
  }
}

/** An untrusted Phase-7 builder must not rewrite live Phase-6 price evidence,
 * even if it returns null (no trade). Keep the check independent of quote input. */
function samePhase6Prices(
  captured: ReadonlyMap<string, number>,
  observed: ReadonlyMap<string, number>,
): boolean {
  return observed instanceof Map && captured.size === observed.size &&
    [...captured].every(([key, value]) =>
      observed.has(key) && Object.is(observed.get(key), value));
}

/** The Phase-1 jurisdiction map is another economic-law authority, not mutable
 * builder input. Check its detached view even when the builder requests no trade. */
function samePhase1Jurisdictions(
  captured: TickContext["effectiveJurisdictionByRegion"],
  observed: TickContext["effectiveJurisdictionByRegion"],
): boolean {
  return observed instanceof Map && captured.size === observed.size &&
    [...captured].every(([region, state]) =>
      observed.has(region) && Object.is(observed.get(region), state));
}

/**
 * Market intents and realized pre-production lots are tick-local accounting
 * evidence, not mutable instructions for an external route-request builder.
 * Keep an independent private value snapshot AND a detached builder view.
 * ActorRefs are the only nested records in these two evidence structures.
 */
type Phase7IntakeEvidence = Pick<
  TickContext, "productionMarketIntents" | "householdMarketIntents" | "phase4MarketAllocations"
>;

function copyPhase7IntakeEvidence(context: Phase7IntakeEvidence): Phase7IntakeEvidence {
  return {
    ...(context.productionMarketIntents === undefined ? {} : {
      productionMarketIntents: context.productionMarketIntents.map(intent => ({
        ...intent, actor: { ...intent.actor },
      })),
    }),
    ...(context.householdMarketIntents === undefined ? {} : {
      householdMarketIntents: context.householdMarketIntents.map(intent => ({
        ...intent, actor: { ...intent.actor },
      })),
    }),
    ...(context.phase4MarketAllocations === undefined ? {} : {
      phase4MarketAllocations: context.phase4MarketAllocations.map(allocation => ({
        ...allocation, seller: { ...allocation.seller }, buyer: { ...allocation.buyer },
      })),
    }),
  };
}

function samePhase7IntakeEvidence(
  expected: Phase7IntakeEvidence, observed: Phase7IntakeEvidence,
): boolean {
  return sameEvidenceValue(expected.productionMarketIntents, observed.productionMarketIntents) &&
    sameEvidenceValue(expected.householdMarketIntents, observed.householdMarketIntents) &&
    sameEvidenceValue(expected.phase4MarketAllocations, observed.phase4MarketAllocations);
}

/**
 * Run canonical phases 0..15. Exactly at Phase-7 close, quote the actual
 * matched quantities from live Phase-1/6 evidence and commit the existing
 * fail-atomic trade bundle. Publish the resulting WorldState, journal and
 * Phase-8 residual intents together. Phase-1 and zero-travel Phase-7 arrivals
 * share the same delivery owner as the already-supported prepared tick.
 */
export function executeM5LiveQuotedTradeTick(
  openingWorld: WorldState,
  tickNumber: number,
  handler: PhaseHandler,
  applyPhaseTransition: PhaseWorldTransition,
  buildPhase7Request: Phase7LiveTickRequestBuilder,
  observePhaseTransition?: PhaseWorldTransitionObserver,
  phase1TariffLawProvider?: Phase7Phase1TariffLawProvider,
  phase1TradeLawProvider?: Phase7Phase1TradeLawProvider,
  phase1ConsumptionTaxProvider?: TaxPolicyProvider,
  captureOriginalFxDemand?: (flows: ReadonlyMap<number, Phase7DesiredFxFlow>) => void,
): StatefulTickExecutionResult {
  // Phase-1 captures the only authoritative law rates. The context exposes a
  // separate read-only copy for handlers, never the private settlement source.
  let capturedPhase1Tariffs: Phase7FrozenImportTariffSnapshot | undefined;
  let capturedPhase1TradeLaw: Phase7FrozenDirectedTradePermissions | undefined;
  let capturedPhase1ConsumptionTaxes: Phase7FrozenConsumptionTaxSnapshot | undefined;
  // Only atomic dispatch and delivery can change paid cargo. Detach the
  // caller's opening map before any callback, including Phase 0. Keep the
  // comparison map private even when a transition edits its input in place.
  const inTransit = new Map<ShipmentId, TradeShipmentState>();
  for (const [id, shipment] of openingWorld.shipments ?? []) {
    inTransit.set(id, frozenShipment(shipment));
  }
  const deliveries: EconomicTransaction[] = [];
  let dispatches: readonly TradeShipmentState[] = [];
  const isolatedOpening = openingWorld.shipments === undefined
    ? openingWorld : { ...openingWorld, shipments: new Map(inTransit) };
  const result = executeStatefulTick(
    isolatedOpening,
    tickNumber,
    handler,
    applyPhaseTransition,
    observePhaseTransition,
    (phase, transitionedWorld, context) => {
      assertShipmentRegistry(inTransit, transitionedWorld.shipments);
      let world = transitionedWorld;
      let nextContext = context;
      if (phase === 7) {
        if (phase1ConsumptionTaxProvider !== undefined && !sameConsumptionTaxes(
          capturedPhase1ConsumptionTaxes, context.phase1ConsumptionTaxes, context.tick,
        )) {
          throw new Error("Phase-7 requires unmodified current-tick Phase-1 consumption taxes");
        }
        if (phase1TradeLawProvider !== undefined && !sameTradeLaw(
          capturedPhase1TradeLaw, context.phase1DirectedTradePermissions, context.tick,
        )) {
          throw new Error("Phase-7 requires unmodified current-tick Phase-1 trade permissions");
        }
        if (phase1TariffLawProvider !== undefined && !matchesCapturedTariffs(
          capturedPhase1Tariffs, context.phase1ImportTariffs, context.tick,
        )) {
          throw new Error("M5 Phase-7 requires unmodified current-tick Phase-1 tariff evidence");
        }
        // Never expose the actual phase-6 price Map to a request builder.
        // A malicious/no-trade builder must not poison Phase-8 clearing, nor
        // influence the current tick's invoice through a forged price.
        const capturedPhase6Prices = new Map(context.marketPrices);
        const capturedPhase1Jurisdictions = new Map(context.effectiveJurisdictionByRegion);
        const phase1TariffsForBuilder = context.phase1ImportTariffs === undefined
          ? undefined : copyTariffs(context.phase1ImportTariffs);
        const phase1TradeLawForBuilder = context.phase1DirectedTradePermissions === undefined
          ? undefined : copyTradeLaw(context.phase1DirectedTradePermissions);
        const phase1ConsumptionTaxesForBuilder = context.phase1ConsumptionTaxes === undefined
          ? undefined : copyConsumptionTaxes(context.phase1ConsumptionTaxes);
        const capturedPhase7Intake = copyPhase7IntakeEvidence(context);
        const builderContext: TickContext = {
          ...context,
          ...copyPhase7IntakeEvidence(context),
          marketPrices: new Map(capturedPhase6Prices),
          effectiveJurisdictionByRegion: new Map(capturedPhase1Jurisdictions),
          ...(phase1TariffsForBuilder === undefined ? {} : {
            phase1ImportTariffs: copyTariffs(phase1TariffsForBuilder),
          }),
          ...(phase1TradeLawForBuilder === undefined ? {} : {
            phase1DirectedTradePermissions: copyTradeLaw(phase1TradeLawForBuilder),
          }),
          ...(phase1ConsumptionTaxesForBuilder === undefined ? {} : {
            phase1ConsumptionTaxes: copyConsumptionTaxes(phase1ConsumptionTaxesForBuilder),
          }),
        };
        const request = buildPhase7Request(world, builderContext);
        assertShipmentRegistry(inTransit, world.shipments);
        if (!samePhase7IntakeEvidence(capturedPhase7Intake, builderContext) ||
            !samePhase7IntakeEvidence(capturedPhase7Intake, context)) {
          throw new Error("M5 Phase-7 request builder cannot modify Phase-2/4/5 intent or allocation evidence");
        }
        // Both law snapshots are checked even for a null/no-trade request.
        // Keep the outer context intact for subsequent Phase-8 and closing gates.
        if (!sameOptionalTariffs(phase1TariffsForBuilder, builderContext.phase1ImportTariffs) ||
            !sameOptionalTariffs(phase1TariffsForBuilder, context.phase1ImportTariffs)) {
          throw new Error("M5 Phase-7 request builder cannot modify Phase-1 tariffs");
        }
        if (!sameOptionalTradeLaw(
          phase1TradeLawForBuilder, builderContext.phase1DirectedTradePermissions,
        ) || !sameOptionalTradeLaw(
          phase1TradeLawForBuilder, context.phase1DirectedTradePermissions,
        )) {
          throw new Error("M5 Phase-7 request builder cannot modify Phase-1 trade permissions");
        }
        if (!sameOptionalConsumptionTaxes(
          phase1ConsumptionTaxesForBuilder, builderContext.phase1ConsumptionTaxes,
        ) || !sameOptionalConsumptionTaxes(
          phase1ConsumptionTaxesForBuilder, context.phase1ConsumptionTaxes,
        )) {
          throw new Error("M5 Phase-7 request builder cannot modify Phase-1 consumption taxes");
        }
        if (!samePhase6Prices(capturedPhase6Prices, builderContext.marketPrices) ||
            !samePhase6Prices(capturedPhase6Prices, context.marketPrices)) {
          throw new Error("M5 Phase-7 request builder cannot modify Phase-6 market prices");
        }
        if (!samePhase1Jurisdictions(
          capturedPhase1Jurisdictions, builderContext.effectiveJurisdictionByRegion,
        ) || !samePhase1Jurisdictions(
          capturedPhase1Jurisdictions, context.effectiveJurisdictionByRegion,
        )) {
          throw new Error("M5 Phase-7 request builder cannot modify Phase-1 jurisdictions");
        }
        if (request !== null) {
          if (phase1TradeLawProvider !== undefined) {
            assertTradeQuotesAllowed(request, capturedPhase1TradeLaw!);
          }
          if (phase1TariffLawProvider !== undefined &&
              request.policy.phase1ImportTariffs !== undefined) {
            throw new Error("M5 Phase-7 cannot override captured Phase-1 tariffs with caller policy");
          }
          if (phase1ConsumptionTaxProvider !== undefined &&
              request.policy.phase1ConsumptionTaxes !== undefined) {
            throw new Error("M5 Phase-7 cannot override captured Phase-1 consumption taxes with caller policy");
          }
          // Explicit field selection is intentional. Even an object with extra
          // runtime properties cannot override the authoritative tick/phase,
          // Phase-6 market prices, Phase-1 jurisdiction, or committed journal.
          const pricing: Phase7LivePricingContext = {
            tick: context.tick,
            phase: context.phase,
            marketPrices: capturedPhase6Prices,
            effectiveJurisdictionByRegion: capturedPhase1Jurisdictions,
            phase1ImportTariffs: phase1TariffLawProvider === undefined
              ? request.policy.phase1ImportTariffs : capturedPhase1Tariffs,
            phase1ConsumptionTaxes: phase1ConsumptionTaxProvider === undefined
              ? request.policy.phase1ConsumptionTaxes : capturedPhase1ConsumptionTaxes,
            transportFeeCostPolicy: request.policy.transportFeeCostPolicy,
          };
          // Quote the ordinary finite plan without modifying any live stock.
          // The optional demand witness must reconcile against this exact plan,
          // not an independent unlimited-FX allocation.
          const actual = request.dispatch.autoReserveFx === true || captureOriginalFxDemand !== undefined
            ? quotePhase7ActualMatchedLots(world, pricing, request.plan) : undefined;
          const originalDesired = captureOriginalFxDemand === undefined ? undefined
            : capturePhase7DesiredFromFinitePlan(world, pricing, request.plan,
               actual!.preparedPlan, actual!.concreteQuantityCeilings);
          let fxReservationByLotOrdinal: ReadonlyMap<number, FxReservation>;
          if (request.dispatch.autoReserveFx === true) {
            if ("fxReservationByLotOrdinal" in request.dispatch) {
              throw new Error("Phase-7 auto FX mode cannot accept external reservations");
            }
            // The live planning path already caps FX output by canonical pool
            // liquidity BEFORE matching. Re-quote those reduced lots once and
            // reserve them strictly. A second scarcity retry after this point
            // would be dead code without a demonstrated independent shortage.
            fxReservationByLotOrdinal = reservePhase7QuotedFxLots(
              world, context.tick, actual!.quotes,
            );
          } else {
            if (!(request.dispatch.fxReservationByLotOrdinal instanceof Map)) {
              throw new Error("Phase-7 dispatch requires explicit FX reservations or auto mode");
            }
            fxReservationByLotOrdinal = request.dispatch.fxReservationByLotOrdinal;
          }
          const state: Phase7LiveQuotedExecutionState = {
            fxReservationByLotOrdinal,
            remainingCargoWeightByLink: request.dispatch.remainingCargoWeightByLink,
            phase8MainIntents: request.dispatch.phase8MainIntents,
            effectiveJurisdictionByRegion: capturedPhase1Jurisdictions,
            priorTransactions: context.transactions,
          };
          const committed = executePhase7LiveQuotedMixedTradePlan(
            world, pricing, request.plan, state,
          );
          if (originalDesired !== undefined) {
            // Original lot ordinals are independent of final dispatch ordinals.
            // Values are frozen by the preview; the close owner gets a fresh map.
            captureOriginalFxDemand!(new Map(originalDesired.map((lot, ordinal) =>
              [ordinal, lot] as const)));
          }
          world = committed.world;
          // Use only IDs proven by the atomic executor. This also covers
          // zero-travel cargo, which disappears at the same phase close.
          dispatches = committed.committedLots.map(({ shipmentId }) => {
            const shipment = world.shipments?.get(shipmentId as ShipmentId);
            if (!shipment || shipment.id !== shipmentId || shipment.departureTick !== tickNumber ||
                inTransit.has(shipment.id)) {
              throw new Error("M5 shipment registry disagrees with committed lot " + shipmentId);
            }
            const snapshot = frozenShipment(shipment);
            inTransit.set(snapshot.id, snapshot);
            return snapshot;
          }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
          nextContext = {
            ...context,
            transactions: committed.transactions,
            phase7MainIntents: committed.phase8MainIntents,
            // Preserve authenticated per-intent shipment identity after atomic dispatch.
            // Detached copies cannot alias executor-owned staged arrays.
            phase7CommittedLots: Object.freeze(committed.committedLots.map(lot =>
              Object.freeze({ ...lot }))),
            // Publish the actual promises used by this execution, not rebuilt
            // quotes from the post-settlement reserves or a parallel tick path.
            phase7FxReservations: Object.freeze(
              [...fxReservationByLotOrdinal.entries()]
                .sort(([a], [b]) => a - b)
                .map(([, reservation]) => Object.freeze({
                  ...reservation, quote: Object.freeze({ ...reservation.quote }),
                })),
            ),
          };
        }
        assertShipmentRegistry(inTransit, world.shipments);
        nextContext = {
          ...nextContext,
          phase7DispatchedShipments: Object.freeze(dispatches),
        };
      }
      if (phase === 1 || phase === 7) {
        const delivered = deliverDueTradeShipments(world, {
          tick: nextContext.tick,
          phase,
          priorTransactions: nextContext.transactions,
        });
        for (const id of delivered.deliveredShipmentIds) inTransit.delete(id);
        for (const tx of delivered.newTransactions) {
          deliveries.push({ ...tx, destination: { ...tx.destination! } });
        }
        world = delivered.world;
        nextContext = { ...nextContext, transactions: delivered.transactions };
      }
      if (phase === 1 && phase1TariffLawProvider !== undefined) {
        // Capture only after jurisdiction activation and Phase-1 deliveries.
        capturedPhase1Tariffs = capturePhase7ImportTariffsAtPhase1(
          world, nextContext, phase1TariffLawProvider,
        );
        nextContext = {
          ...nextContext,
          phase1ImportTariffs: {
            tick: capturedPhase1Tariffs.tick,
            ratesByDestinationStateGood: new Map(
              capturedPhase1Tariffs.ratesByDestinationStateGood,
            ),
          },
        };
      }
      if (phase === 1 && phase1TradeLawProvider !== undefined) {
        // Phase-1 law sees the activated jurisdictions after due deliveries.
        capturedPhase1TradeLaw = capturePhase7DirectedTradePermissionsAtPhase1(
          world, nextContext, phase1TradeLawProvider,
        );
        nextContext = {
          ...nextContext,
          phase1DirectedTradePermissions: copyTradeLaw(capturedPhase1TradeLaw),
        };
      }
      if (phase === 1 && phase1ConsumptionTaxProvider !== undefined) {
        capturedPhase1ConsumptionTaxes = capturePhase7ConsumptionTaxesAtPhase1(
          world, nextContext, phase1ConsumptionTaxProvider,
        );
        nextContext = {
          ...nextContext,
          phase1ConsumptionTaxes: copyConsumptionTaxes(capturedPhase1ConsumptionTaxes),
        };
      }
      return { world, context: nextContext };
    },
  );
  // Include the final observer. A matching closing map alone cannot prove
  // that paid lots which left the registry have retained their receipts.
  if (result.reconciliationErrors === null) {
    assertShipmentRegistry(inTransit, result.world.shipments);
    if (!sameEvidenceValue(dispatches, result.context.phase7DispatchedShipments) ||
        !sameEvidenceValue(deliveries, result.context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY"))) {
      throw new Error("M5 shipment dispatch or delivery evidence changed");
    }
    // Preserve identity for the public no-op path without exposing the
    // caller's shipment map to mutable callbacks during execution.
    if (result.world === isolatedOpening) {
      assertShipmentRegistry(inTransit, openingWorld.shipments);
      return { ...result, world: openingWorld };
    }
  }
  return result;
}

/**
 * M5/#673: Phase-7/8 integration of the SAME authoritative post-procurement
 * intent projection. Route eligibility, price policy, FX promises and capacity
 * remain owned by their separate, explicit Phase-1/6/7 sources.
 *
 * Neither Phase-7 residuals nor Phase-8 MAIN budgets are caller-controlled:
 * even JavaScript callers passing extra forged fields cannot replace the
 * Phase-2/4/5 realized evidence from the current post-transition tick.
 */
export type Phase7CanonicalIntakeTickDispatch = {
  /** Optional only with explicit canonical fresh-tick capacity derivation. */
  readonly remainingCargoWeightByLink?: Phase7LiveTickDispatch["remainingCargoWeightByLink"];
} & (
  | { readonly fxReservationByLotOrdinal: ReadonlyMap<number, FxReservation>;
      readonly autoReserveFx?: never }
  | { readonly autoReserveFx: true; readonly fxReservationByLotOrdinal?: never }
);

export interface Phase7CanonicalIntakeTickRequest {
  readonly policy: Phase7LiveTickPolicy;
  readonly plan: Omit<
    Phase7LiveWorldPlanInput,
    "residualIntents" | "fxPairIdByTradePlanId" | "fxOutputByPairCurrency"
  > & {
    /** Optional only in the canonical auto-resolution path. */
    readonly fxPairIdByTradePlanId?: Phase7LiveWorldPlanInput["fxPairIdByTradePlanId"];
    /** Optional only when autoDeriveCanonicalFxOutputBudgets is selected. */
    readonly fxOutputByPairCurrency?: Phase7LiveWorldPlanInput["fxOutputByPairCurrency"];
  };
  readonly dispatch: Phase7CanonicalIntakeTickDispatch;
  /** Opt-in: derive eligible route/good set and legal/physical caps from
   * frozen Phase-1 permissions and the SAME post-Phase-4 canonical residuals.
   * Without this, the legacy explicit-route request stays backward-compatible. */
  readonly authorizedRouteDiscovery?: {
    /** Omit only when the current tick captures law via phase1TradeLawProvider. */
    readonly permissions?: Phase7FrozenDirectedTradePermissions;
    /** Construct route scoring templates solely from frozen legal discovery and
     * live residual intents. Must supply NO external opportunityQuotes. Prices,
     * fees, taxes and FX are hydrated later from their canonical owners. */
    readonly autoGenerateCanonicalRouteQuotes?: true;
    /** Resolve FX pair identities from live issuer-owned pools only when a
     * unique pool exists for each cross-currency opportunity. Missing or
     * multiple reverse-oriented pools fail closed: do not guess a preference.
     * The separate Phase-7 FX output budget remains externally owned. */
    readonly autoResolveCanonicalFxPairs?: true;
    /** Use only persisted pool liquidity, not a caller-provided FX budget.
     * Requires canonical pair discovery plus strict automatic reservations;
     * no other tick-local uncommitted FX promises may be supplied. */
    readonly autoDeriveCanonicalFxOutputBudgets?: true;
    /** Derive full fresh-tick physical cargo capacity from the live directed
     * links, never from externally asserted residuals. Reject any earlier
     * same-tick dispatch, whose booked cargo cannot safely be reconstructed
     * from surviving in-transit goods or a zero-travel delivery. */
    readonly autoDeriveCanonicalCargoCapacity?: true;
  };
}

export type Phase7CanonicalIntakeTickRequestBuilder = (
  world: WorldState,
  context: TickContext,
) => Phase7CanonicalIntakeTickRequest | null;

/**
 * Bind authentic Phase-2/4/5 intent and realized Phase-4 allocation evidence
 * immediately before planning and dispatch. The resulting intent set serves
 * BOTH interregional matching and subsequent local Phase-8 clearing.
 *
 * Opt-in until the Phase-1 directed route/goods legality builder is wired:
 * callers must still supply legal opportunity quotes, policy, FX/capacity and
 * explicit no-trade decisions. Missing canonical intake data fails closed;
 * a null route request means no Phase-7 dispatch and leaves the normal
 * Phase-8 handler responsible for its own no-trade local intents.
 *
 * Optional canonicalPhase6PriceConfig binds the current-tick authoritative
 * Phase-2/4/5 post-procurement residuals to Phase-6 prices before Phase-7
 * quoting. The caller still owns the economic price parameters, not prices.
 */
export function executeM5CanonicalIntakeTradeTick(
  openingWorld: WorldState,
  tickNumber: number,
  handler: PhaseHandler,
  applyPhaseTransition: PhaseWorldTransition,
  buildPhase7RouteRequest: Phase7CanonicalIntakeTickRequestBuilder,
  observePhaseTransition?: PhaseWorldTransitionObserver,
  phase1TariffLawProvider?: Phase7Phase1TariffLawProvider,
  phase1TradeLawProvider?: Phase7Phase1TradeLawProvider,
  phase1ConsumptionTaxProvider?: TaxPolicyProvider,
  canonicalPhase6PriceConfig?: Phase6PriceConfig,
  captureOriginalFxDemand?: (flows: ReadonlyMap<number, Phase7DesiredFxFlow>) => void,
): StatefulTickExecutionResult {
  const phaseHandler = canonicalPhase6PriceConfig === undefined
    ? handler
    : composePhaseHandlers(
      handler, createPhase6CanonicalPostProcurementPriceHandler(canonicalPhase6PriceConfig),
    );
  return executeM5LiveQuotedTradeTick(
    openingWorld, tickNumber, phaseHandler, applyPhaseTransition,
    (world, context) => {
      // Copy BEFORE calling the untrusted builder; it can mutate its context.
      const trustedLaw = phase1TradeLawProvider === undefined ||
        context.phase1DirectedTradePermissions === undefined
        ? undefined : copyTradeLaw(context.phase1DirectedTradePermissions);
      const request = buildPhase7RouteRequest(world, context);
      if (request === null) return null;
      if (phase1TradeLawProvider !== undefined) {
        if (request.authorizedRouteDiscovery === undefined) {
          throw new Error("Captured Phase-1 trade law requires canonical route discovery");
        }
        if (request.authorizedRouteDiscovery.permissions !== undefined) {
          throw new Error("Caller cannot replace captured Phase-1 trade permissions");
        }
      } else if (request.authorizedRouteDiscovery !== undefined &&
          request.authorizedRouteDiscovery.permissions === undefined) {
        throw new Error("Route discovery requires explicit Phase-1 law without provider");
      }
      const intake = derivePhase7PostProcurementIntents(world, context);
      const autoRoutes =
        request.authorizedRouteDiscovery?.autoGenerateCanonicalRouteQuotes === true;
      if (autoRoutes && (!Array.isArray(request.plan.opportunityQuotes) ||
          request.plan.opportunityQuotes.length !== 0)) {
        throw new Error("Phase-7 canonical quote generation cannot accept external route quotes");
      }
      const discovered = request.authorizedRouteDiscovery === undefined
        ? undefined
        : bindPhase7DiscoveredRouteQuotes(
          world, context, intake.residualIntents,
          trustedLaw ?? request.authorizedRouteDiscovery.permissions!,
          request.plan.infrastructureFactors,
          autoRoutes ? null : request.plan.opportunityQuotes,
        );
      const discoverFx = request.authorizedRouteDiscovery?.autoResolveCanonicalFxPairs === true;
      const discoverFxBudgets =
        request.authorizedRouteDiscovery?.autoDeriveCanonicalFxOutputBudgets === true;
      if (discoverFx && request.plan.fxPairIdByTradePlanId !== undefined) {
        throw new Error("Phase-7 canonical FX discovery cannot accept a caller FX pair map");
      }
      if (discoverFxBudgets) {
        if (!discoverFx || request.dispatch.autoReserveFx !== true) {
          throw new Error("Phase-7 canonical FX output discovery requires canonical pairs and auto reservations");
        }
        if (request.plan.fxOutputByPairCurrency !== undefined) {
          throw new Error("Phase-7 canonical FX output discovery cannot accept a caller FX budget");
        }
      }
      const discoveredFxPairs = discoverFx
        ? derivePhase7UnambiguousCanonicalFxPairs(world, discovered!.opportunityQuotes)
        : undefined;
      const fxPairIdByTradePlanId = discoveredFxPairs ?? request.plan.fxPairIdByTradePlanId;
      if (fxPairIdByTradePlanId === undefined) {
        throw new Error("Phase-7 canonical intake requires explicit or discovered FX pair identity");
      }
      const fxOutputByPairCurrency = discoverFxBudgets
        ? derivePhase7CanonicalFxOutputBudgets(
          world, discovered!.opportunityQuotes, fxPairIdByTradePlanId,
        )
        : request.plan.fxOutputByPairCurrency;
      if (!(fxOutputByPairCurrency instanceof Map)) {
        throw new Error("Phase-7 canonical intake requires explicit or discovered FX output budgets");
      }
      const autoCargo = request.authorizedRouteDiscovery?.autoDeriveCanonicalCargoCapacity === true;
      if (autoCargo && request.dispatch.remainingCargoWeightByLink !== undefined) {
        throw new Error("Phase-7 canonical cargo discovery cannot accept caller cargo residuals");
      }
      if (!autoCargo && !(request.dispatch.remainingCargoWeightByLink instanceof Map)) {
        throw new Error("Phase-7 canonical intake requires explicit cargo residuals or canonical cargo discovery");
      }
      const remainingCargoWeightByLink = autoCargo
        ? derivePhase7CanonicalCargoResiduals(
          world, context, request.plan.infrastructureFactors,
          discovered!.eligibleDirectedLinkIdsAtPhase1,
        )
        : discovered === undefined
          ? request.dispatch.remainingCargoWeightByLink!
          : bindPhase7DiscoveredCargoCapacity(
            world, request.plan.infrastructureFactors,
            discovered.eligibleDirectedLinkIdsAtPhase1,
            request.dispatch.remainingCargoWeightByLink!,
          );
      return {
        policy: request.policy,
        plan: {
          ...request.plan,
          ...(discovered === undefined ? {} : discovered),
          fxPairIdByTradePlanId,
          fxOutputByPairCurrency,
          residualIntents: intake.residualIntents,
        },
        dispatch: {
          ...request.dispatch, remainingCargoWeightByLink,
          phase8MainIntents: intake.phase8MainIntents,
        },
      };
    },
    observePhaseTransition,
    phase1TariffLawProvider,
    phase1TradeLawProvider,
    phase1ConsumptionTaxProvider,
    captureOriginalFxDemand,
  );
}
