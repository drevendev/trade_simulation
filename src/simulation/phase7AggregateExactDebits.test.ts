/** M5 #1296: independently exercise each cumulative regional budget owner. */
import { describe, expect, it } from "vitest";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { CohortId, GoodId, ProductionUnitId, RegionId, TransportLinkId } from "../domain/id";
import { createMarketIntentId } from "./marketIntent";
import { phase7BuyerActorCashKey, phase7SellerEndpointKey, type Phase7ActorResidualIntent } from "./phase7IntentMatching";
import type { Phase7CandidateEvidence } from "./tradeCandidateSelection";
import { EXACT_ZERO, exactAdd, exactCompare, exactFromNumber } from "../domain/exactStockAmount";
import {
  phase7FxOutputKey, phase7RegionCashKey, phase7RegionGoodKey,
  reservePhase7AggregateTrades, previewPhase7JointPreFxActorDemand,
  type Phase7AggregateReservationRequest, type Phase7JointActorInputs,
} from "./phase7AggregateReservation";
import { buildInitialWorld, type TransportLinkState } from "./worldState";

const config = createDefaultSimulationConfig();
const baseline = buildInitialWorld(baselineScenario, baselineDefinitionPack, config, 77);
const targets = ["export stock", "import demand", "buyer cash", "cargo weight", "FX pool output"] as const;
type Target = typeof targets[number];
const opening = 1e16;
const firstDebit = opening - 10_000_000;

function fixture(target: Target, tail: number, initial = opening, debits = [firstDebit, tail, tail]) {
  const foreign = target === "FX pool output";
  const base = [...baseline.transportLinks.values()].find(link =>
    (baseline.regions.get(link.fromRegionId)!.settlementCurrencyId !==
     baseline.regions.get(link.toRegionId)!.settlementCurrencyId) === foreign)!;
  const source = baseline.regions.get(base.fromRegionId)!;
  const destination = baseline.regions.get(base.toRegionId)!;
  const regions = new Map(baseline.regions);
  const links = new Map<TransportLinkId, TransportLinkState>();
  const supply = new Map<string, number>();
  const demand = new Map<string, number>();
  const cash = new Map<string, number>();
  const fx = new Map<string, number>();
  const requests: Phase7AggregateReservationRequest[] = [];

  const quantityTarget = target === "export stock" || target === "import demand";
  // Different counterparties isolate stock from demand. Different goods isolate
  // cash/cargo/FX from regional quantity budgets. Only the selected key has a
  // large opening balance followed by two small debits.
  for (const [i, debit] of debits.entries()) {
    const quantity = quantityTarget ? debit : 1;
    const originId = (target === "export stock" || target === "cargo weight"
      ? "region:aggregate-test-source" : "region:aggregate-test-source-" + i) as RegionId;
    const destinationId = (target === "import demand" || target === "buyer cash" ||
      target === "cargo weight"
      ? "region:aggregate-test-destination" : "region:aggregate-test-destination-" + i) as RegionId;
    regions.set(originId, { ...source, regionId: originId });
    regions.set(destinationId, { ...destination, regionId: destinationId });
    const goodId = (quantityTarget ? "good:wood" : "good:aggregate-test-" + i) as GoodId;
    const linkId = ("link:aggregate-test-" + (target === "cargo weight" ? 0 : i)) as TransportLinkId;
    links.set(linkId, {
      ...base, linkId, fromRegionId: originId, toRegionId: destinationId,
      seed: { ...base.seed, condition: 1, baseCapacity: target === "cargo weight" ? initial : quantity },
    });

    // This is a pure, pre-priced planning seam, not a dispatch scenario.
    // Zero landed cost isolates a shared demand key from shared cash arithmetic.
    const unitCost = target === "buyer cash" ? debit : target === "import demand" ? 0 : 1;
    const weight = target === "cargo weight" ? debit : 1;
    const invoice = foreign ? debit : 1;
    const stockKey = phase7RegionGoodKey(originId, goodId);
    const demandKey = phase7RegionGoodKey(destinationId, goodId);
    const cashKey = phase7RegionCashKey(destinationId, destination.settlementCurrencyId);
    supply.set(stockKey, target === "export stock" ? initial : quantity);
    demand.set(demandKey, target === "import demand" ? initial : quantity);
    cash.set(cashKey, target === "buyer cash" ? initial : (cash.get(cashKey) ?? 0) + quantity * unitCost);
    const pair = "fx:aggregate-test";
    if (foreign) fx.set(phase7FxOutputKey(pair, source.settlementCurrencyId), initial);

    requests.push({
      candidate: {
        tradePlanId: "aggregate-test-" + i, linkId, goodId,
        originRegionId: originId, destinationRegionId: destinationId,
        sourceCurrencyId: source.settlementCurrencyId,
        destinationCurrencyId: destination.settlementCurrencyId,
        sourceSellerNetUnitPrice: invoice, destinationReferenceNetUnitPrice: 1,
        estimatedTransportUnitCostDest: 0, estimatedTariffRate: 0,
        estimatedFxInputPerSourceCurrency: 1, shortageRateDestination: 0,
        score: debits.length - i, maximumOwnQuantity: quantity,
      },
      cargoWeightPerUnit: weight, landedGrossUnitCostDest: unitCost,
      ...(foreign ? { fxPoolPairId: pair } : {}),
    });
  }

  const budgets = {
    exportableByOriginGood: supply, importDemandByDestinationGood: demand,
    buyerCashByDestinationCurrency: cash, fxOutputByPairCurrency: fx,
  };
  const input = { regions, links, requests, budgets };
  const before = structuredClone(input);
  const run = (reverse = false) => {
    const ordered = [...links];
    if (reverse) ordered.reverse();
    return reservePhase7AggregateTrades(
      { regions, transportLinks: new Map(ordered) }, config,
      reverse ? [...requests].reverse() : requests, budgets,
      new Map(ordered.map(([id]) => [id, 1])), new Set(ordered.map(([id]) => id)),
    );
  };
  return { run, input, before };
}

function exactSum(values: readonly number[]) {
  return values.reduce((total, value) => exactAdd(total, exactFromNumber(value)), EXACT_ZERO);
}

describe("M5 #1296 exact cumulative regional reservations", () => {
  it.each(targets)("rejects sub-epsilon exact overbooking of %s", target => {
    const lots = [0.125, 0.125, 0.1, 0.4, 0.25];
    expect(lots.reduce((remaining, lot) => remaining - lot, 1)).toBe(0);
    expect(exactCompare(exactSum(lots), exactFromNumber(1))).toBeGreaterThan(0);
    const { run, input, before } = fixture(target, 0, 1, lots);
    for (const reverse of [false, true]) {
      expect(() => run(reverse)).toThrow(target + " exact reservation exceeds opening budget");
      expect(input).toEqual(before);
    }
  });

  for (const { name, lots, accepted, comparison } of [
    { name: "exact saturation", lots: [0.125, 0.125, 0.125, 0.375, 0.25],
      accepted: [0.125, 0.125, 0.125, 0.375, 0.25], comparison: 0 },
    { name: "under capacity", lots: [0.125, 0.125, 0.25, 0.25],
      accepted: [0.125, 0.125, 0.25, 0.25], comparison: -1 },
    { name: "clipped last lot", lots: [0.125, 0.125, 0.25, 0.75],
      accepted: [0.125, 0.125, 0.25, 0.5], comparison: 0 },
    { name: "sub-epsilon below opening", lots: [0.1, 0.2, 0.7],
      accepted: [0.1, 0.2, 0.7], comparison: -1 },
  ]) {
    it.each(targets)("accepts " + name + " for %s", target => {
      const { run, input, before } = fixture(target, 0, 1, lots);
      const result = run();
      expect(result.reservations.map(r => r.refusal)).toEqual(lots.map(() => null));
      const actual = result.reservations.map(r => target === "buyer cash" ? r.buyerCashReservedDest
        : target === "FX pool output" ? r.fxPoolOutputReservedSource
        : target === "cargo weight" ? r.cargoWeightReserved : r.allocatedQuantity);
      expect(actual).toEqual(accepted);
      expect(Math.sign(exactCompare(exactSum(actual), exactFromNumber(1)))).toBe(comparison);
      expect(run(true)).toEqual(result);
      expect(input).toEqual(before);
    });
  }

  it.each(targets)("rejects masked cumulative precision drift in %s", target => {
    const { run, input, before } = fixture(target, 0.3);
    const smallOpening = opening - firstDebit;
    const closing = (smallOpening - 0.3) - 0.3;
    expect(Math.abs(smallOpening - (smallOpening - 0.3) - 0.3)).toBeLessThan(1e-9);
    expect(Math.abs(smallOpening - closing - 0.6)).toBeGreaterThan(1e-9);
    expect(opening - closing).toBe(firstDebit + 0.3 + 0.3);
    for (const reverse of [false, true]) {
      expect(() => run(reverse)).toThrow(target + " cumulative reservation lost numeric precision");
      expect(input).toEqual(before);
    }
  });

  it.each(targets)("accepts exact fractional debits in %s with deterministic replay", target => {
    const { run, input, before } = fixture(target, 0.25);
    const result = run();
    expect(result.reservations.map(r => [r.tradePlanId, r.refusal])).toEqual([
      ["aggregate-test-0", null], ["aggregate-test-1", null], ["aggregate-test-2", null],
    ]);
    const remaining = {
      "export stock": result.remainingExportableByOriginGood,
      "import demand": result.remainingImportDemandByDestinationGood,
      "buyer cash": result.remainingBuyerCashByDestinationCurrency,
      "cargo weight": result.remainingCargoWeightByLink,
      "FX pool output": result.remainingFxOutputByPairCurrency,
    }[target];
    expect([...remaining.values()]).toEqual([9_999_999.5]);
    expect(run(true)).toEqual(result);
    expect(input).toEqual(before);
  });
});

// Full joint-wrapper witness: distinct actors isolate the four regional owners.
// Pre-FX demand deliberately ignores the FX output balance, which remains zero.
const jointTargets = ["export stock", "import demand", "buyer cash", "cargo weight"] as const;
type JointTarget = typeof jointTargets[number];

function jointFixture(target: JointTarget, quantities: readonly number[], lastActorLimit?: number) {
  const base = [...baseline.transportLinks.values()].find(link =>
    baseline.regions.get(link.fromRegionId)!.settlementCurrencyId !==
    baseline.regions.get(link.toRegionId)!.settlementCurrencyId)!;
  const source = baseline.regions.get(base.fromRegionId)!;
  const destination = baseline.regions.get(base.toRegionId)!;
  const regions = new Map(baseline.regions);
  const links = new Map<TransportLinkId, TransportLinkState>();
  const regional = {
    exportableByOriginGood: new Map<string, number>(),
    importDemandByDestinationGood: new Map<string, number>(),
    buyerCashByDestinationCurrency: new Map<string, number>(),
    fxOutputByPairCurrency: new Map<string, number>(),
  };
  const actors = new Map<string, Phase7JointActorInputs>();
  const actorBudgets = {
    sellerExportableByEndpoint: new Map<string, number>(),
    buyerCashByActorCurrency: new Map<string, number>(),
  };
  const quotes: Phase7CandidateEvidence[] = [];
  const pairs = new Map<string, string>();
  const pair = "fx:joint-hard-bounds";
  regional.fxOutputByPairCurrency.set(phase7FxOutputKey(pair, source.settlementCurrencyId), 0);

  for (const [i, quantity] of quantities.entries()) {
    const planId = "joint-hard-bound-" + i;
    const originId = ("region:joint-source-" +
      (target === "export stock" || target === "cargo weight" ? 0 : i)) as RegionId;
    const destinationId = ("region:joint-destination-" +
      (target === "import demand" || target === "buyer cash" || target === "cargo weight" ? 0 : i)) as RegionId;
    const goodId = (target === "export stock" || target === "import demand"
      ? "good:wood" : "good:joint-hard-bound-" + i) as GoodId;
    const linkId = ("link:joint-hard-bound-" + (target === "cargo weight" ? 0 : i)) as TransportLinkId;
    regions.set(originId, { ...source, regionId: originId });
    regions.set(destinationId, { ...destination, regionId: destinationId });
    links.set(linkId, { ...base, linkId, fromRegionId: originId, toRegionId: destinationId,
      seed: { ...base.seed, condition: 1, baseCapacity: target === "cargo weight" ? 1 : 8 } });
    regional.exportableByOriginGood.set(phase7RegionGoodKey(originId, goodId), target === "export stock" ? 1 : 8);
    regional.importDemandByDestinationGood.set(phase7RegionGoodKey(destinationId, goodId), target === "import demand" ? 1 : 8);
    regional.buyerCashByDestinationCurrency.set(
      phase7RegionCashKey(destinationId, destination.settlementCurrencyId), target === "buyer cash" ? 1 : 8);
    quotes.push({
      planId, linkId, originRegionId: originId, destinationRegionId: destinationId, goodId,
      authorizedAtPhase1: true, exportableQuantity: quantity, residualImportDemandQuantity: quantity,
      buyerRemainingBudgetDest: quantity, cargoWeightPerUnit: 1, landedGrossUnitCostDest: 1,
      sourceSellerNetUnitPrice: 1, destinationReferenceGrossUnitPrice: 2,
      destinationReferenceNetUnitPrice: 2, estimatedTransportUnitCostDest: 0,
      estimatedTariffRate: 0, estimatedFxInputPerSourceCurrency: 1,
      shortageRateDestination: (quantities.length - i) / (quantities.length + 1), fxFeasibleQuantity: 0,
    });
    const sellerLimit = i === quantities.length - 1 && lastActorLimit !== undefined
      ? lastActorLimit : quantity;
    const seller: Phase7ActorResidualIntent = { residualQuantity: sellerLimit, intent: {
      id: createMarketIntentId("mi:joint-seller-" + i),
      actor: { type: "PRODUCTION_UNIT", productionUnitId: ("pu:joint-seller-" + i) as ProductionUnitId },
      regionId: originId, goodId, side: "SELL", purpose: "INVENTORY_REBALANCE",
      desiredQuantity: quantity, minimumReserveQuantity: 0, inventoryBucket: "OUTPUT", sourcePlanId: planId,
    }};
    const buyer: Phase7ActorResidualIntent = { residualQuantity: quantity, remainingBuyerSpend: quantity, intent: {
      id: createMarketIntentId("mi:joint-buyer-" + i),
      actor: { type: "COHORT", cohortId: ("coh:joint-buyer-" + i) as CohortId },
      regionId: destinationId, goodId, side: "BUY", purpose: "CONSUMPTION",
      desiredQuantity: quantity, maxSpend: quantity, sourcePlanId: planId,
    }};
    actors.set(planId, { sellers: [seller], buyers: [buyer] });
    actorBudgets.sellerExportableByEndpoint.set(phase7SellerEndpointKey(seller.intent), sellerLimit);
    actorBudgets.buyerCashByActorCurrency.set(
      phase7BuyerActorCashKey(buyer.intent.actor, destination.settlementCurrencyId), quantity);
    pairs.set(planId, pair);
  }

  const policy = { tradeProfitWeight: 0, shortageWeight: 1, minimumTradeScore: 0,
    maximumShortagePremiumShare: 0 };
  const input = { regions, links, regional, actors, actorBudgets, quotes, pairs, policy };
  const before = structuredClone(input);
  const run = (reverse = false) => {
    const ordered = [...links];
    if (reverse) ordered.reverse();
    return previewPhase7JointPreFxActorDemand(
      { regions, transportLinks: new Map(ordered) }, config,
      reverse ? [...quotes].reverse() : quotes, regional,
      new Map(ordered.map(([id]) => [id, 1])), new Set(ordered.map(([id]) => id)),
      policy, reverse ? new Map([...pairs].reverse()) : pairs,
      reverse ? new Map([...actors].reverse()) : actors, actorBudgets);
  };
  return { run, input, before };
}

describe("M5 #1296 joint hard-bound fixtures through the real actor matcher", () => {
  const overbooked = [0.125, 0.125, 0.1, 0.4, 0.25];
  it.each(jointTargets)("refuses exact overbooking of %s without returning lots", target => {
    expect(exactCompare(exactSum(overbooked), exactFromNumber(1))).toBeGreaterThan(0);
    const { run, input, before } = jointFixture(target, overbooked);
    for (const reverse of [false, true]) {
      expect(() => run(reverse)).toThrow(target + " exact reservation exceeds opening budget");
      expect(input).toEqual(before);
    }
  });

  for (const { name, requested, accepted, comparison, actorLimit } of [
    { name: "exact saturation", requested: [0.125, 0.125, 0.125, 0.375, 0.25],
      accepted: [0.125, 0.125, 0.125, 0.375, 0.25], comparison: 0, actorLimit: undefined },
    { name: "underfill", requested: [0.125, 0.125, 0.25, 0.25],
      accepted: [0.125, 0.125, 0.25, 0.25], comparison: -1, actorLimit: undefined },
    { name: "regional clipping", requested: [0.125, 0.125, 0.25, 0.75],
      accepted: [0.125, 0.125, 0.25, 0.5], comparison: 0, actorLimit: undefined },
    { name: "sub-epsilon underfill", requested: [0.1, 0.2, 0.7],
      accepted: [0.1, 0.2, 0.7], comparison: -1, actorLimit: undefined },
    { name: "actor clipping prevents otherwise excessive debit", requested: overbooked,
      accepted: [0.125, 0.125, 0.1, 0.4, 0.125], comparison: -1, actorLimit: 0.125 },
  ]) {
    it.each(jointTargets)("accepts " + name + " for %s", target => {
      const { run, input, before } = jointFixture(target, requested, actorLimit);
      const result = run();
      expect(result.map(lot => [lot.tradePlanId, lot.desiredQuantity])).toEqual(
        accepted.map((quantity, i) => ["joint-hard-bound-" + i, quantity]));
      expect(Math.sign(exactCompare(exactSum(result.map(lot => lot.desiredQuantity)), exactFromNumber(1))))
        .toBe(comparison);
      expect(Object.isFrozen(result)).toBe(true);
      expect(result.every(lot => Object.isFrozen(lot))).toBe(true);
      expect(run(true)).toEqual(result);
      expect(input).toEqual(before);
    });
  }
});
