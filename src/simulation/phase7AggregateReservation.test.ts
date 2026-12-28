/** M5 #670: shared Phase-7 regional reservations, never canonical settlement. */
import { describe, expect, it } from "vitest";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { CohortId, GoodId, ProductionUnitId, RegionId, TransportLinkId } from "../domain/id";
import { createMarketIntentId } from "./marketIntent";
import { matchPhase7ActorIntents, matchPhase7ActorIntentsWithPrefixes,
  phase7BuyerActorCashKey, phase7SellerEndpointKey,
  type Phase7ActorResidualIntent } from "./phase7IntentMatching";
import { rankWithEpsilonTies, type Phase7EligibleTradeCandidate, type Phase7CandidateEvidence } from "./tradeCandidateSelection";
import {
  phase7FxOutputKey,
  phase7RegionCashKey,
  phase7RegionGoodKey,
  reservePhase7AggregateTrades,
  reservePhase7AggregateTradesWithAttempts,
  previewPhase7PreFxRegionalDemand,
  previewPhase7JointPreFxActorDemand,
  previewPhase7ActorDemandAfterActualPrefix,
  previewPhase7ActorDemandFromActualAttempts,
  type Phase7AggregateBudgets,
  type Phase7AggregateReservationRequest,
} from "./phase7AggregateReservation";
import { buildInitialWorld, type TransportLinkState, type WorldState } from "./worldState";
import { resolveCanonicalFxPool } from "./fxWorldPoolAuthority";
import { previewPhase7JointPreFxCurrencyDemand } from "./phase7PreFxCurrencyDemand";

const config = createDefaultSimulationConfig();
const baseline = buildInitialWorld(baselineScenario, baselineDefinitionPack, config, 77);
const allLinks = [...baseline.transportLinks.values()];
const domestic = allLinks.find((l) => baseline.regions.get(l.fromRegionId)!.settlementCurrencyId ===
  baseline.regions.get(l.toRegionId)!.settlementCurrencyId)!;
const foreign = allLinks.find((l) => baseline.regions.get(l.fromRegionId)!.settlementCurrencyId !==
  baseline.regions.get(l.toRegionId)!.settlementCurrencyId)!;
if (!domestic || !foreign) throw new Error("Phase-7 fixture requires domestic and foreign routes");
const wood = "good:wood" as GoodId;
const iron = "good:iron" as GoodId;
const pair = "fx:test-alpha-beta";

function edge(link: TransportLinkState, baseCapacity = 100): TransportLinkState {
  return { ...link, seed: { ...link.seed, condition: 1, baseCapacity } };
}
function worldWith(...links: TransportLinkState[]): Pick<WorldState, "regions" | "transportLinks"> {
  return {
    regions: baseline.regions,
    transportLinks: new Map(links.map((l) => [l.linkId, l])),
  };
}
function candidate(
  plan: string, link: TransportLinkState, goodId: GoodId, score: number,
  overrides: Partial<Phase7EligibleTradeCandidate> = {},
): Phase7EligibleTradeCandidate {
  return {
    tradePlanId: plan,
    linkId: link.linkId,
    originRegionId: link.fromRegionId,
    destinationRegionId: link.toRegionId,
    goodId,
    sourceCurrencyId: baseline.regions.get(link.fromRegionId)!.settlementCurrencyId,
    destinationCurrencyId: baseline.regions.get(link.toRegionId)!.settlementCurrencyId,
    sourceSellerNetUnitPrice: 2,
    destinationReferenceNetUnitPrice: 10,
    estimatedTransportUnitCostDest: 1,
    estimatedTariffRate: 0,
    estimatedFxInputPerSourceCurrency: 1,
    shortageRateDestination: 0.2,
    score,
    maximumOwnQuantity: 8,
    ...overrides,
  };
}
function req(
  plan: string, link: TransportLinkState, goodId: GoodId, score: number,
  extra: Partial<Phase7AggregateReservationRequest> = {},
): Phase7AggregateReservationRequest {
  return {
    candidate: candidate(plan, link, goodId, score),
    cargoWeightPerUnit: 1,
    landedGrossUnitCostDest: 2,
    ...extra,
  };
}
function balances(requests: readonly Phase7AggregateReservationRequest[],
  stock = 20, demand = 20, cash = 100, fxOutput = 100): Phase7AggregateBudgets {
  const supply = new Map<string, number>();
  const needs = new Map<string, number>();
  const wallets = new Map<string, number>();
  const fx = new Map<string, number>();
  for (const { candidate: c, fxPoolPairId } of requests) {
    supply.set(phase7RegionGoodKey(c.originRegionId, c.goodId), stock);
    needs.set(phase7RegionGoodKey(c.destinationRegionId, c.goodId), demand);
    wallets.set(phase7RegionCashKey(c.destinationRegionId, c.destinationCurrencyId), cash);
    if (fxPoolPairId) fx.set(phase7FxOutputKey(fxPoolPairId, c.sourceCurrencyId), fxOutput);
  }
  return {
    exportableByOriginGood: supply,
    importDemandByDestinationGood: needs,
    buyerCashByDestinationCurrency: wallets,
    fxOutputByPairCurrency: fx,
  };
}
function reserve(
  requests: readonly Phase7AggregateReservationRequest[],
  budgets: Phase7AggregateBudgets = balances(requests),
  links: readonly TransportLinkState[] = [edge(domestic)],
  eligible: readonly TransportLinkId[] = links.map((link) => link.linkId),
) {
  return reservePhase7AggregateTrades(
    worldWith(...links), config, requests, budgets,
    new Map(links.map((link) => [link.linkId, 1])),
    new Set(eligible),
  );
}

describe("M5 #670 shared Phase-7 aggregate resource preflight", () => {
  it.each([0, 2, 10])("records ordered regional FX attempts with actual headroom %s", (headroom) => {
    const first = edge(foreign);
    const second = { ...first, linkId: "link:m5-fx-redirect" as TransportLinkId };
    const a = req("a", first, wood, 3, {
      candidate: candidate("a", first, wood, 3, { maximumOwnQuantity: 10 }),
      fxPoolPairId: "fx:a",
    });
    const b = req("b", second, wood, 2, {
      candidate: candidate("b", second, wood, 2, { maximumOwnQuantity: 10 }),
      fxPoolPairId: "fx:b",
    });
    const requests = [a, b];
    const budget = balances(requests, 10, 10, 100, 100);
    const links = [first, second];
    const factors = new Map(links.map(l => [l.linkId, 1]));
    const eligible = new Set(links.map(l => l.linkId));
    const actualBounds = new Map([["a", headroom], ["b", 10]]);
    const result = reservePhase7AggregateTradesWithAttempts(
      worldWith(...links), config, requests, budget, factors, eligible, actualBounds,
    );
    expect(result.attempts.map(x => [x.tradePlanId, x.desiredRegionalQuantity]))
      .toEqual(headroom === 10 ? [["a", 10]] : [["a", 10], ["b", 10 - headroom]]);
    expect(result.aggregate.reservations.map(x => x.allocatedQuantity))
      .toEqual([headroom, 10 - headroom]);
    expect(result.actualPlanOrder).toEqual(headroom === 0 ? ["b"] : ["a", "b"]);
    expect(result.hasRankConflict).toBe(false);
    expect(result.attempts.map(x => x.actualPrefixLength))
      .toEqual(headroom === 10 ? [0] : [0, headroom === 0 ? 0 : 1]);
    expect(Object.isFrozen(result.actualPlanOrder)).toBe(true);
    expect(result.attempts.every(Object.isFrozen)).toBe(true);
    expect(result.aggregate.remainingExportableByOriginGood.get(
      phase7RegionGoodKey(first.fromRegionId, wood))).toBe(0);
    expect(budget.exportableByOriginGood.get(phase7RegionGoodKey(first.fromRegionId, wood))).toBe(10);
    expect(reservePhase7AggregateTradesWithAttempts(
      worldWith(second, first), config, [b, a], budget, factors, eligible, actualBounds,
    )).toEqual(result);
    const closed = reservePhase7AggregateTradesWithAttempts(
      worldWith(...links), config, requests, budget, factors, new Set([second.linkId]), actualBounds,
    );
    expect(closed.attempts.map(x => [x.tradePlanId, x.desiredRegionalQuantity])).toEqual([["b", 10]]);
    expect(closed.aggregate.reservations.map(x => x.allocatedQuantity)).toEqual([0, 10]);
    // A finite-ranked but refused route is still a processed matcher entry;
    // a trace-only route is not. Neither can debit actual resources.
    expect(closed.attempts[0]!.actualPrefixLength).toBe(headroom === 0 ? 0 : 1);
    expect(() => reservePhase7AggregateTradesWithAttempts(
      worldWith(...links), config, requests, budget, factors, eligible,
      new Map([["a", 11], ["b", 10]]),
    )).toThrow(/attempt own bound contradicts/);
  });

  it.each([false, true])("replays concrete quotation ceilings without changing desired FX or rank (domestic=%s)", (domesticFirst) => {
    const first = edge(domesticFirst ? domestic : foreign);
    const second = { ...edge(foreign), linkId: "link:concrete-ceiling" as TransportLinkId };
    const a = req("a", first, wood, 3, {
      ...(domesticFirst ? {} : { fxPoolPairId: "fx:a" }),
    });
    const b = req("b", second, wood, 2, { fxPoolPairId: "fx:b" });
    const requests = [a, b];
    const budget = balances(requests);
    const links = [first, second];
    const factors = new Map(links.map(l => [l.linkId, 1]));
    const eligible = new Set(links.map(l => l.linkId));
    const bounds = new Map([["a", 8], ["b", 8]]);
    const concrete = new Map([["a", 3]]);
    const actual = reservePhase7AggregateTrades(worldWith(...links), config,
      [{ ...a, candidate: { ...a.candidate, maximumOwnQuantity: 3 } }, b],
      budget, factors, eligible);
    const replay = (ceilings: ReadonlyMap<string, number>) =>
      reservePhase7AggregateTradesWithAttempts(worldWith(...links), config,
        requests, budget, factors, eligible, bounds, undefined, ceilings);
    const trace = replay(concrete);
    expect(trace.actualPlanOrder).toEqual(["a", "b"]);
    expect(trace.aggregate).toEqual(actual);
    expect(trace.aggregate.reservations[0]!.allocatedQuantity).toBe(3);
    if (!domesticFirst) expect(trace.attempts[0]!.desiredRegionalQuantity).toBe(8);
    expect(replay(new Map()).aggregate.reservations).not.toEqual(actual.reservations);
    expect(() => replay(new Map([["a", 9]]))).toThrow(/invalid actual attempt concrete/);
    expect(() => replay(new Map([["absent", 3]]))).toThrow(/invalid actual attempt concrete/);
    expect(concrete).toEqual(new Map([["a", 3]]));
  });

  it.each([0, 0.5])("does not rerank actual trades when a trace-only candidate anchors an epsilon band (%s)", (minimumFraction) => {
    const first = { ...edge(foreign), linkId: "link:rank-a" as TransportLinkId };
    const second = { ...first, linkId: "link:rank-z" as TransportLinkId };
    const third = { ...first, linkId: "link:rank-b" as TransportLinkId };
    const epsilon = config.numeric.rateEpsilon!;
    const make = (id: string, link: TransportLinkState, score: number) => req(id, link, wood, score, {
      candidate: candidate(id, link, wood, score, { maximumOwnQuantity: 10 }),
      fxPoolPairId: "fx:" + id,
    });
    const a = make("a", first, 3);
    const b = make("b", second, 3 - 0.75 * epsilon);
    const c = make("c", third, 3 - 1.5 * epsilon);
    const requests = [a, b, c];
    const budget = balances(requests, 10, 10, 100, 100);
    const links = [first, second, third];
    const factors = new Map(links.map(l => [l.linkId, 1]));
    const eligible = new Set(links.map(l => l.linkId));
    const actualBounds = new Map([
      ["a", minimumFraction * config.trade.shipmentMinimumQuantity!],
      ["b", 10], ["c", 10],
    ]);
    const production = reservePhase7AggregateTrades(
      worldWith(...links), config, [b, c], budget, factors, eligible,
    );
    expect(production.reservations.map(r => [r.tradePlanId, r.allocatedQuantity]))
      .toEqual([["c", 10], ["b", 0]]);
    const run = (input: readonly Phase7AggregateReservationRequest[]) =>
      reservePhase7AggregateTradesWithAttempts(
        worldWith(...links), config, input, budget, factors, eligible, actualBounds,
      );
    const traced = run(requests);
    expect(traced.aggregate.reservations.map(r => [r.tradePlanId, r.allocatedQuantity]))
      .toEqual([["a", 0], ["c", 10], ["b", 0]]);
    expect(traced.aggregate.reservations.filter(r => r.tradePlanId !== "a"))
      .toEqual(production.reservations);
    expect(traced.attempts.map(r => [r.tradePlanId, r.desiredRegionalQuantity]))
      .toEqual([["a", 10], ["c", 10]]);
    expect(traced.aggregate.remainingExportableByOriginGood)
      .toEqual(production.remainingExportableByOriginGood);
    expect(traced.aggregate.remainingBuyerCashByDestinationCurrency)
      .toEqual(production.remainingBuyerCashByDestinationCurrency);
    expect(traced.aggregate.remainingFxOutputByPairCurrency)
      .toEqual(production.remainingFxOutputByPairCurrency);
    expect(traced.aggregate.remainingImportDemandByDestinationGood)
      .toEqual(production.remainingImportDemandByDestinationGood);
    expect(traced.aggregate.remainingCargoWeightByLink.get(first.linkId)).toBe(100);
    expect(run([c, a, b])).toEqual(traced);
    expect(budget.exportableByOriginGood.get(phase7RegionGoodKey(first.fromRegionId, wood))).toBe(10);
  });

  it("competes across goods for ONE directed link and buyer cash; leaves Phase-8 residuals", () => {
    const link = edge(domestic, 10);
    const a = req("iron", link, iron, 3);
    const b = req("wood", link, wood, 2);
    const budgets = balances([a, b], 20, 20, 100);
    const original = [...budgets.buyerCashByDestinationCurrency];
    const result = reserve([b, a], budgets, [link]);
    expect(result.reservations.map((r) => [r.tradePlanId, r.allocatedQuantity]))
      .toEqual([["iron", 8], ["wood", 2]]);
    expect(result.remainingCargoWeightByLink.get(link.linkId)).toBe(0);
    expect(result.remainingImportDemandByDestinationGood.get(
      phase7RegionGoodKey(link.toRegionId, wood))).toBe(18);
    expect(result.remainingExportableByOriginGood.get(
      phase7RegionGoodKey(link.fromRegionId, iron))).toBe(12);
    const currency = baseline.regions.get(link.toRegionId)!.settlementCurrencyId;
    expect(result.remainingBuyerCashByDestinationCurrency.get(
      phase7RegionCashKey(link.toRegionId, currency))).toBe(80);
    expect([...budgets.buyerCashByDestinationCurrency]).toEqual(original);
    expect(link.seed.baseCapacity).toBe(10); // never mutates WorldState
  });

  it("reserves one regional stock and demand pool across multiple links to the same destination", () => {
    const first = edge(domestic);
    const second = {
      ...first, linkId: "link:m5-secondary" as TransportLinkId,
    };
    const a = req("a", first, wood, 3);
    const b = req("b", second, wood, 2);
    const budget = balances([a, b], 9, 9, 100);
    const result = reserve([b, a], budget, [second, first]);
    expect(result.reservations.map((r) => r.allocatedQuantity)).toEqual([8, 1]);
    expect(result.remainingExportableByOriginGood.get(
      phase7RegionGoodKey(first.fromRegionId, wood))).toBe(0);
    expect(result.remainingImportDemandByDestinationGood.get(
      phase7RegionGoodKey(first.toRegionId, wood))).toBe(0);
    expect(result.reservations.reduce((acc, r) => acc + r.buyerCashReservedDest, 0)).toBe(18);
  });

  it("tracks actual shared destination cash, not a candidate's independent buyer budget", () => {
    const link = edge(domestic);
    const a = req("a", link, iron, 3);
    const b = req("b", link, wood, 2);
    const result = reserve([b, a], balances([a, b], 100, 100, 10), [link]);
    expect(result.reservations.map((r) => r.allocatedQuantity)).toEqual([5, 0]);
    expect(result.reservations[1]?.refusal).toBe("INSUFFICIENT_SHARED_RESIDUAL");
  });

  it("shares the FX pool output after its floor; cross-currency flow never mints source cash", () => {
    const first = edge(foreign);
    const second = { ...first, linkId: "link:m5-second-border" as TransportLinkId };
    const a = req("a", first, iron, 3, { fxPoolPairId: pair });
    const b = req("b", second, wood, 2, { fxPoolPairId: pair });
    const budget = balances([a, b], 100, 100, 100, 10);
    const result = reserve([b, a], budget, [second, first]);
    expect(result.reservations.map((r) => r.allocatedQuantity)).toEqual([5, 0]);
    expect(result.reservations[0]?.fxPoolOutputReservedSource).toBe(10);
    expect(result.remainingFxOutputByPairCurrency.get(
      phase7FxOutputKey(pair, a.candidate.sourceCurrencyId))).toBe(0);
    expect([...budget.fxOutputByPairCurrency.values()]).toEqual([10]);
    // FX input is already part of destination buyer landed-cost cash reservation.
    expect(result.reservations[0]?.buyerCashReservedDest).toBe(10);
  });

  it("reorders input and registry maps without changing epsilon-banded allocations", () => {
    const link = edge(domestic);
    const near = config.numeric.rateEpsilon! / 2;
    const a = req("wood", link, wood, 1);
    const b = req("iron", link, iron, 1 - near);
    const list = [a, b];
    const budget = balances(list, 100, 100, 100);
    const flipped: Phase7AggregateBudgets = {
      exportableByOriginGood: new Map([...budget.exportableByOriginGood].reverse()),
      importDemandByDestinationGood: new Map([...budget.importDemandByDestinationGood].reverse()),
      buyerCashByDestinationCurrency: new Map([...budget.buyerCashByDestinationCurrency].reverse()),
      fxOutputByPairCurrency: new Map([...budget.fxOutputByPairCurrency].reverse()),
    };
    const first = reserve(list, budget, [edge(link, 10)]);
    const second = reserve([b, a], flipped, [edge(link, 10)]);
    expect(first).toEqual(second);
    expect(first.reservations.map((r) => r.tradePlanId)).toEqual(["iron", "wood"]);
    expect(first.reservations.map((r) => r.allocatedQuantity)).toEqual([8, 2]);
  });

  it("refuses sub-minimum quantity without decrementing any shared resource", () => {
    const link = edge(domestic);
    const a = req("a", link, wood, 1);
    const budget = balances([a], 1e-7, 100, 100);
    const result = reserve([a], budget, [link]);
    expect(result.reservations[0]).toMatchObject({
      allocatedQuantity: 0,
      cargoWeightReserved: 0,
      buyerCashReservedDest: 0,
      refusal: "INSUFFICIENT_SHARED_RESIDUAL",
    });
    expect(result.remainingExportableByOriginGood.get(
      phase7RegionGoodKey(link.fromRegionId, wood))).toBe(1e-7);
    expect(result.remainingCargoWeightByLink.get(link.linkId)).toBe(100);
  });

  it("rejects duplicate directed-link/good requests with distinct plan IDs before allocating", () => {
    const link = edge(domestic, 100);
    // The selector allows only one aggregate plan per directed link and good.
    // Replaying its cap with a new planId must never create a second allocation.
    const first = req("policy-cap-a", link, wood, 2, {
      candidate: candidate("policy-cap-a", link, wood, 2, { maximumOwnQuantity: 3 }),
    });
    const second = req("policy-cap-b", link, wood, 1, {
      candidate: candidate("policy-cap-b", link, wood, 1, { maximumOwnQuantity: 3 }),
    });
    const budget = balances([first, second], 20, 20, 100);
    const original = [...budget.exportableByOriginGood];
    for (const order of [[first, second], [second, first]]) {
      expect(() => reserve(order, budget, [link]))
        .toThrow(/duplicate aggregate Phase-7 candidate for directed link and good/);
    }
    expect([...budget.exportableByOriginGood]).toEqual(original);
    // The existing multi-good/same-link and same-good/multi-link tests remain
    // positive controls; uniqueness is only for the same directed link + good.
  });

  it("fails closed on missing budgets, duplicate plans, stale currency, invalid price and FX pair", () => {
    const link = edge(domestic);
    const a = req("a", link, wood, 1);
    const all = balances([a]);
    expect(() => reserve([a, a], all, [link])).toThrow(/planId/);
    expect(() => reserve([a], { ...all, exportableByOriginGood: new Map() }, [link]))
      .toThrow(/missing explicit/);
    expect(() => reserve([{ ...a, landedGrossUnitCostDest: Number.NaN }], all, [link]))
      .toThrow(/landedGross/);
    expect(() => reserve([{ ...a, candidate: { ...a.candidate, destinationCurrencyId:
      "cur:stale" as typeof a.candidate.destinationCurrencyId } }], all, [link]))
      .toThrow(/stale/);
    expect(() => reserve([{ ...a, fxPoolPairId: pair }], all, [link])).toThrow(/same-currency/);
    const cross = req("fx", edge(foreign), wood, 1);
    expect(() => reserve([cross], balances([cross]), [edge(foreign)]))
      .toThrow(/explicit FX pair/);
    const stopped = reserve([a], all, [link], []);
    expect(stopped.reservations[0]?.refusal).toBe("LINK_NOT_ELIGIBLE");
    expect(stopped.reservations[0]?.allocatedQuantity).toBe(0);
  });

  it("fails closed when positive cross-currency shipment would reserve zero cargo and FX output", () => {
    const link = edge(foreign, 100);
    const ordinary = req("tiny-cross", link, wood, 1, { fxPoolPairId: pair });
    const tiny = {
      ...ordinary,
      cargoWeightPerUnit: Number.MIN_VALUE,
      candidate: {
        ...ordinary.candidate,
        maximumOwnQuantity: 0.1,
        sourceSellerNetUnitPrice: Number.MIN_VALUE,
      },
    };
    const budget = balances([tiny], 10, 10, 100, 10);
    expect(0.1 * Number.MIN_VALUE).toBe(0);
    expect(() => reserve([tiny], budget, [link])).toThrow(/numeric precision/);
    expect(budget.exportableByOriginGood.get(
      phase7RegionGoodKey(link.fromRegionId, wood))).toBe(10);
    expect(budget.fxOutputByPairCurrency.get(
      phase7FxOutputKey(pair, tiny.candidate.sourceCurrencyId))).toBe(10);
  });

  it("rejects rounded-zero cargo or payable buyer cash on domestic positive shipments", () => {
    const link = edge(domestic, 100);
    const ordinary = req("tiny-domestic", link, wood, 1);
    const budget = balances([ordinary], 10, 10, 100);
    const quantity = { ...ordinary.candidate, maximumOwnQuantity: 0.1 };
    expect(() => reserve([{
      ...ordinary, candidate: quantity, cargoWeightPerUnit: Number.MIN_VALUE,
    }], budget, [link])).toThrow(/numeric precision/);
    expect(() => reserve([{
      ...ordinary, candidate: quantity, landedGrossUnitCostDest: Number.MIN_VALUE,
    }], budget, [link])).toThrow(/numeric precision/);
    expect(budget.buyerCashByDestinationCurrency.get(
      phase7RegionCashKey(link.toRegionId, ordinary.candidate.destinationCurrencyId))).toBe(100);
  });

  it("rejects invisible arithmetic instead of creating a phantom cash reservation", () => {
    const link = edge(domestic, 100);
    const a = req("a", link, wood, 1);
    expect(() => reserve([a], balances([a], 1, 1, 1e24), [link]))
      .toThrow(/numeric precision/);
  });

  it("rejects observable-but-inaccurate goods and demand reservation decrements", () => {
    const link = edge(domestic, 100);
    const base = req("precision-goods", link, wood, 1);
    const request = { ...base, candidate: { ...base.candidate, maximumOwnQuantity: 3 },
      landedGrossUnitCostDest: 1 };
    const huge = 1e16;
    expect(huge - 3).toBe(huge - 4); // binary64 stores a debit of FOUR

    const highStock = balances([request], huge, 10, 100);
    expect(() => reserve([request], highStock, [link]))
      .toThrow(/export stock reservation lost numeric precision/);
    expect(highStock.exportableByOriginGood.get(
      phase7RegionGoodKey(link.fromRegionId, wood))).toBe(huge);

    const highDemand = balances([request], 10, huge, 100);
    expect(() => reserve([request], highDemand, [link]))
      .toThrow(/import demand reservation lost numeric precision/);
    expect(highDemand.importDemandByDestinationGood.get(
      phase7RegionGoodKey(link.toRegionId, wood))).toBe(huge);
  });

  it("rejects observable-but-inaccurate buyer cash, cargo and FX output decrements", () => {
    const huge = 1e16;
    const link = edge(domestic, 100);
    const base = req("precision-cash", link, wood, 1);
    const request = { ...base, candidate: { ...base.candidate, maximumOwnQuantity: 3 },
      landedGrossUnitCostDest: 1 };
    const highCash = balances([request], 10, 10, huge);
    expect(() => reserve([request], highCash, [link]))
      .toThrow(/buyer cash reservation lost numeric precision/);

    const enormousLink = edge(domestic, huge);
    const highCargoBase = req("precision-cargo", enormousLink, wood, 1);
    const highCargo = { ...highCargoBase,
      candidate: { ...highCargoBase.candidate, maximumOwnQuantity: 3 },
      landedGrossUnitCostDest: 1 };
    expect(() => reserve([highCargo], balances([highCargo], 10, 10, 100), [enormousLink]))
      .toThrow(/cargo weight reservation lost numeric precision/);

    const cross = edge(foreign, 100);
    const foreignBase = req("precision-fx", cross, wood, 1, { fxPoolPairId: pair });
    const foreignRequest = { ...foreignBase,
      candidate: { ...foreignBase.candidate, maximumOwnQuantity: 3,
        sourceSellerNetUnitPrice: 1 },
      landedGrossUnitCostDest: 1 };
    const highFx = balances([foreignRequest], 10, 10, 100, huge);
    expect(() => reserve([foreignRequest], highFx, [cross]))
      .toThrow(/FX pool output reservation lost numeric precision/);
    expect(highFx.fxOutputByPairCurrency.get(
      phase7FxOutputKey(pair, foreignRequest.candidate.sourceCurrencyId))).toBe(huge);
  });

  it("accepts exact large debits and harmless decimal representation noise", () => {
    const huge = 1e16;
    const giantLink = edge(domestic, huge);
    const base = req("precision-exact", giantLink, wood, 1);
    const exact = { ...base, candidate: { ...base.candidate, maximumOwnQuantity: 4 },
      landedGrossUnitCostDest: 1 };
    const result = reserve([exact], balances([exact], huge, huge, huge), [giantLink]);
    expect(result.reservations[0]).toMatchObject({
      allocatedQuantity: 4, cargoWeightReserved: 4, buyerCashReservedDest: 4, refusal: null,
    });
    expect(result.remainingExportableByOriginGood.get(
      phase7RegionGoodKey(giantLink.fromRegionId, wood))).toBe(huge - 4);
    expect(result.remainingImportDemandByDestinationGood.get(
      phase7RegionGoodKey(giantLink.toRegionId, wood))).toBe(huge - 4);
    expect(result.remainingBuyerCashByDestinationCurrency.get(
      phase7RegionCashKey(giantLink.toRegionId, exact.candidate.destinationCurrencyId)))
      .toBe(huge - 4);
    expect(result.remainingCargoWeightByLink.get(giantLink.linkId)).toBe(huge - 4);

    const normalLink = edge(domestic, 100);
    const decimalBase = req("precision-decimal", normalLink, wood, 1);
    const decimal = { ...decimalBase,
      candidate: { ...decimalBase.candidate, maximumOwnQuantity: 0.1 },
      landedGrossUnitCostDest: 1 };
    const decimalResult = reserve([decimal], balances([decimal], 0.3, 0.3, 0.3), [normalLink]);
    expect(decimalResult.reservations[0]?.allocatedQuantity).toBe(0.1);
    expect(decimalResult.reservations[0]?.refusal).toBeNull();
  });

  it("rejects cumulative multi-link seller-stock and buyer-demand drift even when each 0.3 debit fits epsilon", () => {
    const huge = 10_000_000;
    const first = edge(domestic, 100);
    const second = { ...first, linkId: "link:precision-cumulative-two" as TransportLinkId };
    const tiny = (plan: string, link: TransportLinkState, score: number) => {
      const base = req(plan, link, wood, score);
      return { ...base, candidate: { ...base.candidate, maximumOwnQuantity: 0.3 },
        landedGrossUnitCostDest: 1 };
    };
    const a = tiny("cumulative-a", first, 3);
    const b = tiny("cumulative-b", second, 2);
    const observedSingle = huge - (huge - 0.3);
    const observedTotal = huge - ((huge - 0.3) - 0.3);
    expect(Math.abs(observedSingle - 0.3)).toBeLessThan(config.numeric.quantityEpsilon!);
    expect(Math.abs(observedTotal - 0.6)).toBeGreaterThan(config.numeric.quantityEpsilon!);

    const stock = balances([a, b], huge, 10, 10);
    const originalStock = [...stock.exportableByOriginGood];
    expect(() => reserve([b, a], stock, [second, first]))
      .toThrow(/export stock cumulative reservation lost numeric precision/);
    expect([...stock.exportableByOriginGood]).toEqual(originalStock);

    const demand = balances([a, b], 10, huge, 10);
    const originalDemand = [...demand.importDemandByDestinationGood];
    expect(() => reserve([a, b], demand, [first, second]))
      .toThrow(/import demand cumulative reservation lost numeric precision/);
    expect([...demand.importDemandByDestinationGood]).toEqual(originalDemand);
  });

  it("rejects accumulated precision loss in a shared destination-currency buyer wallet", () => {
    const first = edge(domestic, 100);
    const second = { ...first, linkId: "link:precision-cash-two" as TransportLinkId };
    const baseA = req("cash-a", first, wood, 3);
    const baseB = req("cash-b", second, wood, 2);
    const a = { ...baseA, candidate: { ...baseA.candidate, maximumOwnQuantity: 0.3 },
      landedGrossUnitCostDest: 1 };
    const b = { ...baseB, candidate: { ...baseB.candidate, maximumOwnQuantity: 0.3 },
      landedGrossUnitCostDest: 1 };
    const budget = balances([a, b], 10, 10, 10_000_000);
    const originalCash = [...budget.buyerCashByDestinationCurrency];
    expect(() => reserve([a, b], budget, [first, second]))
      .toThrow(/buyer cash cumulative reservation lost numeric precision/);
    expect([...budget.buyerCashByDestinationCurrency]).toEqual(originalCash);
  });

  it("rejects accumulated cargo-weight loss on one directed link across distinct goods", () => {
    const link = edge(domestic, 10_000_000);
    const baseA = req("cargo-wood", link, wood, 3);
    const baseB = req("cargo-iron", link, iron, 2);
    const a = { ...baseA, candidate: { ...baseA.candidate, maximumOwnQuantity: 0.3 },
      landedGrossUnitCostDest: 1 };
    const b = { ...baseB, candidate: { ...baseB.candidate, maximumOwnQuantity: 0.3 },
      landedGrossUnitCostDest: 1 };
    expect(() => reserve([b, a], balances([a, b], 10, 10, 10), [link]))
      .toThrow(/cargo weight cumulative reservation lost numeric precision/);
    expect(link.seed.baseCapacity).toBe(10_000_000);
  });

  it("rejects accumulated FX liquidity error across distinct cross-currency links", () => {
    const first = edge(foreign, 100);
    const second = { ...first, linkId: "link:precision-fx-two" as TransportLinkId };
    const baseA = req("fx-a", first, wood, 3, { fxPoolPairId: pair });
    const baseB = req("fx-b", second, wood, 2, { fxPoolPairId: pair });
    const a = { ...baseA, candidate: { ...baseA.candidate, maximumOwnQuantity: 0.3,
      sourceSellerNetUnitPrice: 1 }, landedGrossUnitCostDest: 1 };
    const b = { ...baseB, candidate: { ...baseB.candidate, maximumOwnQuantity: 0.3,
      sourceSellerNetUnitPrice: 1 }, landedGrossUnitCostDest: 1 };
    const budget = balances([a, b], 10, 10, 10, 10_000_000);
    const originalFx = [...budget.fxOutputByPairCurrency];
    expect(() => reserve([b, a], budget, [second, first]))
      .toThrow(/FX pool output cumulative reservation lost numeric precision/);
    expect([...budget.fxOutputByPairCurrency]).toEqual(originalFx);
  });

  it("retains valid small fractional reservations, stable order and immutable source budgets", () => {
    const first = edge(domestic, 100);
    const second = { ...first, linkId: "link:precision-small-two" as TransportLinkId };
    const baseA = req("fraction-a", first, wood, 3);
    const baseB = req("fraction-b", second, wood, 2);
    const a = { ...baseA, candidate: { ...baseA.candidate, maximumOwnQuantity: 0.3 },
      landedGrossUnitCostDest: 1 };
    const b = { ...baseB, candidate: { ...baseB.candidate, maximumOwnQuantity: 0.3 },
      landedGrossUnitCostDest: 1 };
    const budget = balances([a, b], 10, 10, 10);
    const before = [...budget.exportableByOriginGood];
    const one = reserve([a, b], budget, [first, second]);
    const other = reserve([b, a], budget, [second, first]);
    expect(one).toEqual(other);
    expect(one.reservations.map((r) => [r.tradePlanId, r.allocatedQuantity, r.refusal]))
      .toEqual([["fraction-a", 0.3, null], ["fraction-b", 0.3, null]]);
    expect(one.remainingExportableByOriginGood.get(
      phase7RegionGoodKey(first.fromRegionId, wood))).toBeCloseTo(9.4, 9);
    expect([...budget.exportableByOriginGood]).toEqual(before);
  });
});

describe("M5 #1204 pre-FX regional demand is not independent route demand", () => {
  const policy = { tradeProfitWeight: 1, shortageWeight: 0, minimumTradeScore: 0,
    maximumShortagePremiumShare: 0 };
  function evidence(request: Phase7AggregateReservationRequest, cap: number,
    reference: number): Phase7CandidateEvidence {
    const c = request.candidate;
    return {
      planId: c.tradePlanId, linkId: c.linkId, originRegionId: c.originRegionId,
      destinationRegionId: c.destinationRegionId, goodId: c.goodId,
      authorizedAtPhase1: true, exportableQuantity: 8, residualImportDemandQuantity: 8,
      buyerRemainingBudgetDest: 100, cargoWeightPerUnit: request.cargoWeightPerUnit,
      destinationReferenceGrossUnitPrice: reference,
      landedGrossUnitCostDest: request.landedGrossUnitCostDest,
      sourceSellerNetUnitPrice: c.sourceSellerNetUnitPrice,
      destinationReferenceNetUnitPrice: reference,
      estimatedTransportUnitCostDest: c.estimatedTransportUnitCostDest,
      estimatedTariffRate: c.estimatedTariffRate,
      estimatedFxInputPerSourceCurrency: c.estimatedFxInputPerSourceCurrency,
      shortageRateDestination: c.shortageRateDestination,
      ...(c.sourceCurrencyId !== c.destinationCurrencyId ? { fxFeasibleQuantity: cap } : {}),
    };
  }
  function preview(requests: readonly Phase7AggregateReservationRequest[],
    quotes: readonly Phase7CandidateEvidence[], budgets: Phase7AggregateBudgets,
    links: readonly TransportLinkState[], eligible = links.map(link => link.linkId),
    actorCeilings?: ReadonlyMap<string, number>) {
    return previewPhase7PreFxRegionalDemand(worldWith(...links), config, quotes, budgets,
      new Map(links.map(link => [link.linkId, 1])), new Set(eligible), policy,
      new Map(requests.flatMap(r => r.fxPoolPairId === undefined ? [] :
        [[r.candidate.tradePlanId, r.fxPoolPairId] as const])), actorCeilings);
  }

  it.each([
    { stock: 9, demand: 9 },
    { stock: 100, demand: 9 },
    { stock: 9, demand: 100 },
  ])("shares export and import residuals across alternate routes (stock=$stock, demand=$demand)", ({ stock, demand }) => {
    const first = edge(foreign);
    const second = { ...first, linkId: "link:pre-fx-alternate" as TransportLinkId };
    const a = req("a", first, wood, 3, { fxPoolPairId: pair });
    const b = req("b", second, wood, 2, { fxPoolPairId: pair });
    for (const fx of [0, 4, 100]) {
      const budgets = balances([a, b], stock, demand, 100, fx);
      const before = JSON.stringify(Object.values(budgets).map(map => [...map]));
      const quotes = Object.freeze([Object.freeze(evidence(a, fx / 2, 10)),
        Object.freeze(evidence(b, fx / 2, 5))]);
      const result = preview([a, b], quotes, budgets, [first, second]);
      expect(result.map(r => [r.tradePlanId, r.desiredRegionalQuantity]))
        .toEqual([["a", 8], ["b", 1]]);
      expect(preview([b, a], [...quotes].reverse(), budgets, [second, first])).toEqual(result);
      expect(result[0]).not.toHaveProperty("allocatedQuantity");
      expect(result[0]).not.toHaveProperty("maximumOwnQuantity");
      expect(result[0]).not.toHaveProperty("fxPoolOutputReservedSource");
      expect(Object.isFrozen(result[0])).toBe(true);
      expect(JSON.stringify(Object.values(budgets).map(map => [...map]))).toBe(before);
      expect(reserve([a, b], budgets, [first, second]).reservations.map(r => r.allocatedQuantity))
        .toEqual(fx === 0 ? [0, 0] : fx === 4 ? [2, 0] : [8, 1]);
    }
  });

  it("shares cargo and cash across different goods and rejects missing FX budgets", () => {
    const link = edge(foreign, 10);
    const a = req("a", link, iron, 3, { fxPoolPairId: pair });
    const b = req("b", link, wood, 2, { fxPoolPairId: pair });
    const quotes = [evidence(a, 0, 10), evidence(b, 0, 5)];
    for (const [cash, expected] of [[100, [8, 2]], [18, [8, 1]]] as const) {
      const budgets = balances([a, b], 100, 100, cash, 0);
      expect(preview([a, b], quotes, budgets, [link]).map(r => r.desiredRegionalQuantity))
        .toEqual(expected);
      expect(() => preview([a, b], quotes,
        { ...budgets, fxOutputByPairCurrency: new Map() }, [link])).toThrow(/FX pool output/);
      expect(preview([a, b], quotes, budgets, [link], [])).toEqual([]);
    }
  });


  it.each([
    { ceiling: 2, expected: [["a", 2], ["b", 6]] },
    { ceiling: 0, expected: [["b", 8]] },
    { ceiling: config.trade.shipmentMinimumQuantity! / 2, expected: [["b", 8]] },
  ])("reclaims shared stock and demand under actor ceiling $ceiling", ({ ceiling, expected }) => {
    const first = edge(foreign);
    const second = { ...first, linkId: "link:actor-ceiling-alternate" as TransportLinkId };
    const a = req("a", first, wood, 3, { fxPoolPairId: pair });
    const b = req("b", second, wood, 2, { fxPoolPairId: pair });
    const quotes = [evidence(a, 0, 10), evidence(b, 0, 5)];
    const budgets = balances([a, b], 8, 8, 100, 0);
    const before = JSON.stringify(Object.values(budgets).map(map => [...map]));
    const limits = new Map([["a", ceiling], ["b", 8]]);
    const links = [first, second];
    const eligible = links.map(link => link.linkId);
    const result = preview([a, b], quotes, budgets, links, eligible, limits);
    expect(result.map(r => [r.tradePlanId, r.desiredRegionalQuantity])).toEqual(expected);
    expect(preview([b, a], [...quotes].reverse(), budgets, [...links].reverse(),
      [...eligible].reverse(), new Map([...limits].reverse()))).toEqual(result);
    expect(preview([a, b], quotes, budgets, links)
      .map(r => [r.tradePlanId, r.desiredRegionalQuantity])).toEqual([["a", 8]]);
    expect(reserve([a, b], budgets, links).reservations.map(r => r.allocatedQuantity)).toEqual([0, 0]);
    expect(JSON.stringify(Object.values(budgets).map(map => [...map]))).toBe(before);
    expect([...limits]).toEqual([["a", ceiling], ["b", 8]]);
  });

  it.each([
    { capacity: 8, cash: 100 },
    { capacity: 100, cash: 16 },
  ])("reclaims shared cargo or cash (capacity=$capacity, cash=$cash)", ({ capacity, cash }) => {
    const link = edge(foreign, capacity);
    const a = req("a", link, iron, 3, { fxPoolPairId: pair });
    const b = req("b", link, wood, 2, { fxPoolPairId: pair });
    const budgets = balances([a, b], 100, 100, cash, 0);
    const quotes = [evidence(a, 0, 10), evidence(b, 0, 5)];
    expect(preview([a, b], quotes, budgets, [link], [link.linkId],
      new Map([["a", 3], ["b", 100]])).map(r => [r.tradePlanId, r.desiredRegionalQuantity]))
      .toEqual([["a", 3], ["b", 5]]);
    expect(preview([a, b], quotes, budgets, [link], [link.linkId],
      new Map([["a", 0], ["b", 100]])).map(r => [r.tradePlanId, r.desiredRegionalQuantity]))
      .toEqual([["b", 8]]);
  });

  it("requires exact ranked-plan coverage and finite nonnegative ceilings", () => {
    const link = edge(foreign);
    const a = req("a", link, wood, 3, { fxPoolPairId: pair });
    const quotes = [evidence(a, 0, 10)];
    const budgets = balances([a], 100, 100, 100, 0);
    const run = (limits: ReadonlyMap<string, number>) =>
      preview([a], quotes, budgets, [link], [link.linkId], limits);
    expect(() => run(new Map())).toThrow(/missing explicit Phase-7 actor ceiling/);
    expect(() => run(new Map([["a", 2], ["unknown", 0]]))).toThrow(/unranked plan/);
    for (const invalid of [-1, NaN, Infinity, -Infinity]) {
      expect(() => run(new Map([["a", invalid]]))).toThrow(/actor quantity ceiling/);
    }
    expect(run(new Map([["a", 100]])).map(r => r.desiredRegionalQuantity)).toEqual([8]);
  });

  it("includes domestic competitors in ranked stock competition but not FX evidence", () => {
    const cross = edge(foreign);
    const source = baseline.regions.get(cross.fromRegionId)!;
    const target = [...baseline.regions.values()].find(region =>
      region.regionId !== source.regionId &&
      region.settlementCurrencyId === source.settlementCurrencyId)!;
    const local = { ...cross, linkId: "link:pre-fx-domestic" as TransportLinkId,
      toRegionId: target.regionId };
    const a = req("domestic", local, wood, 3);
    const b = req("foreign", cross, wood, 2, { fxPoolPairId: pair });
    const budgets = balances([a, b], 9, 100, 100, 0);
    expect(preview([a, b], [evidence(a, 0, 10), evidence(b, 0, 5)], budgets,
      [local, cross]).map(r => [r.tradePlanId, r.desiredRegionalQuantity]))
      .toEqual([["foreign", 1]]);
    expect(preview([b], [evidence(b, 0, 5)], budgets, [cross])
      .map(r => r.desiredRegionalQuantity)).toEqual([8]);
    const quotes = [evidence(a, 0, 10), evidence(b, 0, 5)];
    const eligible = [local.linkId, cross.linkId];
    expect(preview([a, b], quotes, budgets, [local, cross], eligible,
      new Map([["domestic", 2], ["foreign", 8]]))
      .map(r => [r.tradePlanId, r.desiredRegionalQuantity])).toEqual([["foreign", 7]]);
    expect(() => preview([a, b], quotes, budgets, [local, cross], eligible,
      new Map([["foreign", 8]]))).toThrow(/missing explicit Phase-7 actor ceiling/);
  });

  function actorSeller(id: string, regionId: RegionId, residualQuantity: number): Phase7ActorResidualIntent {
    return { residualQuantity, intent: {
      id: createMarketIntentId("mi:" + id),
      actor: { type: "PRODUCTION_UNIT", productionUnitId: ("pu:" + id) as ProductionUnitId },
      regionId, goodId: wood, side: "SELL", purpose: "INVENTORY_REBALANCE",
      desiredQuantity: 20, minimumReserveQuantity: 0, inventoryBucket: "OUTPUT",
      sourcePlanId: "plan:" + id,
    }};
  }

  function actorBuyer(id: string, regionId: RegionId): Phase7ActorResidualIntent {
    return { residualQuantity: 20, remainingBuyerSpend: 100, intent: {
      id: createMarketIntentId("mi:" + id),
      actor: { type: "COHORT", cohortId: ("coh:" + id) as CohortId },
      regionId, goodId: wood, side: "BUY", purpose: "CONSUMPTION",
      desiredQuantity: 20, maxSpend: 100, sourcePlanId: "plan:" + id,
    }};
  }

  it.each([false, true])("attributes inverted FX-only attempts to all finite predecessors (residual=%s)", residual => {
    const first = { ...edge(foreign), linkId: "link:inversion-z" as TransportLinkId };
    const second = { ...first, linkId: "link:inversion-b" as TransportLinkId };
    const third = { ...first, linkId: "link:inversion-a" as TransportLinkId };
    const epsilon = config.numeric.rateEpsilon!;
    const make = (id: string, link: TransportLinkState, score: number, maximumOwnQuantity: number) =>
      req(id, link, wood, score, {
        candidate: candidate(id, link, wood, score, { maximumOwnQuantity }),
        fxPoolPairId: "fx:" + id,
      });
    const a = make("a", first, 3, 10);
    const b = make("b", second, 3 - 0.75 * epsilon, residual ? 3 : 10);
    const c = make("c", third, 3 - 1.5 * epsilon, residual ? 4 : 10);
    const requests = [a, b, c];
    const opening = residual ? 15 : 10;
    const baseRegional = balances(requests, opening, opening, 100, 100);
    const regional = { ...baseRegional, fxOutputByPairCurrency: new Map(baseRegional.fxOutputByPairCurrency)
      .set(phase7FxOutputKey("fx:a", a.candidate.sourceCurrencyId), 0) };
    const links = [first, second, third];
    const factors = new Map(links.map(l => [l.linkId, 1]));
    const eligible = new Set(links.map(l => l.linkId));
    const bounds = new Map([["a", 0], ["b", b.candidate.maximumOwnQuantity], ["c", c.candidate.maximumOwnQuantity]]);
    const seller = actorSeller("inversion-seller", first.fromRegionId, opening);
    const buyer = actorBuyer("inversion-buyer", first.toRegionId);
    const actorBudgets = {
      sellerExportableByEndpoint: new Map([[phase7SellerEndpointKey(seller.intent), opening]]),
      buyerCashByActorCurrency: new Map([[phase7BuyerActorCashKey(buyer.intent.actor,
        a.candidate.destinationCurrencyId), 100]]),
    };
    const actors = { sellers: [seller], buyers: [buyer] };
    const actorsByPlan = new Map(requests.map(r => [r.candidate.tradePlanId, actors]));
    const before = JSON.stringify([...Object.values(regional), ...Object.values(actorBudgets)].map(m => [...m]));
    const rank = (input: readonly Phase7AggregateReservationRequest[]) =>
      rankWithEpsilonTies(input.map(r => r.candidate), epsilon).map(r => r.tradePlanId);
    expect(rank(requests)).toEqual(["b", "a", "c"]);
    expect(rank([b, c])).toEqual(["c", "b"]);
    const production = reservePhase7AggregateTrades(worldWith(...links), config, [b, c],
      regional, factors, eligible);
    expect(production.reservations.map(r => [r.tradePlanId, r.allocatedQuantity]))
      .toEqual(residual ? [["c", 4], ["b", 3]] : [["c", 10], ["b", 0]]);
    const run = (input: readonly Phase7AggregateReservationRequest[]) => {
      const trace = reservePhase7AggregateTradesWithAttempts(
        worldWith(...links), config, input, regional, factors, eligible, bounds,
        { actorsByPlan, budgets: actorBudgets },
      );
      expect(trace.aggregate.reservations.filter(r => r.tradePlanId !== "a"))
        .toEqual(production.reservations);
      expect(trace.aggregate.reservations.map(r => [r.tradePlanId, r.allocatedQuantity]))
        .toEqual(residual ? [["c", 4], ["b", 3], ["a", 0]] : [["c", 10], ["b", 0], ["a", 0]]);
      expect(trace.actualPlanOrder).toEqual(["c", "b"]);
      expect(trace.hasRankConflict).toBe(true);
      expect(trace.attempts.map(r => [r.tradePlanId, r.desiredRegionalQuantity, r.actualPrefixLength]))
        .toEqual(residual ? [["c", 4, 0], ["b", 3, 1], ["a", 8, 2]] : [["c", 10, 0]]);
      expect(trace.aggregate.remainingExportableByOriginGood).toEqual(production.remainingExportableByOriginGood);
      expect(trace.aggregate.remainingImportDemandByDestinationGood).toEqual(production.remainingImportDemandByDestinationGood);
      expect(trace.aggregate.remainingBuyerCashByDestinationCurrency).toEqual(production.remainingBuyerCashByDestinationCurrency);
      expect(trace.aggregate.remainingFxOutputByPairCurrency).toEqual(production.remainingFxOutputByPairCurrency);
      expect(trace.aggregate.remainingCargoWeightByLink.get(first.linkId)).toBe(100);
      expect(new Map([...trace.aggregate.remainingCargoWeightByLink].filter(([id]) => id !== first.linkId)))
        .toEqual(production.remainingCargoWeightByLink);
      const actual = [b, c].map(r => ({
        candidate: r.candidate, ...actors, landedGrossUnitCostDest: r.landedGrossUnitCostDest,
        reservation: production.reservations.find(x => x.tradePlanId === r.candidate.tradePlanId)!,
      }));
      const preFx = input.map(r => ({ candidate: r.candidate, ...actors,
        landedGrossUnitCostDest: r.landedGrossUnitCostDest, desiredRegionalQuantity: r.candidate.maximumOwnQuantity }));
      const preview = (evidence = trace) =>
        previewPhase7ActorDemandFromActualAttempts(evidence, actual, preFx, actorBudgets, config);
      const lots = preview();
      expect(lots.map(l => [l.tradePlanId, l.desiredQuantity]))
        .toEqual(residual ? [["c", 4], ["b", 3], ["a", 8]] : [["c", 10]]);
      if (residual) {
        expect(() => preview({ ...trace, attempts: trace.attempts.map(r => r.tradePlanId === "a"
          ? { ...r, actualPrefixLength: 1 } : r) })).toThrow(/identity or prefix mismatch/);
      }
      expect(JSON.stringify([...Object.values(regional), ...Object.values(actorBudgets)].map(m => [...m]))).toBe(before);
      return { trace, lots };
    };
    expect(run([c, a, b])).toEqual(run(requests));
  });

  it.each([2, 0])("joint replay reclaims actual actor capacity (first match=%s)", firstQuantity => {
    const first = edge(foreign);
    const second = { ...first, linkId: "link:joint-alternate" as TransportLinkId };
    const a = req("a", first, wood, 3, { fxPoolPairId: pair });
    const b = req("b", second, wood, 2, { fxPoolPairId: pair });
    const s1 = actorSeller("a", first.fromRegionId, firstQuantity);
    const s2 = actorSeller("b", first.fromRegionId, 20);
    const buyer = actorBuyer("joint", first.toRegionId);
    const actors = new Map([["a", { sellers: [s1], buyers: [buyer] }],
      ["b", { sellers: [s2], buyers: [buyer] }]]);
    const actorBudgets = {
      sellerExportableByEndpoint: new Map([[phase7SellerEndpointKey(s1.intent), 20],
        [phase7SellerEndpointKey(s2.intent), 20]]),
      buyerCashByActorCurrency: new Map([[phase7BuyerActorCashKey(buyer.intent.actor,
        a.candidate.destinationCurrencyId), 16]]),
    };
    const regional = balances([a, b], 8, 8, 16, 0);
    const quotes = [evidence(a, 0, 10), evidence(b, 0, 5)];
    const before = JSON.stringify([...Object.values(regional), ...Object.values(actorBudgets)].map(map => [...map]));
    const run = (reverse = false) => previewPhase7JointPreFxActorDemand(
      worldWith(...(reverse ? [second, first] : [first, second])), config,
      reverse ? [...quotes].reverse() : quotes, regional,
      new Map([[first.linkId, 1], [second.linkId, 1]]), new Set([first.linkId, second.linkId]),
      policy, new Map([["a", pair], ["b", pair]]),
      reverse ? new Map([...actors].reverse()) : actors, actorBudgets);
    const lots = run();
    expect(lots.map(l => [l.tradePlanId, l.desiredQuantity])).toEqual(
      firstQuantity ? [["a", 2], ["b", 6]] : [["b", 8]]);
    expect(run(true)).toEqual(lots);
    expect(Object.isFrozen(lots)).toBe(true);
    expect(lots.every(l => Object.isFrozen(l))).toBe(true);
    expect(JSON.stringify([...Object.values(regional), ...Object.values(actorBudgets)].map(map => [...map]))).toBe(before);
    expect(reserve([a, b], regional, [first, second]).reservations.map(r => r.allocatedQuantity))
      .toEqual([0, 0]);
  });

  it("joint replay includes domestic competitors and shares the actual seller endpoint", () => {
    const cross = edge(foreign);
    const source = baseline.regions.get(cross.fromRegionId)!;
    const target = [...baseline.regions.values()].find(region =>
      region.regionId !== source.regionId && region.settlementCurrencyId === source.settlementCurrencyId)!;
    const local = { ...cross, linkId: "link:joint-domestic" as TransportLinkId, toRegionId: target.regionId };
    const a = req("domestic", local, wood, 3);
    const b = req("foreign", cross, wood, 2, { fxPoolPairId: pair });
    const seller = actorSeller("shared", cross.fromRegionId, 20);
    const d = actorBuyer("domestic", local.toRegionId);
    const f = actorBuyer("foreign", cross.toRegionId);
    const actorBudgets = {
      sellerExportableByEndpoint: new Map([[phase7SellerEndpointKey(seller.intent), 7]]),
      buyerCashByActorCurrency: new Map([
        [phase7BuyerActorCashKey(d.intent.actor, a.candidate.destinationCurrencyId), 4],
        [phase7BuyerActorCashKey(f.intent.actor, b.candidate.destinationCurrencyId), 100],
      ]),
    };
    const lots = previewPhase7JointPreFxActorDemand(worldWith(local, cross), config,
      [evidence(b, 0, 5), evidence(a, 0, 10)], balances([a, b], 8, 100, 100, 0),
      new Map([[local.linkId, 1], [cross.linkId, 1]]), new Set([local.linkId, cross.linkId]),
      policy, new Map([["foreign", pair]]), new Map([
        ["domestic", { sellers: [seller], buyers: [d] }],
        ["foreign", { sellers: [seller], buyers: [f] }],
      ]), actorBudgets);
    expect(lots.map(l => [l.tradePlanId, l.desiredQuantity])).toEqual([["foreign", 5]]);
  });

  it("joint replay fails closed on a later regional precision error without mutating inputs", () => {
    const first = edge(foreign);
    const second = { ...first, linkId: "link:joint-precision" as TransportLinkId };
    const a = req("a", first, wood, 3, { fxPoolPairId: pair });
    const b = req("b", second, wood, 2, { fxPoolPairId: pair });
    const s1 = actorSeller("first", first.fromRegionId, 2);
    const s2 = actorSeller("second", first.fromRegionId, 3);
    const buyer = actorBuyer("precision", first.toRegionId);
    const regional = balances([a, b], 1e16, 20, 100, 0);
    const actorBudgets = {
      sellerExportableByEndpoint: new Map([[phase7SellerEndpointKey(s1.intent), 20],
        [phase7SellerEndpointKey(s2.intent), 20]]),
      buyerCashByActorCurrency: new Map([[phase7BuyerActorCashKey(buyer.intent.actor,
        a.candidate.destinationCurrencyId), 100]]),
    };
    const before = JSON.stringify([...Object.values(regional), ...Object.values(actorBudgets)].map(map => [...map]));
    const run = () => previewPhase7JointPreFxActorDemand(worldWith(first, second), config,
      [evidence(a, 0, 10), evidence(b, 0, 5)], regional,
      new Map([[first.linkId, 1], [second.linkId, 1]]), new Set([first.linkId, second.linkId]),
      policy, new Map([["a", pair], ["b", pair]]), new Map([
        ["a", { sellers: [s1], buyers: [buyer] }],
        ["b", { sellers: [s2], buyers: [buyer] }],
      ]), actorBudgets);
    expect(run).toThrow(/export stock reservation lost numeric precision/);
    expect(JSON.stringify([...Object.values(regional), ...Object.values(actorBudgets)].map(map => [...map]))).toBe(before);
    expect(run).toThrow(/export stock reservation lost numeric precision/);
  });

  it("values joint demand after domestic competition, independently of FX liquidity", () => {
    const cross = edge(foreign);
    const source = baseline.regions.get(cross.fromRegionId)!;
    const target = [...baseline.regions.values()].find(region =>
      region.regionId !== source.regionId &&
      region.settlementCurrencyId === source.settlementCurrencyId)!;
    const local = { ...cross, linkId: "link:valued-domestic" as TransportLinkId,
      toRegionId: target.regionId };
    const canonicalPair = "fxpool:currency:alpha-currency:beta";
    const { pool, owningAuthorityId } = resolveCanonicalFxPool(baseline, canonicalPair);
    const a = req("domestic", local, wood, 3);
    const b = req("foreign", cross, wood, 2, { fxPoolPairId: canonicalPair });
    const seller = actorSeller("valued-shared", cross.fromRegionId, 20);
    const d = actorBuyer("valued-domestic", local.toRegionId);
    const f = actorBuyer("valued-foreign", cross.toRegionId);
    const actorBudgets = {
      sellerExportableByEndpoint: new Map([[phase7SellerEndpointKey(seller.intent), 7]]),
      buyerCashByActorCurrency: new Map([
        [phase7BuyerActorCashKey(d.intent.actor, a.candidate.destinationCurrencyId), 4],
        [phase7BuyerActorCashKey(f.intent.actor, b.candidate.destinationCurrencyId), 100],
      ]),
    };
    const actors = new Map([
      ["domestic", { sellers: [seller], buyers: [d] }],
      ["foreign", { sellers: [seller], buyers: [f] }],
    ]);
    const quotes = [evidence(a, 0, 10), evidence(b, 0, 5)];
    const regional = balances([a, b], 8, 100, 100, 0);
    const world = { ...baseline, ...worldWith(local, cross) };
    const owner = world.monetaryAuthorities.get(owningAuthorityId)!;
    const thin = { ...world, monetaryAuthorities: new Map(world.monetaryAuthorities)
      .set(owningAuthorityId, { ...owner, fxPools: new Map(owner.fxPools)
        .set(canonicalPair, { ...pool, cash: new Map([
          [pool.baseCurrencyId, pool.minOperationalReserveBase],
          [pool.quoteCurrencyId, pool.minOperationalReserveQuote],
        ]) }) }) };
    const snapshot = () => JSON.stringify([...Object.values(regional),
      ...Object.values(actorBudgets), pool.cash].map(map => [...map]));
    const before = snapshot();
    const run = (state: WorldState, reverse = false, pairId = canonicalPair,
      budgets = regional) => previewPhase7JointPreFxCurrencyDemand(state, 7,
      reverse ? [...quotes].reverse() : quotes, budgets,
      new Map([[local.linkId, 1], [cross.linkId, 1]]),
      new Set([local.linkId, cross.linkId]), policy, new Map([["foreign", pairId]]),
      reverse ? new Map([...actors].reverse()) : actors, actorBudgets);
    const valued = run(world);
    const reverseFx = b.candidate.sourceCurrencyId === pool.quoteCurrencyId;
    const requiredInput = reverseFx
      ? 10 / (pool.spotRateQuotePerBase * (1 - pool.transactionSpread))
      : 10 * pool.spotRateQuotePerBase * (1 + pool.transactionSpread);
    expect(valued).toEqual([{
      tradePlanId: "foreign", sellerIntentId: seller.intent.id, buyerIntentId: f.intent.id,
      sourceCurrencyId: b.candidate.sourceCurrencyId,
      destinationCurrencyId: b.candidate.destinationCurrencyId,
      desiredQuantity: 5, tick: 7, pairId: canonicalPair,
      direction: reverseFx ? "BASE_TO_QUOTE" : "QUOTE_TO_BASE",
      desiredOutputAmount: 10, requiredInputAmountAtDesiredOutput: expect.closeTo(requiredInput, 12),
    }]);
    expect(run(thin, true)).toEqual(valued);
    expect(Object.isFrozen(valued) && Object.isFrozen(valued[0])).toBe(true);
    expect(snapshot()).toBe(before);
    const missingPair = "fx:missing";
    const invalid = balances([a, { ...b, fxPoolPairId: missingPair }], 8, 100, 100, 0);
    expect(() => run(world, false, missingPair, invalid)).toThrow(/Unknown canonical FX pair/);
    expect(snapshot()).toBe(before);
    expect(run(world)).toEqual(valued);
  });


  it.each([0, 2])("captures actual processed-plan prefixes, not lot indices (first fill=%s)", firstFill => {
    const first = edge(foreign);
    const second = { ...first, linkId: "link:finite-refused" as TransportLinkId };
    const excluded = { ...first, linkId: "link:fx-excluded" as TransportLinkId };
    const a = req("a", first, wood, 3, { fxPoolPairId: pair });
    const b = req("b", second, wood, 2, { fxPoolPairId: pair });
    const later = req("excluded", excluded, wood, 1, { fxPoolPairId: pair });
    const seller = actorSeller("prefix-boundary-seller", first.fromRegionId, 20);
    const otherSeller = { ...seller, intent: { ...seller.intent,
      id: createMarketIntentId("mi:prefix-boundary-other-seller") } };
    const buyer = actorBuyer("prefix-boundary-buyer", first.toRegionId);
    const actorBudgets = {
      sellerExportableByEndpoint: new Map([[phase7SellerEndpointKey(seller.intent), 8]]),
      buyerCashByActorCurrency: new Map([[phase7BuyerActorCashKey(buyer.intent.actor,
        a.candidate.destinationCurrencyId), 16]]),
    };
    const firstReservation = reserve([a], balances([a], 8, 8, 16, firstFill * 2), [first]).reservations[0]!;
    const refusedReservation = reserve([b], balances([b], 8, 8, 16, 0), [second]).reservations[0]!;
    const actual = [
      { candidate: a.candidate, reservation: firstReservation, sellers: [seller, otherSeller],
        buyers: [buyer], landedGrossUnitCostDest: a.landedGrossUnitCostDest },
      { candidate: b.candidate, reservation: refusedReservation, sellers: [seller],
        buyers: [buyer], landedGrossUnitCostDest: b.landedGrossUnitCostDest },
    ];
    const eps = [config.numeric.rateEpsilon!, config.numeric.quantityEpsilon!,
      config.numeric.moneyEpsilon!] as const;
    const before = JSON.stringify(Object.values(actorBudgets).map(map => [...map]));
    const run = (requests = actual, indices = new Set([0, 1, 2])) =>
      matchPhase7ActorIntentsWithPrefixes(requests, actorBudgets, ...eps, indices);
    const traced = run();
    expect(traced.result).toEqual(matchPhase7ActorIntents(actual, actorBudgets, ...eps));
    expect(traced.actualPlanOrder).toEqual(["a", "b"]);
    expect(traced.prefixes.get(0)!.lots).toHaveLength(0);
    expect(traced.prefixes.get(1)!.lots).toHaveLength(firstFill === 0 ? 0 : 2);
    expect(traced.prefixes.get(2)).toEqual(traced.prefixes.get(1));
    expect(traced.prefixes.get(1)!.remainingSellerByEndpoint.get(
      phase7SellerEndpointKey(seller.intent))).toBe(8 - firstFill);
    expect(traced.prefixes.get(1)!.remainingBuyerCashByActorCurrency.get(
      phase7BuyerActorCashKey(buyer.intent.actor, a.candidate.destinationCurrencyId))).toBe(16 - 2 * firstFill);
    const request = { candidate: later.candidate, sellers: [seller], buyers: [buyer],
      landedGrossUnitCostDest: later.landedGrossUnitCostDest, desiredRegionalQuantity: 8 };
    for (const index of [1, 2]) {
      const prefix = traced.prefixes.get(index)!;
      const preview = () => previewPhase7ActorDemandAfterActualPrefix(request, prefix, config);
      expect(preview().map(lot => lot.desiredQuantity)).toEqual([8 - firstFill]);
      expect(preview()).toEqual(preview());
    }
    expect(run([...actual].reverse())).toEqual(traced);
    expect([...run(actual, new Set([1])).prefixes.keys()]).toEqual([1]);
    expect(() => run(actual, new Set([3]))).toThrow(/invalid actual actor prefix length/);
    expect(JSON.stringify(Object.values(actorBudgets).map(map => [...map]))).toBe(before);
  });

  it.each([0, 4, 16])("previews a later actor attempt from actual prefix at FX output %s", headroom => {
    const first = edge(foreign);
    const second = { ...first, linkId: "link:actual-prefix-alternate" as TransportLinkId };
    const a = req("a", first, wood, 3, { fxPoolPairId: pair });
    const b = req("b", second, wood, 2, { fxPoolPairId: pair });
    const seller = actorSeller("actual-prefix-shared-seller", first.fromRegionId, 20);
    const buyer = actorBuyer("actual-prefix-shared-buyer", first.toRegionId);
    // Different intent, same physical wallet: the untouched intent's opening
    // spend must not recreate cash already debited by the actual prefix.
    const other = { ...buyer, intent: { ...buyer.intent,
      id: createMarketIntentId("mi:actual-prefix-other") } };
    const independentSeller = actorSeller("actual-prefix-independent-seller", first.fromRegionId, 20);
    const independentBuyer = actorBuyer("actual-prefix-independent-buyer", first.toRegionId);
    const actorBudgets = {
      sellerExportableByEndpoint: new Map([[phase7SellerEndpointKey(seller.intent), 8],
        [phase7SellerEndpointKey(independentSeller.intent), 8]]),
      buyerCashByActorCurrency: new Map([[phase7BuyerActorCashKey(buyer.intent.actor,
        a.candidate.destinationCurrencyId), 16], [phase7BuyerActorCashKey(independentBuyer.intent.actor,
        a.candidate.destinationCurrencyId), 16]]),
    };
    const reservation = reserve([a], balances([a], 8, 8, 16, headroom), [first]).reservations[0]!;
    expect(reservation.allocatedQuantity).toBe(headroom / 2);
    const request = {
      candidate: a.candidate, reservation, sellers: [seller], buyers: [buyer],
      landedGrossUnitCostDest: a.landedGrossUnitCostDest,
    };
    const match = (entry = request) => matchPhase7ActorIntents([entry],
      actorBudgets, config.numeric.rateEpsilon!, config.numeric.quantityEpsilon!,
      config.numeric.moneyEpsilon!);
    // Opposite-side actors still need globally distinct intent IDs.
    const duplicate = { ...buyer, intent: { ...buyer.intent, id: seller.intent.id } };
    expect(() => match({ ...request, buyers: [duplicate] }))
      .toThrow(/duplicate Phase-7 actor intent in plan/);
    const prefix = match();
    const snapshot = () => JSON.stringify([...Object.values(actorBudgets),
      prefix.remainingSellerByIntent, prefix.remainingBuyerByIntent,
      prefix.remainingSellerByEndpoint, prefix.remainingBuyerCashByActorCurrency,
      prefix.remainingBuyerSpendByIntent].map(map => [...map]));
    const before = snapshot();
    const run = (entry = other, actual = prefix, source = seller) => previewPhase7ActorDemandAfterActualPrefix({
      candidate: b.candidate, sellers: [source], buyers: [entry],
      landedGrossUnitCostDest: b.landedGrossUnitCostDest, desiredRegionalQuantity: 8,
    }, actual, config);
    const remaining = 8 - headroom / 2;
    expect(run().map(lot => [lot.buyerIntentId, lot.desiredQuantity]))
      .toEqual(remaining ? [[other.intent.id, remaining]] : []);
    expect(run(buyer).map(lot => lot.desiredQuantity)).toEqual(remaining ? [remaining] : []);
    // Isolate each constraint: an independent seller cannot recreate the
    // shared wallet, and an independent wallet cannot recreate shared stock.
    expect(run(other, prefix, independentSeller).map(lot => lot.desiredQuantity))
      .toEqual(remaining ? [remaining] : []);
    expect(run(independentBuyer).map(lot => lot.desiredQuantity))
      .toEqual(remaining ? [remaining] : []);
    expect(run(independentBuyer, prefix, independentSeller).map(lot => lot.desiredQuantity))
      .toEqual([8]);
    expect(run()).toEqual(run());
    expect(snapshot()).toBe(before);
    expect(() => run(buyer, { ...prefix, remainingBuyerByIntent: new Map(
      [[buyer.intent.id, buyer.residualQuantity + 1]]) }))
      .toThrow(/actual-prefix intent residual increased/);
    expect(snapshot()).toBe(before);
  });


  it.each([false, true])("debits actual owner-sized reservations before FX-only excluded attempts (domestic=%s)", withDomestic => {
    const first = edge(foreign);
    const second = { ...first, linkId: "link:finite-actor-excluded" as TransportLinkId };
    const a = req("a", first, wood, 3, { fxPoolPairId: "fx:a" });
    const b = req("b", second, wood, 2, { fxPoolPairId: "fx:b" });
    const source = baseline.regions.get(first.fromRegionId)!;
    const target = [...baseline.regions.values()].find(region =>
      region.regionId !== source.regionId &&
      region.settlementCurrencyId === source.settlementCurrencyId)!;
    const local = { ...first, linkId: "link:finite-actor-domestic" as TransportLinkId,
      toRegionId: target.regionId };
    const d = req("domestic", local, wood, 4);
    const requests = withDomestic ? [d, a, b] : [a, b];
    const links = withDomestic ? [local, first, second] : [first, second];
    const opening = balances(requests, 8, 8, 100, 16);
    const regional = { ...opening, fxOutputByPairCurrency: new Map(opening.fxOutputByPairCurrency)
      .set(phase7FxOutputKey("fx:b", b.candidate.sourceCurrencyId), 0) };
    const seller = actorSeller("finite-owner-seller", first.fromRegionId, 20);
    const buyerA = { ...actorBuyer("finite-owner-a", first.toRegionId), residualQuantity: 2 };
    const buyerB = actorBuyer("finite-owner-b", second.toRegionId);
    const buyerD = { ...actorBuyer("finite-owner-domestic", local.toRegionId), residualQuantity: 1 };
    const actors = new Map([
      ["a", { sellers: [seller], buyers: [buyerA] }],
      ["b", { sellers: [seller], buyers: [buyerB] }],
      ...(withDomestic ? [["domestic", { sellers: [seller], buyers: [buyerD] }] as const] : []),
    ]);
    const actorBudgets = {
      sellerExportableByEndpoint: new Map([[phase7SellerEndpointKey(seller.intent), 8]]),
      buyerCashByActorCurrency: new Map([
        [phase7BuyerActorCashKey(buyerA.intent.actor, a.candidate.destinationCurrencyId), 100],
        [phase7BuyerActorCashKey(buyerB.intent.actor, b.candidate.destinationCurrencyId), 100],
        [phase7BuyerActorCashKey(buyerD.intent.actor, d.candidate.destinationCurrencyId), 100],
      ]),
    };
    const bounds = new Map([["a", 8], ["b", 0]]);
    if (withDomestic) bounds.set("domestic", 8);
    const factors = new Map(links.map(l => [l.linkId, 1]));
    const eligible = new Set(links.map(l => l.linkId));
    const before = JSON.stringify([...Object.values(regional), ...Object.values(actorBudgets)]
      .map(map => [...map]));
    const run = (reverse: boolean) => {
      const input = reverse ? [...requests].reverse() : requests;
      const trace = reservePhase7AggregateTradesWithAttempts(
        worldWith(...links), config, input, regional, factors, eligible, bounds,
        { actorsByPlan: actors, budgets: actorBudgets },
      );
      const residual = withDomestic ? 5 : 6;
      expect(trace.aggregate.reservations.map(r => [r.tradePlanId, r.allocatedQuantity]))
        .toEqual(withDomestic ? [["domestic", 1], ["a", 2], ["b", 0]] : [["a", 2], ["b", 0]]);
      expect(trace.attempts.map(r => [r.tradePlanId, r.desiredRegionalQuantity]))
        .toEqual([["a", withDomestic ? 7 : 8], ["b", residual]]);
      expect(trace.aggregate.remainingExportableByOriginGood.get(
        phase7RegionGoodKey(first.fromRegionId, wood))).toBe(residual);
      expect(trace.aggregate.remainingFxOutputByPairCurrency.get(
        phase7FxOutputKey("fx:a", a.candidate.sourceCurrencyId))).toBe(12);
      expect(trace.aggregate.remainingFxOutputByPairCurrency.get(
        phase7FxOutputKey("fx:b", b.candidate.sourceCurrencyId))).toBe(0);
      const actual = input.filter(r => r.candidate.tradePlanId !== "b").map(r => ({
        candidate: r.candidate, ...actors.get(r.candidate.tradePlanId)!,
        landedGrossUnitCostDest: r.landedGrossUnitCostDest,
        reservation: trace.aggregate.reservations.find(x => x.tradePlanId === r.candidate.tradePlanId)!,
      }));
      const preFx = input.map(r => ({
        candidate: r.candidate, ...actors.get(r.candidate.tradePlanId)!,
        landedGrossUnitCostDest: r.landedGrossUnitCostDest, desiredRegionalQuantity: 8,
      }));
      const lots = previewPhase7ActorDemandFromActualAttempts(trace, actual, preFx, actorBudgets, config);
      expect(lots.map(l => [l.tradePlanId, l.desiredQuantity])).toEqual([["a", 2], ["b", residual]]);
      expect(JSON.stringify([...Object.values(regional), ...Object.values(actorBudgets)]
        .map(map => [...map]))).toBe(before);
      return { trace, lots };
    };
    expect(run(true)).toEqual(run(false));
    // The old region-only path debits the ceiling, not the actor fill.
    const provisional = reservePhase7AggregateTradesWithAttempts(
      worldWith(...links), config, requests, regional, factors, eligible, bounds,
    );
    expect(provisional.attempts.some(r => r.tradePlanId === "b")).toBe(false);
  });

  it.each([0, 2, 8])("binds regional FX attempts to strict finite actor prefixes (%s)", fill => {
    const first = edge(foreign);
    const second = { ...first, linkId: "link:joint-actual-attempt" as TransportLinkId };
    const a = req("a", first, wood, 3, { fxPoolPairId: "fx:a" });
    const b = req("b", second, wood, 2, { fxPoolPairId: "fx:b" });
    const requests = [a, b];
    const regional = balances(requests, 8, 8, 16, 16);
    const links = [first, second];
    const factors = new Map(links.map(l => [l.linkId, 1]));
    const eligible = new Set(links.map(l => l.linkId));
    const bounds = new Map([["a", fill], ["b", 8]]);
    const seller = actorSeller("joint-actual-seller", first.fromRegionId, 20);
    const buyer = actorBuyer("joint-actual-buyer", first.toRegionId);
    const actorBudgets = {
      sellerExportableByEndpoint: new Map([[phase7SellerEndpointKey(seller.intent), 8]]),
      buyerCashByActorCurrency: new Map([[phase7BuyerActorCashKey(buyer.intent.actor,
        a.candidate.destinationCurrencyId), 16]]),
    };
    const snapshot = () => JSON.stringify([...Object.values(regional),
      ...Object.values(actorBudgets)].map(map => [...map]));
    const before = snapshot();
    const run = (reverse = false) => {
      const ordered = reverse ? [...requests].reverse() : requests;
      const trace = reservePhase7AggregateTradesWithAttempts(
        worldWith(...links), config, ordered, regional, factors, eligible, bounds);
      const finite = ordered.filter(r => bounds.get(r.candidate.tradePlanId)! > 0)
        .map(r => ({ ...r, candidate: { ...r.candidate,
          maximumOwnQuantity: bounds.get(r.candidate.tradePlanId)! } }));
      const aggregate = reserve(finite, regional, links);
      const actual = finite.map(r => ({
        candidate: r.candidate, sellers: [seller], buyers: [buyer],
        landedGrossUnitCostDest: r.landedGrossUnitCostDest,
        reservation: aggregate.reservations.find(x => x.tradePlanId === r.candidate.tradePlanId)!,
      }));
      const preFx = ordered.map(r => ({
        candidate: r.candidate, sellers: [seller], buyers: [buyer],
        landedGrossUnitCostDest: r.landedGrossUnitCostDest, desiredRegionalQuantity: 8,
      }));
      const preview = (evidence = trace, matched = actual) =>
        previewPhase7ActorDemandFromActualAttempts(evidence, matched, preFx, actorBudgets, config);
      const lots = preview();
      expect(lots.map(l => [l.tradePlanId, l.desiredQuantity]))
        .toEqual(fill === 8 ? [["a", 8]] : [["a", 8], ["b", 8 - fill]]);
      expect(Object.isFrozen(lots)).toBe(true);
      expect(() => preview({ ...trace, hasRankConflict: true })).toThrow(/rank conflict/);
      expect(() => preview({ ...trace, attempts: [...trace.attempts, trace.attempts[0]!] }))
        .toThrow(/identity or prefix mismatch/);
      const wrong = actual.map((r, index) => index === 0 ? { ...r,
        reservation: { ...r.reservation, allocatedQuantity: r.reservation.allocatedQuantity + 1 },
      } : r);
      expect(() => preview(trace, wrong)).toThrow(/reservation mismatch/);
      expect(snapshot()).toBe(before);
      return lots;
    };
    expect(run(true)).toEqual(run());
  });

});
