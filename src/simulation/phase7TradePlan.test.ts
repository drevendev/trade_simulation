/** M5 #673: candidate -> shared reservations -> real-actor intent matching. */
import { describe, expect, it } from "vitest";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { CohortId, GoodId, ProductionUnitId, TransportLinkId } from "../domain/id";
import { createMarketIntentId, type MarketIntent } from "./marketIntent";
import {
  phase7RegionCashKey, phase7RegionGoodKey,
  type Phase7AggregateBudgets,
} from "./phase7AggregateReservation";
import {
  phase7BuyerActorCashKey, phase7SellerEndpointKey,
  type Phase7ActorMatchBudgets,
  type Phase7ActorResidualIntent,
} from "./phase7IntentMatching";
import {
  preparePhase7TradePlan, preparePhase7TradePlanForQuotation,
  type Phase7PreparedTradePlanInput,
} from "./phase7TradePlan";
import type { Phase7CandidateEvidence } from "./tradeCandidateSelection";
import { buildInitialWorld } from "./worldState";
import { consumePhase7QuotedDebit, type Phase7QuotedDebitTotal } from "./phase7ActualLotQuote";
import { Phase7UnobservableQuotedDebitError } from "./phase7TradePlan";


const config = createDefaultSimulationConfig();
const base = buildInitialWorld(baselineScenario, baselineDefinitionPack, config, 77);
const originalLink = [...base.transportLinks.values()].find((link) =>
  base.regions.get(link.fromRegionId)!.settlementCurrencyId ===
  base.regions.get(link.toRegionId)!.settlementCurrencyId,
)!;
const foreignLink = [...base.transportLinks.values()].find((link) =>
  base.regions.get(link.fromRegionId)!.settlementCurrencyId !==
  base.regions.get(link.toRegionId)!.settlementCurrencyId,
)!;
if (!originalLink || !foreignLink) throw new Error("M5 fixture needs both currency routes");
const link = {
  ...originalLink,
  seed: { ...originalLink.seed, baseCapacity: 100, condition: 1 },
};
const world = { regions: base.regions, transportLinks: new Map([[link.linkId, link]]) };
const wood = "good:wood" as GoodId;
const iron = "good:iron" as GoodId;
const currency = base.regions.get(link.toRegionId)!.settlementCurrencyId;

function opportunity(name: string, goodId: GoodId, referenceGross: number): Phase7CandidateEvidence {
  return {
    planId: name, linkId: link.linkId,
    originRegionId: link.fromRegionId, destinationRegionId: link.toRegionId,
    goodId, authorizedAtPhase1: true,
    exportableQuantity: 10, residualImportDemandQuantity: 10,
    buyerRemainingBudgetDest: 10, cargoWeightPerUnit: 1,
    destinationReferenceGrossUnitPrice: referenceGross,
    landedGrossUnitCostDest: 2,
    sourceSellerNetUnitPrice: 1, destinationReferenceNetUnitPrice: referenceGross,
    estimatedTransportUnitCostDest: 1, estimatedTariffRate: 0,
    estimatedFxInputPerSourceCurrency: 1, shortageRateDestination: 0.2,
  };
}
function seller(name: string, goodId: GoodId): Phase7ActorResidualIntent {
  const intent: MarketIntent = {
    id: createMarketIntentId("mi:seller-" + name),
    actor: { type: "PRODUCTION_UNIT", productionUnitId: ("pu:" + name) as ProductionUnitId },
    regionId: link.fromRegionId, goodId, side: "SELL", purpose: "INVENTORY_REBALANCE",
    desiredQuantity: 10, minimumReserveQuantity: 0, inventoryBucket: "OUTPUT",
    sourcePlanId: "plan:seller-" + name,
  };
  return { intent, residualQuantity: 10 };
}
function buyer(name: string, goodId: GoodId): Phase7ActorResidualIntent {
  const intent: MarketIntent = {
    id: createMarketIntentId("mi:buyer-" + name),
    actor: { type: "COHORT", cohortId: ("coh:" + name) as CohortId },
    regionId: link.toRegionId, goodId, side: "BUY", purpose: "CONSUMPTION",
    desiredQuantity: 10, maxSpend: 20, sourcePlanId: "plan:buyer-" + name,
  };
  return { intent, residualQuantity: 10, remainingBuyerSpend: 20 };
}
function fixture(reverse = false): Phase7PreparedTradePlanInput {
  const high = opportunity("plan:high", wood, 20);
  const low = opportunity("plan:low", iron, 4);
  const ws = seller("high", wood), wi = seller("low", iron);
  const bw = buyer("high", wood), bi = buyer("low", iron);
  const groups = [
    [high.planId, { sellers: [ws], buyers: [bw] }],
    [low.planId, { sellers: [wi], buyers: [bi] }],
  ] as const;
  const aggregateBudgets: Phase7AggregateBudgets = {
    exportableByOriginGood: new Map([
      [phase7RegionGoodKey(link.fromRegionId, wood), 10],
      [phase7RegionGoodKey(link.fromRegionId, iron), 10],
    ]),
    importDemandByDestinationGood: new Map([
      [phase7RegionGoodKey(link.toRegionId, wood), 10],
      [phase7RegionGoodKey(link.toRegionId, iron), 10],
    ]),
    buyerCashByDestinationCurrency: new Map([
      [phase7RegionCashKey(link.toRegionId, currency), 10],
    ]),
    fxOutputByPairCurrency: new Map(),
  };
  const actorBudgets: Phase7ActorMatchBudgets = {
    sellerExportableByEndpoint: new Map([
      [phase7SellerEndpointKey(ws.intent), 10], [phase7SellerEndpointKey(wi.intent), 10],
    ]),
    buyerCashByActorCurrency: new Map([
      [phase7BuyerActorCashKey(bw.intent.actor, currency), 10],
      [phase7BuyerActorCashKey(bi.intent.actor, currency), 10],
    ]),
  };
  return {
    opportunities: reverse ? [low, high] : [high, low],
    scorePolicy: {
      tradeProfitWeight: 1, shortageWeight: 1,
      minimumTradeScore: 0.05, maximumShortagePremiumShare: 0.25,
    },
    infrastructureFactors: new Map([[link.linkId, 1]]),
    eligibleDirectedLinkIdsAtPhase1: new Set<TransportLinkId>([link.linkId]),
    aggregateBudgets, actorBudgets,
    actorsByTradePlanId: new Map(reverse ? [...groups].reverse() : groups),
  };
}
describe("M5 Phase-7 prepared deterministic trade plan (#673)", () => {
  it("ranks before reserving shared buyer cash and produces concrete owner-bound lots", () => {
    const input = fixture(true);
    const result = preparePhase7TradePlan(world, config, input);
    expect(result.rankedCandidates.map((candidate) => candidate.tradePlanId))
      .toEqual(["plan:high", "plan:low"]);
    expect(result.aggregate.reservations.map((reservation) =>
      [reservation.tradePlanId, reservation.allocatedQuantity]))
      .toEqual([["plan:high", 5], ["plan:low", 0]]);
    expect(result.actorMatches.lots.map((lot) =>
      [lot.tradePlanId, lot.sellerInventoryBucket, lot.buyerInventoryBucket, lot.quantity]))
      .toEqual([["plan:high", "OUTPUT", "GENERAL", 5]]);
    expect(result.aggregate.remainingBuyerCashByDestinationCurrency.get(
      phase7RegionCashKey(link.toRegionId, currency))).toBe(0);
    expect(input.aggregateBudgets.buyerCashByDestinationCurrency.get(
      phase7RegionCashKey(link.toRegionId, currency))).toBe(10);
    expect(input.actorBudgets.buyerCashByActorCurrency.size).toBe(2);
    expect(base.shipments?.size ?? 0).toBe(0);
  });

  it("is independent of candidate and actor-group map insertion order", () => {
    const a = preparePhase7TradePlan(world, config, fixture(false));
    const b = preparePhase7TradePlan(world, config, fixture(true));
    expect(a.rankedCandidates).toEqual(b.rankedCandidates);
    expect(a.aggregate.reservations).toEqual(b.aggregate.reservations);
    expect(a.actorMatches.lots).toEqual(b.actorMatches.lots);
  });

  it("replays the adjacent smaller concrete ceiling before quotation, without changing rank or strict matching", () => {
    const original = fixture();
    const opportunity = { ...original.opportunities[0]!, exportableQuantity: 1,
      residualImportDemandQuantity: 1 };
    const sellers = [0.03, 0.09, 0.88].map((q, i) => ({
      ...seller("fractional-" + i, wood), residualQuantity: q,
    }));
    const buyers = [0.03, 0.74, 0.23].map((q, i) => ({
      ...buyer("fractional-" + i, wood), residualQuantity: q, remainingBuyerSpend: q * 2,
    }));
    const input: Phase7PreparedTradePlanInput = {
      ...original, opportunities: [opportunity],
      actorsByTradePlanId: new Map([[opportunity.planId, { sellers, buyers }]]),
      actorBudgets: {
        sellerExportableByEndpoint: new Map(sellers.map(s => [phase7SellerEndpointKey(s.intent), 100])),
        buyerCashByActorCurrency: new Map(buyers.map(b => [phase7BuyerActorCashKey(b.intent.actor, currency), 100])),
      },
    };
    const before = structuredClone(input);
    expect(() => preparePhase7TradePlan(world, config, input)).toThrow("exceeds exact opening budget");
    const result = preparePhase7TradePlanForQuotation(world, config, input,
      prepared => prepared.actorMatches.lots.map(lot => lot.quantity));
    expect(result.concreteQuantityCeilings.get(opportunity.planId)).toBe(0.9999999999999999);
    expect(result.preparedPlan.rankedCandidates[0]!.maximumOwnQuantity).toBe(1);
    expect(result.preparedPlan.aggregate.reservations[0]!.allocatedQuantity).toBe(0.9999999999999999);
    expect(result.preflightResult).toEqual([
      0.029999999999999995, 0.08999999999999998, 0.6499999999999999, 0.22999999999999998,
    ]);
    expect(preparePhase7TradePlan(world, config, {
      ...input, concreteQuantityCeilings: result.concreteQuantityCeilings,
    })).toEqual(result.preparedPlan);
    const reverse = { ...input, actorsByTradePlanId: new Map([[opportunity.planId,
      { sellers: [...sellers].reverse(), buyers: [...buyers].reverse() }]]) };
    expect(preparePhase7TradePlanForQuotation(world, config, reverse,
      prepared => prepared.actorMatches.lots.map(lot => lot.quantity))).toEqual(result);
    expect(input).toEqual(before);

    // An ordinary validation error cannot become a numerical retry.
    expect(() => preparePhase7TradePlanForQuotation(world, config, {
      ...input, actorBudgets: { ...input.actorBudgets, buyerCashByActorCurrency: new Map() },
    }, () => { throw new Error("unexpected quotation"); })).toThrow("missing explicit buyer actor cash");
    // A positive authorized minimum must not disappear as a side effect of retry.
    expect(() => preparePhase7TradePlanForQuotation(world, {
      ...config, trade: { ...config.trade, shipmentMinimumQuantity: 1 },
    }, input, () => { throw new Error("unexpected quotation"); })).toThrow("exceeds exact opening budget");
  });

  it("replays a consumed shared-intent prefix exactly once when a later route needs sizing", () => {
    const original = fixture();
    const prefix = { ...opportunity("plan:prefix", wood, 40),
      exportableQuantity: 1, residualImportDemandQuantity: 1 };
    const secondLink = { ...link, linkId: "tl:999999" as TransportLinkId };
    const later = { ...opportunity("plan:later", wood, 20), linkId: secondLink.linkId,
      exportableQuantity: 1, residualImportDemandQuantity: 1 };
    const sharedSeller = { ...seller("zz-shared", wood), residualQuantity: 1 };
    const sharedBuyer = { ...buyer("zz-shared", wood),
      residualQuantity: 1, remainingBuyerSpend: 2 };
    const sellers = [0.03, 0.09, 0.88].map((q, i) => ({
      ...seller("fractional-" + i, wood), residualQuantity: q,
    }));
    const buyers = [0.03, 0.74, 0.23].map((q, i) => ({
      ...buyer("fractional-" + i, wood), residualQuantity: q, remainingBuyerSpend: q * 2,
    }));
    const twoRoutes = { regions: base.regions,
      transportLinks: new Map([[link.linkId, link], [secondLink.linkId, secondLink]]) };
    const input: Phase7PreparedTradePlanInput = {
      ...original, opportunities: [later, prefix],
      infrastructureFactors: new Map([[link.linkId, 1], [secondLink.linkId, 1]]),
      eligibleDirectedLinkIdsAtPhase1: new Set([link.linkId, secondLink.linkId]),
      actorsByTradePlanId: new Map([
        [prefix.planId, { sellers: [sharedSeller], buyers: [sharedBuyer] }],
        [later.planId, { sellers: [...sellers, sharedSeller], buyers: [...buyers, sharedBuyer] }],
      ]),
      actorBudgets: {
        sellerExportableByEndpoint: new Map([...sellers, sharedSeller]
          .map(s => [phase7SellerEndpointKey(s.intent), 100])),
        buyerCashByActorCurrency: new Map([...buyers, sharedBuyer]
          .map(b => [phase7BuyerActorCashKey(b.intent.actor, currency), 100])),
      },
    };
    const before = structuredClone(input);
    const beforeWorld = structuredClone(twoRoutes);
    expect(() => preparePhase7TradePlan(twoRoutes, config, input))
      .toThrow("exceeds exact opening budget");
    const inspected: number[][] = [];
    const result = preparePhase7TradePlanForQuotation(twoRoutes, config, input, prepared => {
      const quantities = prepared.actorMatches.lots.map(lot => lot.quantity);
      inspected.push(quantities);
      return quantities;
    });
    expect([...result.concreteQuantityCeilings]).toEqual([[later.planId, 0.9999999999999999]]);
    expect(result.preparedPlan.rankedCandidates.map(c => c.tradePlanId))
      .toEqual([prefix.planId, later.planId]);
    expect(result.preparedPlan.aggregate.reservations.map(r => [r.tradePlanId, r.allocatedQuantity]))
      .toEqual([[prefix.planId, 1], [later.planId, 0.9999999999999999]]);
    const lots = result.preparedPlan.actorMatches.lots;
    expect(lots.filter(l => l.tradePlanId === prefix.planId)
      .map(l => [l.sellerIntentId, l.buyerIntentId, l.quantity]))
      .toEqual([[sharedSeller.intent.id, sharedBuyer.intent.id, 1]]);
    expect(lots.filter(l => l.tradePlanId === later.planId).map(l => l.quantity))
      .toEqual([0.029999999999999995, 0.08999999999999998, 0.6499999999999999, 0.22999999999999998]);
    expect(lots.filter(l => l.sellerIntentId === sharedSeller.intent.id)).toHaveLength(1);
    expect(lots.filter(l => l.buyerIntentId === sharedBuyer.intent.id)).toHaveLength(1);
    expect(inspected).toEqual([result.preflightResult]);
    expect(preparePhase7TradePlan(twoRoutes, config, {
      ...input, concreteQuantityCeilings: result.concreteQuantityCeilings,
    })).toEqual(result.preparedPlan);
    const reversed = { ...input, opportunities: [...input.opportunities].reverse(),
      actorsByTradePlanId: new Map([...input.actorsByTradePlanId].reverse().map(([id, actors]) =>
        [id, { sellers: [...actors.sellers].reverse(), buyers: [...actors.buyers].reverse() }] as const)),
    };
    expect(preparePhase7TradePlanForQuotation(twoRoutes, config, reversed,
      prepared => prepared.actorMatches.lots.map(lot => lot.quantity))).toEqual(result);
    expect(input).toEqual(before);
    expect(twoRoutes).toEqual(beforeWorld);
  });

  it("fails closed if a regional reservation has no real actor cash or seller stock", () => {
    const input = fixture();
    const first = input.actorsByTradePlanId.get("plan:high")!;
    const key = phase7SellerEndpointKey(first.sellers[0]!.intent);
    const shortStock = {
      ...input, actorBudgets: {
        ...input.actorBudgets,
        sellerExportableByEndpoint: new Map([[key, 2],
          ...[...input.actorBudgets.sellerExportableByEndpoint].filter(([k]) => k !== key)]),
      },
    };
    expect(() => preparePhase7TradePlan(world, config, shortStock))
      .toThrow("cannot cover aggregate reservation");
    expect(input.actorBudgets.sellerExportableByEndpoint.get(key)).toBe(10);
    const noBuyerCash = {
      ...input, actorBudgets: {
        ...input.actorBudgets, buyerCashByActorCurrency: new Map(),
      },
    };
    expect(() => preparePhase7TradePlan(world, config, noBuyerCash))
      .toThrow("missing explicit buyer actor cash");
  });

  it("rejects missing selected-plan actor evidence without making any reservation canonical", () => {
    const input = fixture();
    const bad = {
      ...input,
      actorsByTradePlanId: new Map([["plan:low", input.actorsByTradePlanId.get("plan:low")!]]),
    };
    expect(() => preparePhase7TradePlan(world, config, bad))
      .toThrow("lacks reservation or actor residual evidence");
    expect(input.aggregateBudgets.buyerCashByDestinationCurrency.get(
      phase7RegionCashKey(link.toRegionId, currency))).toBe(10);
  });
});

describe("M5 #1300 actual quotation debit reconciliation", () => {
  const stage = (balance: number, label: string) => {
    const opening = new Map([["shared-owner", balance]]);
    const remaining = new Map(opening);
    const totals = new Map<string, Phase7QuotedDebitTotal>();
    const consume = (debit: number, planId: string) => consumePhase7QuotedDebit(
      opening, remaining, totals, "shared-owner", debit, 1e-9, label, planId,
    );
    return { opening, remaining, totals, consume };
  };

  it.each(["buyer wallet", "buyer intent spend", "FX output"])(
    "rejects equally rounded running and observable %s totals, without publishing failed debits",
    label => {
      const f = stage(20_000_000, label);
      f.consume(10_000_000, "prefix");
      f.consume(0.3, "tail-1");
      const remainingBefore = new Map(f.remaining);
      const totalsBefore = new Map(f.totals);
      // The former binary64 cumulative comparison reports zero error,
      // although two individually tolerated ~7.45e-10 errors exceed 1e-9.
      const prior = f.totals.get("shared-owner")!.projected;
      const after = f.remaining.get("shared-owner")! - 0.3;
      expect((20_000_000 - after) - (prior + 0.3)).toBe(0);
      expect(Math.abs((f.remaining.get("shared-owner")! - after) - 0.3))
        .toBeLessThan(1e-9);
      expect(() => f.consume(0.3, "tail-2"))
        .toThrow("cumulative observable " + label);
      expect(f.remaining).toEqual(remainingBefore);
      expect(f.totals).toEqual(totalsBefore);
      expect(f.opening.get("shared-owner")).toBe(20_000_000);

      // Exact binary fractional tails remain valid after the same prefix.
      const control = stage(20_000_000, label);
      control.consume(10_000_000, "prefix");
      control.consume(0.25, "tail-1");
      control.consume(0.25, "tail-2");
      expect(control.remaining.get("shared-owner")).toBe(9_999_999.5);
      expect(control.totals.get("shared-owner")!.projected).toBe(10_000_000.5);
    },
  );

  it("does not grant extra exact authorization through a rounded total", () => {
    const f = stage(1, "buyer wallet");
    f.consume(0.1, "prefix");
    expect(f.remaining.get("shared-owner")).toBe(0.9);
    const before = new Map(f.totals);
    // The binary64 values 0.1 and 0.9 sum exactly to more than 1.
    expect(0.1 + 0.9).toBe(1);
    expect(() => f.consume(0.9, "tail")).toThrow("cumulative observable buyer wallet");
    expect(f.remaining.get("shared-owner")).toBe(0.9);
    expect(f.totals).toEqual(before);
    const control = stage(1, "buyer wallet");
    control.consume(0.25, "prefix");
    control.consume(0.75, "tail");
    expect(control.remaining.get("shared-owner")).toBe(0);
  });

  it("distinguishes lost cumulative progress from a typed unobservable subtraction", () => {
    const prefix = 2 ** 28;
    const tail = 2 ** -26;
    const f = stage(prefix + 2 ** -24, "buyer wallet");
    f.consume(prefix, "prefix");
    const before = new Map(f.totals);
    expect(() => f.consume(tail, "tail")).toThrow("cumulative observable buyer wallet");
    expect(() => f.consume(tail, "tail")).not.toThrow(Phase7UnobservableQuotedDebitError);
    expect(f.remaining.get("shared-owner")).toBe(2 ** -24);
    expect(f.totals).toEqual(before);
    f.consume(2 ** -24, "representable-tail");
    expect(f.remaining.get("shared-owner")).toBe(0);

    const other = stage(2 ** 29, "buyer wallet");
    other.consume(prefix, "prefix");
    const otherBefore = new Map(other.totals);
    expect(() => other.consume(tail, "tail")).toThrow(Phase7UnobservableQuotedDebitError);
    expect(other.remaining.get("shared-owner")).toBe(prefix);
    expect(other.totals).toEqual(otherBefore);
  });
});
