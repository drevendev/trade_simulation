/**
 * M5 / #674: one fail-atomic delivery boundary for already-paid shipments.
 *
 * Phase 1 accepts shipments dispatched on an earlier tick, Phase-7 close only
 * same-tick zero-travel shipments. No new sale, FX, tariff or transport fee is
 * posted on delivery: ownership transferred at dispatch. The caller publishes
 * both the returned WorldState and journal together, never an intermediate state.
 */
import { actorRefKey } from "../domain/genesisLedger";
import {
  EXACT_ZERO, exactAdd, exactCompare, exactFromNumber, exactNegate, exactSubtract,
  type ExactStockAmount,
} from "../domain/exactStockAmount";
import type { GoodId, ShipmentId } from "../domain/id";
import { readMarketActorInventory } from "./marketSettlementTransition";
import { validateTradeShipmentRegistry, type TradeShipmentState } from "./tradeShipmentState";
import {
  createTransactionBundleId, createTransactionId, type EconomicTransaction,
} from "./tickOrchestrator";
import type { WorldState } from "./worldState";

export interface ShipmentDeliveryRequest {
  readonly tick: number;
  readonly phase: 1 | 7;
  readonly priorTransactions: readonly EconomicTransaction[];
}
export interface ShipmentDeliveryResult {
  readonly world: WorldState;
  readonly deliveredShipmentIds: readonly ShipmentId[];
  readonly newTransactions: readonly EconomicTransaction[];
  readonly transactions: readonly EconomicTransaction[];
}

function fail(reason: string): never {
  throw new Error("M5 shipment delivery: " + reason);
}

/** Credit exactly the dispatch-frozen beneficial owner's named stock bucket. */
function creditBuyer(world: WorldState, shipment: TradeShipmentState, epsilon: number): WorldState {
  const actor = shipment.beneficialOwner;
  const bucket = shipment.destinationInventoryBucket;
  const before = readMarketActorInventory(world, actor, bucket, "buyer");
  const initial = before.get(shipment.goodId) ?? 0;
  const closing = initial + shipment.quantity;
  const observed = closing - initial;
  if (!Number.isFinite(initial) || initial < 0 || !Number.isFinite(closing) ||
      closing <= initial || !Number.isFinite(observed) ||
      Math.abs(observed - shipment.quantity) > epsilon) {
    return fail("destination goods credit loses quantity precision or overflows");
  }
  const updated = new Map(before).set(shipment.goodId, closing);
  switch (actor.type) {
    case "COHORT": {
      if (bucket !== "GENERAL") return fail("cohort requires GENERAL destination stock");
      const cohort = world.cohorts.get(actor.cohortId);
      if (!cohort) return fail("missing destination cohort");
      return { ...world, cohorts: new Map(world.cohorts).set(actor.cohortId, {
        ...cohort, householdInventory: updated,
      }) };
    }
    case "STATE": {
      if (bucket !== "GENERAL") return fail("State requires GENERAL destination stock");
      const state = world.states.get(actor.stateId);
      if (!state) return fail("missing destination State");
      return { ...world, states: new Map(world.states).set(actor.stateId, {
        ...state, publicInventory: updated,
      }) };
    }
    case "PRODUCTION_UNIT": {
      const unit = world.productionUnits.get(actor.productionUnitId);
      if (!unit) return fail("missing destination ProductionUnit");
      if (bucket === "GENERAL") return fail("ProductionUnit requires named stock bucket");
      const field = bucket === "INPUT" ? "inputInventory"
        : bucket === "OUTPUT" ? "outputInventory" : "investmentInventory";
      return { ...world, productionUnits: new Map(world.productionUnits).set(
        actor.productionUnitId, { ...unit, [field]: updated },
      ) };
    }
    default:
      return fail("beneficial owner has no goods inventory");
  }
}

/**
 * Deterministic due-order: arrivalTick, then persistent shipment ID.
 * An overdue shipment or a wrong-phase arrival is a sequencing defect, never
 * a silent skip. An empty due set is a no-op. No caller-owned map is mutated.
 */
export function deliverDueTradeShipments(
  world: WorldState, request: ShipmentDeliveryRequest,
): ShipmentDeliveryResult {
  if (!Number.isSafeInteger(request.tick) || request.tick < 0 ||
      (request.phase !== 1 && request.phase !== 7) ||
      !Array.isArray(request.priorTransactions)) {
    return fail("invalid tick, phase or committed journal");
  }
  // NumericConfig.quantityEpsilon is optional for historic fixtures. The
  // persisted-cargo validator and Phase-7 dispatch use the canonical 1e-9
  // default; Phase-1/7 delivery must use that same precision boundary.
  const epsilon = world.simulationConfig.numeric.quantityEpsilon ?? 1e-9;
  if (!Number.isFinite(epsilon) || epsilon <= 0) {
    return fail("invalid canonical quantity precision");
  }
  const registry = world.shipments;
  if (!(registry instanceof Map)) return fail("missing canonical shipment registry");
  validateTradeShipmentRegistry(world);
  const due: TradeShipmentState[] = [];
  for (const shipment of registry.values()) {
    // Phase 1 sees only shipments dispatched on prior ticks. New same-tick
    // cargo cannot exist until Phase-7 dispatch has actually committed.
    if (shipment.departureTick > request.tick ||
        (request.phase === 1 && shipment.departureTick === request.tick)) {
      return fail("shipment exists before its dispatch phase (Phase-7 close)");
    }
    if (shipment.arrivalTick < request.tick) return fail("overdue shipment was not delivered");
    if (shipment.arrivalTick !== request.tick) continue;
    if (request.phase === 1 && shipment.departureTick >= request.tick) {
      return fail("same-tick shipment must be delivered in Phase-7 close");
    }
    if (request.phase === 7 && shipment.departureTick !== request.tick) {
      return fail("earlier-tick shipment must be delivered in Phase 1");
    }
    due.push(shipment);
  }
  due.sort((a, b) => a.arrivalTick - b.arrivalTick ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // Each journal transaction ID identifies exactly one economic effect, even
  // when legitimate money/physical legs share a transaction bundle.
  const priorIds = new Set<string>();
  for (const transaction of request.priorTransactions) {
    // Phase-7 dispatch validates journal identity before money or goods
    // settlement. Apply the same fail-closed boundary to Phase-1/7 arrival:
    // malformed historical IDs must never be carried into a delivery receipt.
    if (!transaction || typeof transaction.transactionId !== "string" ||
        !transaction.transactionId.startsWith("tx:") ||
        transaction.transactionId.slice(3).trim().length === 0) {
      return fail("malformed prior transaction identity");
    }
    if (priorIds.has(transaction.transactionId)) {
      return fail("duplicate prior transaction identity");
    }
    // A prior journal is untrusted persisted evidence, not just a set of IDs.
    // Never publish a cargo receipt alongside an impossible tick/phase, missing
    // economic kind, or nonfinite amount. Earlier ticks may carry any phase;
    // this tick may only carry effects from completed phases.
    if (!Number.isSafeInteger(transaction.tick) || transaction.tick < 0 ||
        transaction.tick > request.tick ||
        !Number.isSafeInteger(transaction.phase) ||
        transaction.phase < 0 || transaction.phase > 15 ||
        (transaction.tick === request.tick && transaction.phase > request.phase) ||
        typeof transaction.type !== "string" || transaction.type.trim().length === 0 ||
        typeof transaction.amount !== "number" || !Number.isFinite(transaction.amount) ||
        transaction.amount < 0) {
      return fail("malformed prior transaction record");
    }
    // EconomicTransaction represents transfer magnitudes, not signed deltas.
    // An optional money/goods amount, when supplied by a persisted journal,
    // must be a finite nonnegative number before any paid cargo is delivered.
    // Missing optional fields remain valid for older/other transaction kinds.
    const flowFields = [
      "quantity", "unitPrice", "moneyAmount", "grossMoneyAmount",
      "assessedTaxAmount", "taxAmount",
    ] as const;
    for (const field of flowFields) {
      const value = transaction[field];
      if (value !== undefined &&
          (typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
        return fail("malformed prior transaction flow amount: " + field);
      }
    }
    // Bundling is optional in the common EconomicTransaction schema, but any
    // supplied bundle must be a usable canonical identity.
    if (transaction.bundleId !== undefined &&
        (typeof transaction.bundleId !== "string" ||
         !transaction.bundleId.startsWith("tb:") ||
         transaction.bundleId.slice(3).trim().length === 0)) {
      return fail("malformed prior transaction bundle identity");
    }
    // Optional links identify their own committed origin/FX receipt. Their
    // branded shape is part of the persistent journal contract even when
    // the linked transaction occurred in an earlier (non-retained) tick.
    // Do not infer a same-journal existence requirement from these links.
    for (const [field, prefix] of [
      ["originatingTransactionId", "tx:"], ["fxSettlementId", "fxs:"],
    ] as const) {
      const value = transaction[field];
      if (value !== undefined &&
          (typeof value !== "string" || !value.startsWith(prefix) ||
           value.slice(prefix.length).trim().length === 0)) {
        return fail("malformed prior transaction linked identity: " + field);
      }
    }
    priorIds.add(transaction.transactionId);
  }
  const priorBundles = new Set(request.priorTransactions.map(tx => tx.bundleId));
  const tolerance = exactFromNumber(epsilon);
  const negativeTolerance = exactNegate(tolerance);
  const totals = new Map<string, {
    goodId: GoodId; first: number; sum: ExactStockAmount; last: number;
  }>();
  let working = world;
  const newTransactions: EconomicTransaction[] = [];
  for (const shipment of due) {
    const transactionId = createTransactionId("tx:delivery:" + shipment.id);
    const bundleId = createTransactionBundleId("tb:delivery:" + shipment.id);
    if (priorIds.has(transactionId) || priorBundles.has(bundleId)) {
      return fail("duplicate delivery transaction or bundle identity");
    }
    const key = actorRefKey(shipment.beneficialOwner) + "|" +
      shipment.destinationInventoryBucket + "|" + shipment.goodId;
    const before = readMarketActorInventory(working, shipment.beneficialOwner,
      shipment.destinationInventoryBucket, "buyer").get(shipment.goodId) ?? 0;
    const previous = totals.get(key) ?? {
      goodId: shipment.goodId, first: before, sum: EXACT_ZERO, last: before,
    };
    working = creditBuyer(working, shipment, epsilon);
    const last = readMarketActorInventory(working, shipment.beneficialOwner,
      shipment.destinationInventoryBucket, "buyer").get(shipment.goodId) ?? 0;
    totals.set(key, { goodId: shipment.goodId, first: previous.first,
      sum: exactAdd(previous.sum, exactFromNumber(shipment.quantity)), last });
    newTransactions.push({
      tick: request.tick, phase: request.phase,
      type: "SHIPMENT_DELIVERY", transactionId, bundleId,
      destination: shipment.beneficialOwner,
      goodId: shipment.goodId, quantity: shipment.quantity,
      amount: shipment.quantity,
      sourceRegionId: shipment.originRegionId,
      destinationRegionId: shipment.destinationRegionId,
      reason: "IN_TRANSIT_TO_" + shipment.destinationInventoryBucket +
        "_STOCK:" + shipment.id,
    });
  }
  // Compare both sides as exact dyads; rounding the compensated sum or the
  // endpoint difference first can hide a cumulative physical-stock error.
  const goodDrifts = new Map<GoodId, ExactStockAmount>();
  for (const { goodId, first, last, sum } of totals.values()) {
    const observed = exactSubtract(exactFromNumber(last), exactFromNumber(first));
    const drift = exactSubtract(observed, sum);
    if (exactCompare(drift, tolerance) > 0 ||
        exactCompare(drift, negativeTolerance) < 0) {
      return fail("cumulative destination goods credit loses quantity precision");
    }
    goodDrifts.set(goodId, exactAdd(goodDrifts.get(goodId) ?? EXACT_ZERO, drift));
  }
  // MTFX-I12: independently bound signed aggregate drift per good at this
  // arrival boundary; an endpoint failure cannot be cancelled by other stock.
  for (const drift of goodDrifts.values()) {
    if (exactCompare(drift, tolerance) > 0 ||
        exactCompare(drift, negativeTolerance) < 0) {
      return fail("aggregate destination goods credit loses quantity precision");
    }
  }
  if (due.length > 0) {
    const shipments = new Map(working.shipments);
    for (const shipment of due) shipments.delete(shipment.id);
    working = { ...working, shipments };
    validateTradeShipmentRegistry(working);
  }
  return {
    world: working,
    deliveredShipmentIds: due.map(shipment => shipment.id),
    newTransactions,
    transactions: [...request.priorTransactions, ...newTransactions],
  };
}
