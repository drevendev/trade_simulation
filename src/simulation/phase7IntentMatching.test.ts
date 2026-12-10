/** M5 #670: pure actor-level Phase-7 intent matching and residual ledgers. */
import { describe, expect, it } from "vitest";
import { EXACT_ZERO, exactAdd, exactCompare, exactFromNumber, exactNegate, exactSubtract } from "../domain/exactStockAmount";
import type { CohortId, CurrencyId, GoodId, ProductionUnitId, RegionId, TransportLinkId } from "../domain/id";
import { createMarketIntentId, type MarketIntent } from "./marketIntent";
import type { Phase7EligibleTradeCandidate } from "./tradeCandidateSelection";
import type { Phase7AggregateReservation } from "./phase7AggregateReservation";
import {
  matchPhase7ActorIntents, phase7BuyerActorCashKey, phase7SellerEndpointKey,
  Phase7ConcreteIntentBudgetError,
  type Phase7ActorMatchRequest, type Phase7ActorResidualIntent, type Phase7ActorMatchBudgets,
} from "./phase7IntentMatching";

const origin = "r:source" as RegionId;
const dest = "r:destination" as RegionId;
const good = "good:wood" as GoodId;
const currency = "cur:gold" as CurrencyId;
const link = "link:source-destination" as TransportLinkId;

function seller(id: string, quantity: number, owner: string = id): Phase7ActorResidualIntent {
  const intent: MarketIntent = {
    id: createMarketIntentId("mi:" + id),
    actor: { type: "PRODUCTION_UNIT", productionUnitId: ("pu:" + owner) as ProductionUnitId },
    regionId: origin, goodId: good, side: "SELL", purpose: "INVENTORY_REBALANCE",
    desiredQuantity: quantity, minimumReserveQuantity: 0, inventoryBucket: "OUTPUT",
    sourcePlanId: "plan:" + id,
  };
  return { intent, residualQuantity: quantity };
}
function buyer(id: string, quantity: number, owner: string = id): Phase7ActorResidualIntent {
  const intent: MarketIntent = {
    id: createMarketIntentId("mi:" + id),
    actor: { type: "COHORT", cohortId: ("coh:" + owner) as CohortId },
    regionId: dest, goodId: good, side: "BUY", purpose: "CONSUMPTION",
    desiredQuantity: quantity, maxSpend: 100, sourcePlanId: "plan:" + id,
  };
  return { intent, residualQuantity: quantity, remainingBuyerSpend: 100 };
}
function request(
  plan: string, quantity: number,
  sellers: readonly Phase7ActorResidualIntent[],
  buyers: readonly Phase7ActorResidualIntent[],
  overrides: Partial<Phase7ActorMatchRequest> = {},
): Phase7ActorMatchRequest {
  const candidate: Phase7EligibleTradeCandidate = {
    tradePlanId: plan, linkId: link,
    originRegionId: origin, destinationRegionId: dest, goodId: good,
    sourceCurrencyId: currency, destinationCurrencyId: currency,
    sourceSellerNetUnitPrice: 1, destinationReferenceNetUnitPrice: 2,
    estimatedTransportUnitCostDest: 0, estimatedTariffRate: 0,
    estimatedFxInputPerSourceCurrency: 1, shortageRateDestination: 0.2,
    score: plan === "a" ? 2 : 1, maximumOwnQuantity: 20,
  };
  const reservation: Phase7AggregateReservation = {
    tradePlanId: plan, linkId: link, goodId: good, allocatedQuantity: quantity,
    cargoWeightReserved: quantity, buyerCashReservedDest: quantity,
    fxPoolOutputReservedSource: 0, refusal: null,
  };
  return { candidate, reservation, sellers, buyers, landedGrossUnitCostDest: 1, ...overrides };
}
function budgets(
  sellers: readonly Phase7ActorResidualIntent[],
  buyers: readonly Phase7ActorResidualIntent[],
  physicalOverride?: number,
  buyerCashOverride?: number,
): Phase7ActorMatchBudgets {
  const endpoint = new Map<string, number>();
  for (const s of sellers) endpoint.set(phase7SellerEndpointKey(s.intent), physicalOverride ?? s.residualQuantity);
  const cash = new Map<string, number>();
  for (const b of buyers) cash.set(phase7BuyerActorCashKey(b.intent.actor, currency), buyerCashOverride ?? 100);
  return { sellerExportableByEndpoint: endpoint, buyerCashByActorCurrency: cash };
}
const match = (requests: readonly Phase7ActorMatchRequest[], b: Phase7ActorMatchBudgets) =>
  matchPhase7ActorIntents(requests, b, 1e-9, 1e-9, 1e-9);

describe("M5 #1300 concrete lot intent authorization", () => {
  for (const kind of ["seller intent", "buyer intent", "buyer intent spend"] as const) {
    it("refuses exact " + kind + " overcommit even with ample physical owner balances", () => {
      const first = [0.03, 0.09, 0.88];
      const second = [0.03, 0.74, 0.23];
      const sellers = (kind === "seller intent" ? second : first).map((q, i) => seller("s" + i, q));
      const buyers = (kind === "seller intent" ? first : second).map((q, i) => {
        const b = buyer("b" + i, kind === "buyer intent spend" ? 1 : q);
        return kind === "buyer intent spend"
          ? { ...b, intent: { ...b.intent, maxSpend: q }, remainingBuyerSpend: q }
          : b;
      });
      const balances = budgets(sellers, buyers, 100, 100);
      for (const reverse of [false, true]) {
        const input = request("a", 1, reverse ? [...sellers].reverse() : sellers,
          reverse ? [...buyers].reverse() : buyers);
        const before = structuredClone({ input, balances });
        let failure: unknown;
        try { match([input], balances); } catch (error) { failure = error; }
        expect(failure).toBeInstanceOf(Phase7ConcreteIntentBudgetError);
        expect(failure).toMatchObject({
          tradePlanId: "a", budgetKind: kind,
          message: "Phase-7 concrete " + kind + " exceeds exact opening budget",
        });
        expect({ input, balances }).toEqual(before);
      }
    });
  }


  it("identifies the failing ranked plan after an independent successful prefix", () => {
    const prefixSeller = seller("prefix-s", 0.25);
    const prefixBuyer = buyer("prefix-b", 0.25);
    const sellers = [0.03, 0.09, 0.88].map((q, i) => seller("s" + i, q));
    const buyers = [0.03, 0.74, 0.23].map((q, i) => buyer("b" + i, q));
    const balances = budgets([prefixSeller, ...sellers], [prefixBuyer, ...buyers], 100, 100);
    const prefix = request("a", 0.25, [prefixSeller], [prefixBuyer]);
    const saturated = request("b", 1, sellers, buyers);
    expect(match([prefix], balances).lots.map(lot => lot.quantity)).toEqual([0.25]);
    for (const input of [[prefix, saturated], [saturated, prefix]]) {
      const before = structuredClone({ input, balances });
      let failure: unknown;
      try { match(input, balances); } catch (error) { failure = error; }
      expect(failure).toBeInstanceOf(Phase7ConcreteIntentBudgetError);
      expect(failure).toMatchObject({
        tradePlanId: "b", intentId: "mi:b1", budgetKind: "buyer intent",
      });
      expect({ input, balances }).toEqual(before);
    }
    let invalid: unknown;
    try { match([prefix, prefix], balances); } catch (error) { invalid = error; }
    expect(invalid).toBeInstanceOf(Error);
    expect(invalid).not.toBeInstanceOf(Phase7ConcreteIntentBudgetError);
  });

  // An upstream owner can reduce the ceiling BEFORE reservation. Keep the
  // strict saturated refusals above: this is not permission to clip them.
  // The chosen ceiling is four adjacent binary64 steps below 1. Its four
  // lots have no unobservable dust payment at these three quote prices.
  for (const quote of [0.089, 0.3, 1]) {
    for (const swap of [false, true]) {
      it(`accepts an externally sized fractional reservation at quote ${quote}, swapped=${swap}`, () => {
        const first = [0.03, 0.09, 0.88];
        const second = [0.03, 0.74, 0.23];
        const sellers = (swap ? second : first).map((q, i) => seller("s" + i, q));
        const buyers = (swap ? first : second).map((q, i) => {
          const b = buyer("b" + i, q);
          return { ...b, intent: { ...b.intent, maxSpend: q * quote },
            remainingBuyerSpend: q * quote };
        });
        const balances = budgets(sellers, buyers, 100, 100);
        const sized = (quantity: number) => {
          const base = request("a", quantity, sellers, buyers);
          return { ...base, landedGrossUnitCostDest: quote,
            reservation: { ...base.reservation, buyerCashReservedDest: quantity * quote } };
        };
        const saturated = sized(1);
        expect(() => match([saturated], balances))
          .toThrow(/exceeds exact opening budget/);

        const quantity = 0.9999999999999996;
        const input = sized(quantity);
        const before = structuredClone({ input, balances });
        const out = match([input], balances);
        expect(out.lots.map(lot => lot.quantity)).toEqual([
          0.029999999999999985, 0.08999999999999996,
          0.6499999999999997, 0.22999999999999987,
        ]);
        expect(match([{ ...input, sellers: [...sellers].reverse(),
          buyers: [...buyers].reverse() }], balances)).toEqual(out);

        const exactSum = (values: readonly number[]) =>
          values.reduce((total, value) => exactAdd(total, exactFromNumber(value)), EXACT_ZERO);
        const tolerance = exactFromNumber(1e-9);
        // Verify the emitted lots, not the provisional proportional shares.
        // Also check each positive debit progresses both the receipt-order
        // remaining Number balance and cumulative Number accumulator.
        const assertDebits = (opening: number, debits: readonly number[], closing: number) => {
          expect(debits.length).toBeGreaterThan(0);
          const total = exactSum(debits);
          expect(exactCompare(total, exactFromNumber(opening))).toBeLessThanOrEqual(0);
          let remaining = opening;
          let accumulated = 0;
          for (const debit of debits) {
            expect(debit).toBeGreaterThan(0);
            expect(debit).toBeLessThanOrEqual(remaining);
            const next = remaining - debit;
            const sum = accumulated + debit;
            expect(next).toBeLessThan(remaining);
            expect(sum).toBeGreaterThan(accumulated);
            expect(Math.abs((remaining - next) - debit)).toBeLessThanOrEqual(1e-9);
            expect(Math.abs((sum - accumulated) - debit)).toBeLessThanOrEqual(1e-9);
            expect(Math.abs((opening - next) - sum)).toBeLessThanOrEqual(1e-9);
            remaining = next;
            accumulated = sum;
          }
          const error = exactSubtract(
            exactSubtract(exactFromNumber(opening), exactFromNumber(closing)), total,
          );
          expect(exactCompare(error, tolerance)).toBeLessThanOrEqual(0);
          expect(exactCompare(error, exactNegate(tolerance))).toBeGreaterThanOrEqual(0);
        };
        assertDebits(quantity, out.lots.map(lot => lot.quantity), 0);
        assertDebits(quantity * quote, out.lots.map(lot => lot.quantity * quote), 0);
        for (const s of sellers) {
          const amounts = out.lots.filter(lot => lot.sellerIntentId === s.intent.id)
            .map(lot => lot.quantity);
          assertDebits(s.residualQuantity, amounts, out.remainingSellerByIntent.get(s.intent.id)!);
          const key = phase7SellerEndpointKey(s.intent);
          assertDebits(100, amounts, out.remainingSellerByEndpoint.get(key)!);
        }
        for (const b of buyers) {
          const amounts = out.lots.filter(lot => lot.buyerIntentId === b.intent.id)
            .map(lot => lot.quantity);
          const payments = amounts.map(q => q * quote);
          assertDebits(b.residualQuantity, amounts, out.remainingBuyerByIntent.get(b.intent.id)!);
          assertDebits(b.remainingBuyerSpend, payments, out.remainingBuyerSpendByIntent.get(b.intent.id)!);
          const key = phase7BuyerActorCashKey(b.intent.actor, currency);
          assertDebits(100, payments, out.remainingBuyerCashByActorCurrency.get(key)!);
        }
        expect({ input, balances }).toEqual(before);
      });
    }
  }

  it("accepts exact split lots and reconciles each quantity and spend residual", () => {
    const sellers = [seller("s0", 0.25), seller("s1", 0.75)];
    const buyers = [0.5, 0.5].map((q, i) => {
      const b = buyer("b" + i, q);
      return { ...b, intent: { ...b.intent, maxSpend: q }, remainingBuyerSpend: q };
    });
    const balances = budgets(sellers, buyers, 100, 100);
    const input = request("a", 1, sellers, buyers);
    const before = structuredClone({ input, balances });
    const result = match([input], balances);
    expect(result.lots.map(lot => [lot.sellerIntentId, lot.buyerIntentId, lot.quantity])).toEqual([
      ["mi:s0", "mi:b0", 0.25], ["mi:s1", "mi:b0", 0.25], ["mi:s1", "mi:b1", 0.5],
    ]);
    for (const residual of [result.remainingSellerByIntent, result.remainingBuyerByIntent,
      result.remainingBuyerSpendByIntent]) {
      expect([...residual.values()]).toEqual([0, 0]);
    }
    expect(match([request("a", 1, [...sellers].reverse(), [...buyers].reverse())], balances))
      .toEqual(result);
    expect({ input, balances }).toEqual(before);
  });
});

describe("M5 #1300 exact cumulative per-intent commitments", () => {
  const opening = 110_000_000;
  const prefix = 100_000_000;
  const physical = prefix + 1;
  const labels = ["seller intent", "buyer intent", "buyer intent spend"] as const;

  function fixture(label: typeof labels[number], tails: readonly number[]) {
    const s = seller("masked-intent-s", label === "seller intent" ? opening : physical);
    const originalBuyer = buyer("masked-intent-b", label === "buyer intent" ? opening : physical);
    const spend = label === "buyer intent spend" ? opening : physical;
    const b = { ...originalBuyer, intent: { ...originalBuyer.intent, maxSpend: spend },
      remainingBuyerSpend: spend };
    // Only the selected intent has a large closing balance; physical owners
    // and the other commitments finish near one unit and reconcile independently.
    const balances = budgets([s], [b], physical, physical);
    const plans = [prefix, ...tails].map((quantity, i) => {
      const plan = request(String.fromCharCode(97 + i), quantity, [s], [b]);
      return { ...plan, candidate: { ...plan.candidate, maximumOwnQuantity: prefix } };
    });
    return { s, b, balances, plans };
  }

  for (const label of labels) {
    it("refuses masked cumulative " + label + " drift in either plan order", () => {
      const { balances, plans } = fixture(label, [0.3, 0.3]);
      const stock = [...balances.sellerExportableByEndpoint];
      const cash = [...balances.buyerCashByActorCurrency];
      // The large prefix hides two ~7.45e-10 tail errors from a Number sum.
      for (const orderedPlans of [plans, [...plans].reverse()]) {
        expect(() => match(orderedPlans, balances))
          .toThrow("Phase-7 cumulative observable " + label + " debits cannot reconcile allocations");
      }
      expect([...balances.sellerExportableByEndpoint]).toEqual(stock);
      expect([...balances.buyerCashByActorCurrency]).toEqual(cash);
    });

    it("accepts one tolerated tail and exact fractional tails for " + label, () => {
      for (const tails of [[0.3], [0.25, 0.25]]) {
        const { s, b, balances, plans } = fixture(label, tails);
        const stock = [...balances.sellerExportableByEndpoint];
        const cash = [...balances.buyerCashByActorCurrency];
        const result = match(plans, balances);
        expect(match([...plans].reverse(), balances)).toEqual(result);
        expect(result.lots.map(lot => lot.quantity)).toEqual([prefix, ...tails]);
        const closing = tails.reduce((left, use) => left - use, opening - prefix);
        const actual = label === "seller intent" ? result.remainingSellerByIntent.get(s.intent.id)
          : label === "buyer intent" ? result.remainingBuyerByIntent.get(b.intent.id)
            : result.remainingBuyerSpendByIntent.get(b.intent.id);
        expect(actual).toBe(closing);
        expect([...balances.sellerExportableByEndpoint]).toEqual(stock);
        expect([...balances.buyerCashByActorCurrency]).toEqual(cash);
      }
    });
  }
});

describe("M5 #670 Phase-7 real owner-intent decomposition", () => {
  for (const side of ["stock", "wallet"] as const) {
    it("refuses exact physical " + side + " overcommit in concrete lots despite balanced shares", () => {
      const first = [0.03, 0.09, 0.88];
      const second = [0.03, 0.74, 0.23];
      const sellers = (side === "stock" ? second : first).map((q, i) => seller("s" + i, q));
      const buyers = (side === "stock" ? first : second).map((q, i) => buyer("b" + i, q));
      const physical = budgets(sellers, buyers);
      const cash = new Map(buyers.map(b =>
        [phase7BuyerActorCashKey(b.intent.actor, currency), b.residualQuantity] as const));
      const expected = side === "stock" ? "seller endpoint" : "buyer wallet";
      for (const reverse of [false, true]) {
        const input = request("a", 1,
          reverse ? [...sellers].reverse() : sellers,
          reverse ? [...buyers].reverse() : buyers);
        const b: Phase7ActorMatchBudgets = {
          sellerExportableByEndpoint: new Map(reverse
            ? [...physical.sellerExportableByEndpoint].reverse() : physical.sellerExportableByEndpoint),
          buyerCashByActorCurrency: new Map(reverse ? [...cash].reverse() : cash),
        };
        const before = structuredClone({ input, b });
        expect(() => match([input], b)).toThrow("Phase-7 concrete " + expected + " exceeds exact opening budget");
        expect({ input, b }).toEqual(before);
      }
    });
  }

  it("accepts exactly representable concrete lots with independent physical owners", () => {
    const sellers = [seller("s0", 0.25), seller("s1", 0.75)];
    const buyers = [buyer("b0", 0.5), buyer("b1", 0.5)];
    const b = {
      sellerExportableByEndpoint: budgets(sellers, buyers).sellerExportableByEndpoint,
      buyerCashByActorCurrency: new Map(buyers.map(x =>
        [phase7BuyerActorCashKey(x.intent.actor, currency), x.residualQuantity] as const)),
    };
    const before = structuredClone(b);
    const out = match([request("a", 1, sellers, buyers)], b);
    expect(out.lots.map(lot => [lot.sellerIntentId, lot.buyerIntentId, lot.quantity])).toEqual([
      ["mi:s0", "mi:b0", 0.25], ["mi:s1", "mi:b0", 0.25], ["mi:s1", "mi:b1", 0.5],
    ]);
    for (const remaining of [out.remainingSellerByEndpoint, out.remainingBuyerCashByActorCurrency]) {
      expect([...remaining.values()]).toEqual([0, 0]);
    }
    expect(match([request("a", 1, [...sellers].reverse(), [...buyers].reverse())], b)).toEqual(out);
    expect(b).toEqual(before);
  });

  it("proportionally splits both sides, emits O(S+B) stable matched lots and preserves ownership/buckets", () => {
    const sa = seller("sa", 6), sb = seller("sb", 4);
    const ba = buyer("ba", 2.5), bb = buyer("bb", 7.5);
    const input = request("a", 10, [sb, sa], [bb, ba]);
    const b = budgets([sa, sb], [ba, bb]);
    const out = match([input], b);
    expect(out.lots.map((l) => [l.sellerIntentId, l.buyerIntentId, l.quantity])).toEqual([
      ["mi:sa", "mi:ba", 2.5], ["mi:sa", "mi:bb", 3.5], ["mi:sb", "mi:bb", 4],
    ]);
    expect(out.lots.every((l) => l.sellerInventoryBucket === "OUTPUT" &&
      l.buyerInventoryBucket === "GENERAL" && l.tradePlanId === "a")).toBe(true);
    expect([...out.remainingSellerByIntent.values()]).toEqual([0, 0]);
    expect([...out.remainingBuyerByIntent.values()]).toEqual([0, 0]);
    expect([...b.sellerExportableByEndpoint.values()]).toEqual([6, 4]);
    expect([...b.buyerCashByActorCurrency.values()]).toEqual([100, 100]);
  });

  it("is independent of incoming actor/plan insertion order, preserving ranked priority", () => {
    const sa = seller("sa", 8), sb = seller("sb", 8);
    const ba = buyer("ba", 8), bb = buyer("bb", 8);
    const one = request("a", 4, [sa, sb], [ba, bb]);
    const two = request("b", 4, [sb, sa], [bb, ba]);
    const balance = budgets([sa, sb], [ba, bb]);
    const left = match([two, one], balance);
    const right = match([
      { ...one, sellers: [sb, sa], buyers: [bb, ba] },
      { ...two, sellers: [sa, sb], buyers: [ba, bb] },
    ], balance);
    expect(right.lots).toEqual(left.lots);
    expect(left.lots.map((x) => x.tradePlanId)).toEqual(["a", "a", "b", "b"]);
    expect([...left.remainingSellerByIntent.values()]).toEqual([4, 4]);
  });

  it("shares one actual physical endpoint even across multiple SELL intents", () => {
    const first = seller("a", 10, "same-unit");
    const second = seller("b", 10, "same-unit");
    const buy = buyer("buyer", 20);
    const b = budgets([first, second], [buy], 10);
    expect(() => match([request("a", 11, [first, second], [buy])], b))
      .toThrow("cannot cover aggregate reservation");
    expect(b.sellerExportableByEndpoint.get(phase7SellerEndpointKey(first.intent))).toBe(10);
    const out = match([request("a", 10, [second, first], [buy])], b);
    expect(out.lots.reduce((sum, lot) => sum + lot.quantity, 0)).toBe(10);
    // Same physical stock must be shared, not monopolized by the first ID.
    expect(out.lots.map((lot) => [lot.sellerIntentId, lot.quantity])).toEqual([
      ["mi:a", 5], ["mi:b", 5],
    ]);
    expect(out.remainingSellerByEndpoint.get(phase7SellerEndpointKey(first.intent))).toBe(0);
  });

  it("shares a buyer's actual wallet across multiple BUY intents, not only regional budget", () => {
    const sell = seller("s", 20);
    const first = buyer("a", 10, "same-cohort");
    const second = buyer("b", 10, "same-cohort");
    const b = budgets([sell], [first, second], undefined, 10);
    expect(() => match([request("a", 11, [sell], [first, second])], b))
      .toThrow("cannot cover aggregate reservation");
    const out = match([request("a", 10, [sell], [second, first])], b);
    // One actual wallet also splits the available spend pro rata.
    expect(out.lots.map((lot) => [lot.buyerIntentId, lot.quantity])).toEqual([
      ["mi:a", 5], ["mi:b", 5],
    ]);
    expect(out.remainingBuyerCashByActorCurrency.get(
      phase7BuyerActorCashKey(first.intent.actor, currency))).toBe(0);
  });

  it("reconciles each same-owner intent ID across ranked paid plans instead of owner totals", () => {
    const stock = seller("m5-multi-plan-stock", 4);
    const primary = buyer("m5-multi-plan-primary", 3, "m5-shared-owner");
    const secondary = buyer("m5-multi-plan-secondary", 1, "m5-shared-owner");
    // Two distinct commitments belong to one physical buyer wallet. Only two
    // units of seller stock and buyer cash exist, although the intents request
    // four units. Neither ID may spend the other's remaining commitment.
    const physical = budgets([stock], [primary, secondary], 2, 2);
    const high = request("a", 1, [stock], [primary, secondary]);
    const low = request("b", 1, [stock], [primary, secondary]);
    const actual = match([low, high], physical);
    const reordered = match([
      { ...high, buyers: [secondary, primary] },
      { ...low, buyers: [secondary, primary] },
    ], physical);
    expect(reordered).toEqual(actual);
    expect(actual.lots.map(lot =>
      [lot.tradePlanId, lot.sellerIntentId, lot.buyerIntentId, lot.quantity])).toEqual([
      ["a", stock.intent.id, primary.intent.id, 0.75],
      ["a", stock.intent.id, secondary.intent.id, 0.25],
      ["b", stock.intent.id, primary.intent.id, 0.75],
      ["b", stock.intent.id, secondary.intent.id, 0.25],
    ]);
    expect(actual.remainingSellerByEndpoint.get(phase7SellerEndpointKey(stock.intent))).toBe(0);
    expect(actual.remainingBuyerCashByActorCurrency.get(
      phase7BuyerActorCashKey(primary.intent.actor, currency))).toBe(0);
    expect(actual.remainingSellerByIntent.get(stock.intent.id)).toBe(2);
    expect(actual.remainingBuyerByIntent.get(primary.intent.id)).toBe(1.5);
    expect(actual.remainingBuyerByIntent.get(secondary.intent.id)).toBe(0.5);
    expect(actual.remainingBuyerSpendByIntent.get(primary.intent.id)).toBe(98.5);
    expect(actual.remainingBuyerSpendByIntent.get(secondary.intent.id)).toBe(99.5);

    // Independent ledger oracle: a correct owner total is insufficient when
    // one intent ID absorbs another ID's paid lot or residual debit.
    const reconcileIds = (
      lots: typeof actual.lots,
      remaining: ReadonlyMap<typeof primary.intent.id, number>,
      spend: ReadonlyMap<typeof primary.intent.id, number> =
        actual.remainingBuyerSpendByIntent,
    ) => {
      for (const entry of [primary, secondary]) {
        const committed = lots.filter(lot => lot.buyerIntentId === entry.intent.id)
          .reduce((sum, lot) => sum + lot.quantity, 0);
        expect(committed).toBeCloseTo(
          entry.residualQuantity - remaining.get(entry.intent.id)!, 9,
        );
        expect(committed).toBeCloseTo(
          entry.remainingBuyerSpend! - spend.get(entry.intent.id)!, 9,
        );
      }
    };
    reconcileIds(actual.lots, actual.remainingBuyerByIntent);
    const falselyReassigned = actual.lots.map((lot, index) =>
      index === 1 ? { ...lot, buyerIntentId: primary.intent.id } : lot);
    expect(falselyReassigned.reduce((sum, lot) => sum + lot.quantity, 0))
      .toBe(actual.lots.reduce((sum, lot) => sum + lot.quantity, 0));
    // A forged lot still names the same real buyer actor and debits no extra
    // money or goods; only the individual intent attribution is wrong.
    expect(falselyReassigned[1]!.buyer).toEqual(actual.lots[1]!.buyer);
    expect(() => reconcileIds(falselyReassigned, actual.remainingBuyerByIntent)).toThrow();
    const falselyRebalanced = new Map(actual.remainingBuyerByIntent);
    falselyRebalanced.set(primary.intent.id, 1.25);
    falselyRebalanced.set(secondary.intent.id, 0.75);
    expect([...falselyRebalanced.values()].reduce((a, b) => a + b, 0))
      .toBe([...actual.remainingBuyerByIntent.values()].reduce((a, b) => a + b, 0));
    expect(() => reconcileIds(actual.lots, falselyRebalanced)).toThrow();
    const forgedSpend = new Map(actual.remainingBuyerSpendByIntent);
    forgedSpend.set(primary.intent.id, 98.25);
    forgedSpend.set(secondary.intent.id, 99.75);
    expect([...forgedSpend.values()].reduce((a, b) => a + b, 0))
      .toBe([...actual.remainingBuyerSpendByIntent.values()].reduce((a, b) => a + b, 0));
    expect(() => reconcileIds(actual.lots, actual.remainingBuyerByIntent, forgedSpend)).toThrow();

    // The third plan has plausible intent quantities but no remaining shared
    // stock or wallet: the matcher must refuse it without mutating the input.
    expect(() => match([high, low, request("c", 1, [stock], [primary, secondary])], physical))
      .toThrow("cannot cover aggregate reservation");
    expect(physical.sellerExportableByEndpoint.get(phase7SellerEndpointKey(stock.intent))).toBe(2);
    expect(physical.buyerCashByActorCurrency.get(
      phase7BuyerActorCashKey(primary.intent.actor, currency))).toBe(2);
  });

  it("reconciles two shared-stock SELL and shared-wallet BUY IDs across differently priced ranked plans", () => {
    const sellerA = seller("priced-seller-a", 4, "priced-shared-unit");
    const sellerB = seller("priced-seller-b", 4, "priced-shared-unit");
    const buyerA = buyer("priced-buyer-a", 4, "priced-shared-cohort");
    const buyerB = buyer("priced-buyer-b", 4, "priced-shared-cohort");
    // Both endpoint IDs are distinct, but there are just three physical
    // units and four currency units for their shared physical owners.
    const b = budgets([sellerA, sellerB], [buyerA, buyerB], 3, 4);
    const cheap = request("a", 2, [sellerB, sellerA], [buyerB, buyerA]);
    const expensiveBase = request("b", 1, [sellerA, sellerB], [buyerA, buyerB]);
    const expensive = {
      ...expensiveBase,
      landedGrossUnitCostDest: 2,
      reservation: { ...expensiveBase.reservation, buyerCashReservedDest: 2 },
    };
    const result = match([expensive, cheap], b);
    const reversed = match([
      { ...cheap, sellers: [sellerA, sellerB], buyers: [buyerA, buyerB] },
      { ...expensive, sellers: [sellerB, sellerA], buyers: [buyerB, buyerA] },
    ], b);
    expect(reversed).toEqual(result);
    expect(result.lots.map(lot => [
      lot.tradePlanId, lot.sellerIntentId, lot.buyerIntentId, lot.quantity,
    ])).toEqual([
      ["a", sellerA.intent.id, buyerA.intent.id, 1],
      ["a", sellerB.intent.id, buyerB.intent.id, 1],
      ["b", sellerA.intent.id, buyerA.intent.id, 0.5],
      ["b", sellerB.intent.id, buyerB.intent.id, 0.5],
    ]);
    const verifyAttribution = (
      lots: typeof result.lots,
      sellerResiduals = result.remainingSellerByIntent,
      buyerResiduals = result.remainingBuyerByIntent,
      buyerSpend = result.remainingBuyerSpendByIntent,
    ): void => {
      for (const s of [sellerA, sellerB]) {
        const sold = lots.filter(lot => lot.sellerIntentId === s.intent.id)
          .reduce((sum, lot) => sum + lot.quantity, 0);
        expect(sold).toBeCloseTo(
          s.residualQuantity - sellerResiduals.get(s.intent.id)!, 9);
      }
      for (const buy of [buyerA, buyerB]) {
        const bought = lots.filter(lot => lot.buyerIntentId === buy.intent.id)
          .reduce((sum, lot) => sum + lot.quantity, 0);
        const charged = lots.filter(lot => lot.buyerIntentId === buy.intent.id)
          .reduce((sum, lot) => sum + lot.quantity *
            (lot.tradePlanId === "a" ? 1 : 2), 0);
        expect(bought).toBeCloseTo(
          buy.residualQuantity - buyerResiduals.get(buy.intent.id)!, 9);
        expect(charged).toBeCloseTo(
          buy.remainingBuyerSpend! - buyerSpend.get(buy.intent.id)!, 9);
      }
    };
    verifyAttribution(result.lots);
    for (const s of [sellerA, sellerB]) {
      expect(result.remainingSellerByIntent.get(s.intent.id)).toBe(2.5);
    }
    for (const buy of [buyerA, buyerB]) {
      expect(result.remainingBuyerByIntent.get(buy.intent.id)).toBe(2.5);
      expect(result.remainingBuyerSpendByIntent.get(buy.intent.id)).toBe(98);
    }
    expect(result.remainingSellerByEndpoint.get(phase7SellerEndpointKey(sellerA.intent)))
      .toBe(0);
    expect(result.remainingBuyerCashByActorCurrency.get(
      phase7BuyerActorCashKey(buyerA.intent.actor, currency))).toBe(0);

    // Both forgeries leave physical owners and total goods/cash untouched.
    // A global-only or actor-only oracle misses these wrong intent IDs.
    const wrongSeller = result.lots.map((lot, i) =>
      i === 1 ? { ...lot, sellerIntentId: sellerA.intent.id } : lot);
    const wrongBuyer = result.lots.map((lot, i) =>
      i === 3 ? { ...lot, buyerIntentId: buyerA.intent.id } : lot);
    expect(wrongSeller[1]!.seller).toEqual(result.lots[1]!.seller);
    expect(wrongBuyer[3]!.buyer).toEqual(result.lots[3]!.buyer);
    expect(() => verifyAttribution(wrongSeller)).toThrow();
    expect(() => verifyAttribution(wrongBuyer)).toThrow();

    const corruptSpend = new Map(result.remainingBuyerSpendByIntent);
    corruptSpend.set(buyerA.intent.id, 97.5);
    corruptSpend.set(buyerB.intent.id, 98.5);
    expect([...corruptSpend.values()].reduce((sum, n) => sum + n, 0))
      .toBe([...result.remainingBuyerSpendByIntent.values()]
        .reduce((sum, n) => sum + n, 0));
    expect(() => verifyAttribution(result.lots,
      result.remainingSellerByIntent, result.remainingBuyerByIntent, corruptSpend)).toThrow();

    expect(() => match([cheap, expensive,
      request("c", 0.5, [sellerA, sellerB], [buyerA, buyerB])], b))
      .toThrow("cannot cover aggregate reservation");
    expect(b.sellerExportableByEndpoint.get(phase7SellerEndpointKey(sellerA.intent)))
      .toBe(3);
    expect(b.buyerCashByActorCurrency.get(
      phase7BuyerActorCashKey(buyerA.intent.actor, currency))).toBe(4);
  });

  it("capacity-bounds unequal shared-stock and shared-wallet shares independent of insertion order", () => {
    const sa = seller("sa", 9, "same-unit"), sb = seller("sb", 3, "same-unit");
    const ba = buyer("ba", 9, "same-cohort"), bb = buyer("bb", 3, "same-cohort");
    const balances = budgets([sa, sb], [ba, bb], 6, 6);
    const left = match([request("a", 6, [sb, sa], [bb, ba])], balances);
    const right = match([request("a", 6, [sa, sb], [ba, bb])], balances);
    expect(right.lots).toEqual(left.lots);
    expect(left.lots.map((lot) => [lot.sellerIntentId, lot.buyerIntentId, lot.quantity])).toEqual([
      ["mi:sa", "mi:ba", 4.5], ["mi:sb", "mi:bb", 1.5],
    ]);
    expect(left.remainingSellerByIntent.get(sa.intent.id)).toBe(4.5);
    expect(left.remainingSellerByIntent.get(sb.intent.id)).toBe(1.5);
    expect(left.remainingBuyerByIntent.get(ba.intent.id)).toBe(4.5);
    expect(left.remainingBuyerByIntent.get(bb.intent.id)).toBe(1.5);
    expect(left.remainingSellerByEndpoint.get(phase7SellerEndpointKey(sa.intent))).toBe(0);
    expect(left.remainingBuyerCashByActorCurrency.get(
      phase7BuyerActorCashKey(ba.intent.actor, currency))).toBe(0);
    // Planning cannot mutate its original owner-authored balances.
    expect(balances.sellerExportableByEndpoint.get(phase7SellerEndpointKey(sa.intent))).toBe(6);
    expect(balances.buyerCashByActorCurrency.get(phase7BuyerActorCashKey(ba.intent.actor, currency))).toBe(6);
  });

  it("carries Phase-8 residuals across plans without double-selling or double-buying", () => {
    const s = seller("s", 6), b = buyer("b", 6);
    const r1 = request("a", 4, [s], [b]);
    const r2 = request("b", 2, [s], [b]);
    const shared = budgets([s], [b]);
    const out = match([r2, r1], shared);
    expect(out.lots.map((l) => [l.tradePlanId, l.quantity])).toEqual([["a", 4], ["b", 2]]);
    expect(out.remainingSellerByIntent.get(s.intent.id)).toBe(0);
    expect(out.remainingBuyerByIntent.get(b.intent.id)).toBe(0);
    expect(() => match([r1, request("b", 4, [s], [b])], shared))
      .toThrow("cannot cover aggregate reservation");
    expect(shared.sellerExportableByEndpoint.get(phase7SellerEndpointKey(s.intent))).toBe(6);
  });

  it("fails closed when positive debit cannot change a large binary64 wallet", () => {
    const s = seller("s", 1), b = buyer("b", 1);
    const cash = budgets([s], [b], undefined, 1e18);
    expect(() => match([request("a", 1, [s], [b])], cash))
      .toThrow(/lost numeric precision/);
    expect(cash.buyerCashByActorCurrency.get(
      phase7BuyerActorCashKey(b.intent.actor, currency))).toBe(1e18);
  });

  it("rejects observed binary64 over-debits in all five actor and physical residual pools", () => {
    // 1e16 - 3 changes the stock, but the observable debit is 4, not 3.
    // Each of these residual maps would otherwise claim an uncommitted unit.
    const smallSeller = seller("s", 3), smallBuyer = buyer("b", 3);
    const original = request("a", 3, [smallSeller], [smallBuyer]);
    const cases: Array<{ name: string; r: Phase7ActorMatchRequest; b: Phase7ActorMatchBudgets }> = [
      {
        name: "seller intent quantity",
        r: request("a", 3, [seller("s", 1e16)], [smallBuyer]),
        b: budgets([seller("s", 1e16)], [smallBuyer], 3),
      },
      {
        name: "physical seller endpoint",
        r: original,
        b: budgets([smallSeller], [smallBuyer], 1e16),
      },
      {
        name: "buyer intent quantity",
        r: request("a", 3, [smallSeller], [buyer("b", 1e16)]),
        b: budgets([smallSeller], [buyer("b", 1e16)]),
      },
      {
        name: "buyer intent spend",
        r: request("a", 3, [smallSeller], [{
          ...smallBuyer, intent: { ...smallBuyer.intent, maxSpend: 1e16 },
          remainingBuyerSpend: 1e16,
        }]),
        b: budgets([smallSeller], [smallBuyer]),
      },
      {
        name: "physical buyer wallet",
        r: original,
        b: budgets([smallSeller], [smallBuyer], undefined, 1e16),
      },
    ];
    for (const { name, r, b } of cases) {
      const physicalBefore = [...b.sellerExportableByEndpoint.entries()];
      const cashBefore = [...b.buyerCashByActorCurrency.entries()];
      expect(() => match([r], b), name).toThrow(/lost numeric precision/);
      expect([...b.sellerExportableByEndpoint.entries()]).toEqual(physicalBefore);
      expect([...b.buyerCashByActorCurrency.entries()]).toEqual(cashBefore);
    }
  });

  it("accepts observable exact large debits and harmless decimal rounding", () => {
    const s = seller("s", 4), b = buyer("b", 4);
    const exact = match([request("a", 4, [s], [b])], budgets([s], [b], 1e16, 1e16));
    expect(exact.remainingSellerByEndpoint.get(phase7SellerEndpointKey(s.intent))).toBe(1e16 - 4);
    expect(exact.remainingBuyerCashByActorCurrency.get(
      phase7BuyerActorCashKey(b.intent.actor, currency))).toBe(1e16 - 4);
    const decimalSeller = seller("ds", 0.3), decimalBuyer = buyer("db", 0.3);
    const decimal = match(
      [request("a", 0.1, [decimalSeller], [decimalBuyer])],
      budgets([decimalSeller], [decimalBuyer], 0.3, 0.3),
    );
    expect(decimal.lots.reduce((sum, lot) => sum + lot.quantity, 0)).toBeCloseTo(0.1);
    expect(decimal.remainingSellerByEndpoint.get(
      phase7SellerEndpointKey(decimalSeller.intent))).toBeCloseTo(0.2);
  });

  it("rejects cumulative observable wallet drift across three individually legal buyers", () => {
    const q = 0.3 + 0.3 + 0.3;
    const s = seller("sum-s", q);
    const bs = [buyer("sum-b1", 0.3), buyer("sum-b2", 0.3), buyer("sum-b3", 0.3)];
    const b = budgets([s], bs, undefined, 10_000_000);
    const originalCash = [...b.buyerCashByActorCurrency.entries()];
    const originalStock = [...b.sellerExportableByEndpoint.entries()];
    const accepted = request("a", q, [s], bs);
    // 10_000_000 - (10_000_000 - 0.3) = 0.300000000745...
    // Each <1e-9 excess is legal in isolation, three exceed it in total.
    for (const buyers of [bs, [...bs].reverse()]) {
      expect(() => match([{ ...accepted, buyers }], b))
        .toThrow(/observable actor debits cannot reconcile aggregate reservation/);
    }
    expect([...b.buyerCashByActorCurrency.entries()]).toEqual(originalCash);
    expect([...b.sellerExportableByEndpoint.entries()]).toEqual(originalStock);
  });

  it("rejects cumulative observable stock drift across three individually legal sellers", () => {
    const q = 0.3 + 0.3 + 0.3;
    const ss = [seller("sum-s1", 0.3), seller("sum-s2", 0.3), seller("sum-s3", 0.3)];
    const b = buyer("sum-b", q);
    const balances = budgets(ss, [b], 10_000_000, 100);
    const originalStock = [...balances.sellerExportableByEndpoint.entries()];
    const originalCash = [...balances.buyerCashByActorCurrency.entries()];
    const accepted = request("a", q, ss, [b]);
    for (const sellers of [ss, [...ss].reverse()]) {
      expect(() => match([{ ...accepted, sellers }], balances))
        .toThrow(/observable actor debits cannot reconcile aggregate reservation/);
    }
    expect([...balances.sellerExportableByEndpoint.entries()]).toEqual(originalStock);
    expect([...balances.buyerCashByActorCurrency.entries()]).toEqual(originalCash);
  });

  it("accepts one actor's observable decimal drift within the absolute tolerance", () => {
    const s = seller("one-s", 0.3), b = buyer("one-b", 0.3);
    const balances = budgets([s], [b], 10_000_000, 10_000_000);
    const result = match([request("a", 0.3, [s], [b])], balances);
    const physicalDebit = balances.sellerExportableByEndpoint.get(phase7SellerEndpointKey(s.intent))! -
      result.remainingSellerByEndpoint.get(phase7SellerEndpointKey(s.intent))!;
    const walletDebit = balances.buyerCashByActorCurrency.get(
      phase7BuyerActorCashKey(b.intent.actor, currency))! -
      result.remainingBuyerCashByActorCurrency.get(phase7BuyerActorCashKey(b.intent.actor, currency))!;
    expect(Math.abs(physicalDebit - 0.3)).toBeLessThanOrEqual(1e-9);
    expect(Math.abs(walletDebit - 0.3)).toBeLessThanOrEqual(1e-9);
    expect(result.lots.map((lot) => lot.quantity)).toEqual([0.3]);
    expect([...balances.sellerExportableByEndpoint.values()]).toEqual([10_000_000]);
    expect([...balances.buyerCashByActorCurrency.values()]).toEqual([10_000_000]);
  });

  it("rejects drift accumulated over multiple otherwise legal reserved plans", () => {
    const ss = ["a", "b", "c"].map((id) => seller("multi-s-" + id, 0.3));
    const bs = ["a", "b", "c"].map((id) => buyer("multi-b-" + id, 0.3));
    const balances = budgets(ss, bs, 10_000_000, 10_000_000);
    const originalStock = [...balances.sellerExportableByEndpoint.entries()];
    const originalCash = [...balances.buyerCashByActorCurrency.entries()];
    const plans = ss.map((s, i) => request(["a", "b", "c"][i]!, 0.3, [s], [bs[i]!]));
    for (const incoming of [plans, [...plans].reverse()]) {
      expect(() => match(incoming, balances))
        .toThrow(/cumulative observable actor debits cannot reconcile reservations/);
    }
    expect([...balances.sellerExportableByEndpoint.entries()]).toEqual(originalStock);
    expect([...balances.buyerCashByActorCurrency.entries()]).toEqual(originalCash);
  });

  for (const resource of ["stock", "wallet"] as const) {
    for (const tail of [0.3, 0.25]) {
      it(`reconciles cumulative ${resource} after a large exact plan (tail ${tail})`, () => {
        const large = 1e16;
        const bigSeller = seller("prefix-s", large);
        const initialBuyer = buyer("prefix-b", large);
        const bigBuyer = {
          ...initialBuyer,
          intent: { ...initialBuyer.intent, maxSpend: large },
          remainingBuyerSpend: large,
        };
        const prefix = request("a", large, [bigSeller], [bigBuyer]);
        const largePlan = { ...prefix, candidate: { ...prefix.candidate, maximumOwnQuantity: large } };
        const smallSellers = ["b", "c"].map((id) => seller("tail-s-" + id, tail));
        const smallBuyers = ["b", "c"].map((id) => buyer("tail-b-" + id, tail));
        const smallPlans = smallSellers.map((s, i) =>
          request(["b", "c"][i]!, tail, [s], [smallBuyers[i]!]));
        const stock = new Map<string, number>([[phase7SellerEndpointKey(bigSeller.intent), large]]);
        const cash = new Map<string, number>([[phase7BuyerActorCashKey(bigBuyer.intent.actor, currency), large]]);
        for (const s of smallSellers) {
          stock.set(phase7SellerEndpointKey(s.intent), resource === "stock" ? 10_000_000 : tail);
        }
        for (const b of smallBuyers) {
          cash.set(phase7BuyerActorCashKey(b.intent.actor, currency), resource === "wallet" ? 10_000_000 : tail);
        }
        const balances = { sellerExportableByEndpoint: stock, buyerCashByActorCurrency: cash };
        const stockBefore = [...stock];
        const cashBefore = [...cash];
        // Each separate debit is within the existing tolerance.
        expect(match([largePlan], balances).lots).toHaveLength(1);
        for (const plan of smallPlans) expect(match([plan], balances).lots).toHaveLength(1);
        const plans = [largePlan, ...smallPlans];
        if (tail === 0.3) {
          // A Number sum of the large prefix and the two small debits erases
          // their combined error (~1.49e-9), which exceeds the single 1e-9 bound.
          for (const ordered of [plans, [...plans].reverse()]) {
            expect(() => match(ordered, balances))
              .toThrow(/cumulative observable actor debits cannot reconcile reservations/);
          }
        } else {
          const result = match(plans, balances);
          expect(result.lots.map((lot) => lot.quantity)).toEqual([large, tail, tail]);
          expect(match([...plans].reverse(), balances).lots).toEqual(result.lots);
        }
        expect([...stock]).toEqual(stockBefore);
        expect([...cash]).toEqual(cashBefore);
      });
    }
  }

  it("refuses opposite cumulative seller-intent drift hidden by one shared endpoint", () => {
    // Opposite 0.7 and 0.3 rounding errors cancel at the physical endpoint,
    // but each distinct intent would publish a materially false Phase-8 stock.
    const sa = seller("drift-sa", 9_000_000, "same-unit");
    const sb = seller("drift-sb", 9_000_000, "same-unit");
    const plans = ["a", "b", "c", "d", "e", "f"].map((id, i) => {
      const q = i < 3 ? 0.7 : 0.3;
      const region = (`r:drift-${id}`) as RegionId;
      const linkId = (`link:drift-${id}`) as TransportLinkId;
      const originalBuyer = buyer("drift-b-" + id, q);
      const b = { ...originalBuyer, intent: { ...originalBuyer.intent, regionId: region } };
      const r = request(id, q, [i < 3 ? sa : sb], [b]);
      return {
        ...r,
        candidate: { ...r.candidate, linkId, destinationRegionId: region },
        reservation: { ...r.reservation, linkId },
      };
    });
    const balances = budgets([sa, sb], plans.map((p) => p.buyers[0]!), 10_000_000, 100);
    const beforeStock = [...balances.sellerExportableByEndpoint.entries()];
    const beforeCash = [...balances.buyerCashByActorCurrency.entries()];
    for (const orderedPlans of [plans, [...plans].reverse()]) {
      expect(() => match(orderedPlans, balances))
        .toThrow(/cumulative observable seller intent debits cannot reconcile allocations/);
    }
    expect([...balances.sellerExportableByEndpoint.entries()]).toEqual(beforeStock);
    expect([...balances.buyerCashByActorCurrency.entries()]).toEqual(beforeCash);
  });

  it("refuses cumulative BUY-intent quantity drift despite a valid shared wallet", () => {
    const b = buyer("drift-quantity-b", 9_000_000);
    const sellers = ["a", "b", "c"].map((id) => seller("drift-quantity-s-" + id, 0.3));
    const plans = sellers.map((s, i) => {
      const id = ["a", "b", "c"][i]!;
      const linkId = (`link:drift-buyer-qty-${id}`) as TransportLinkId;
      const r = request(id, 0.3, [s], [b]);
      return { ...r, candidate: { ...r.candidate, linkId },
        reservation: { ...r.reservation, linkId } };
    });
    const balances = budgets(sellers, [b]);
    expect(match([plans[0]!], balances).lots).toHaveLength(1);
    const beforeStock = [...balances.sellerExportableByEndpoint.entries()];
    const beforeCash = [...balances.buyerCashByActorCurrency.entries()];
    for (const orderedPlans of [plans, [...plans].reverse()]) {
      expect(() => match(orderedPlans, balances))
        .toThrow(/cumulative observable buyer intent debits cannot reconcile allocations/);
    }
    expect([...balances.sellerExportableByEndpoint.entries()]).toEqual(beforeStock);
    expect([...balances.buyerCashByActorCurrency.entries()]).toEqual(beforeCash);
  });

  it("refuses cumulative BUY-intent commitment drift when quantity and wallet reconcile", () => {
    const initial = buyer("drift-spend-b", 1);
    const b = {
      ...initial,
      intent: { ...initial.intent, maxSpend: 9_000_000 },
      remainingBuyerSpend: 9_000_000,
    };
    const sellers = ["a", "b", "c"].map((id) => seller("drift-spend-s-" + id, 0.3));
    const plans = sellers.map((s, i) => {
      const id = ["a", "b", "c"][i]!;
      const linkId = (`link:drift-buyer-spend-${id}`) as TransportLinkId;
      const r = request(id, 0.3, [s], [b]);
      return { ...r, candidate: { ...r.candidate, linkId },
        reservation: { ...r.reservation, linkId } };
    });
    const balances = budgets(sellers, [b]);
    expect(match([plans[0]!], balances).lots).toHaveLength(1);
    const beforeStock = [...balances.sellerExportableByEndpoint.entries()];
    const beforeCash = [...balances.buyerCashByActorCurrency.entries()];
    for (const orderedPlans of [plans, [...plans].reverse()]) {
      expect(() => match(orderedPlans, balances))
        .toThrow(/cumulative observable buyer intent spend debits cannot reconcile allocations/);
    }
    expect([...balances.sellerExportableByEndpoint.entries()]).toEqual(beforeStock);
    expect([...balances.buyerCashByActorCurrency.entries()]).toEqual(beforeCash);
  });

  it("requires separately resolved quantity and money tolerances", () => {
    const s = seller("s", 2), b = buyer("b", 2), r = request("a", 1, [s], [b]);
    expect(() => matchPhase7ActorIntents([r], budgets([s], [b]), 1e-8, 1e-9, NaN))
      .toThrow(/requires resolved numeric epsilons/);
    expect(() => matchPhase7ActorIntents([r], budgets([s], [b]), 1e-8, 1e-9, -1))
      .toThrow(/requires resolved numeric epsilons/);
  });

  it("binds buyer actor charges to the accepted regional cash reservation", () => {
    const s = seller("s", 2), ba = buyer("ba", 1), bb = buyer("bb", 1);
    const seed = request("a", 2, [s], [ba, bb]);
    const accepted = {
      ...seed,
      landedGrossUnitCostDest: 2,
      reservation: { ...seed.reservation, buyerCashReservedDest: 4 },
    };
    const b = budgets([s], [ba, bb]);
    const out = match([accepted], b);
    expect(out.lots.map((lot) => [lot.buyerIntentId, lot.quantity])).toEqual([
      ["mi:ba", 1], ["mi:bb", 1],
    ]);
    expect([...out.remainingBuyerCashByActorCurrency.values()]).toEqual([98, 98]);

    // A stale actor quote must never spend more than the regional reservation,
    // even if the concrete buyer owns plenty of cash.
    const mismatched = [
      { ...accepted, reservation: { ...accepted.reservation, buyerCashReservedDest: 1 } },
      { ...accepted, reservation: { ...accepted.reservation, buyerCashReservedDest: 5 } },
      { ...accepted, landedGrossUnitCostDest: 3 },
      { ...accepted, reservation: { ...accepted.reservation, buyerCashReservedDest: NaN } },
      { ...accepted, reservation: { ...accepted.reservation, buyerCashReservedDest: -1 } },
      { ...accepted, reservation: { ...accepted.reservation, buyerCashReservedDest: Infinity } },
    ];
    const originalEndpoint = [...b.sellerExportableByEndpoint.entries()];
    const originalCash = [...b.buyerCashByActorCurrency.entries()];
    for (const bad of mismatched) {
      expect(() => match([bad], b)).toThrow(/reserved buyer cash|does not match accepted aggregate reservation/);
      expect([...b.sellerExportableByEndpoint.entries()]).toEqual(originalEndpoint);
      expect([...b.buyerCashByActorCurrency.entries()]).toEqual(originalCash);
    }
    // Refused or zero-allocation plans cannot carry even sub-epsilon cash
    // reservations: the upstream aggregate producer always emits exact zero.
    const zero = request("a", 0, [s], [ba]);
    const staleZero = {
      ...zero, reservation: { ...zero.reservation, buyerCashReservedDest: 5e-10 },
    };
    expect(() => match([staleZero], b)).toThrow(/does not match accepted aggregate reservation/);
    // Ordinary sub-epsilon binary64 cash rounding remains permissible.
    const rounded = {
      ...accepted, reservation: { ...accepted.reservation, buyerCashReservedDest: 4 + 5e-10 },
    };
    expect(match([rounded], b).lots).toEqual(out.lots);
  });

  it("requires the owner-verified post-Phase-4 unspent BUY commitment, not original maxSpend or wallet cash", () => {
    const s = seller("post4-s", 2);
    const original = buyer("post4-b", 4);
    const spentInPhase4 = {
      ...original,
      intent: { ...original.intent, maxSpend: 10 },
      residualQuantity: 2,
      remainingBuyerSpend: 2, // Phase 4 spent 8 of this intent's planned 10.
    };
    const base = request("a", 2, [s], [spentInPhase4]);
    const accepted = {
      ...base, landedGrossUnitCostDest: 2,
      reservation: { ...base.reservation, buyerCashReservedDest: 4 },
    };
    const shared = budgets([s], [spentInPhase4], undefined, 100);
    const beforeEndpoint = [...shared.sellerExportableByEndpoint.entries()];
    const beforeCash = [...shared.buyerCashByActorCurrency.entries()];
    // Two units at 2 each cannot fit the verified residual commitment of 2,
    // even though the actor still physically owns 100 currency units.
    expect(() => match([accepted], shared)).toThrow(/cannot cover aggregate reservation/);
    // Fail closed on absent, forged, or nonfinite owner evidence.
    for (const invalid of [
      { intent: spentInPhase4.intent, residualQuantity: spentInPhase4.residualQuantity },
      { ...spentInPhase4, remainingBuyerSpend: NaN },
      { ...spentInPhase4, remainingBuyerSpend: -1 },
      { ...spentInPhase4, remainingBuyerSpend: 11 },
    ]) {
      const plan = { ...accepted, buyers: [invalid] };
      expect(() => match([plan], shared)).toThrow(/remaining spend/);
    }
    expect([...shared.sellerExportableByEndpoint.entries()]).toEqual(beforeEndpoint);
    expect([...shared.buyerCashByActorCurrency.entries()]).toEqual(beforeCash);

    const unspent = { ...spentInPhase4, remainingBuyerSpend: 10 };
    const goodPlan = { ...accepted, buyers: [unspent] };
    const out = match([goodPlan], budgets([s], [unspent], undefined, 100));
    expect(out.lots.map((lot) => lot.quantity)).toEqual([2]);
    expect(out.remainingBuyerSpendByIntent.get(unspent.intent.id)).toBe(6);
  });

  it("spends the same verified BUY-intent envelope only once across ranked trade plans", () => {
    const s = seller("multi-s", 6);
    const original = buyer("multi-b", 6);
    const b = {
      ...original,
      intent: { ...original.intent, maxSpend: 10 },
      remainingBuyerSpend: 5,
    };
    const balances = budgets([s], [b], undefined, 100);
    const valid = match([
      request("b", 2, [s], [b]), request("a", 3, [s], [b]),
    ], balances);
    expect(valid.lots.map((lot) => [lot.tradePlanId, lot.quantity])).toEqual([
      ["a", 3], ["b", 2],
    ]);
    expect(valid.remainingBuyerByIntent.get(b.intent.id)).toBe(1);
    expect(valid.remainingBuyerSpendByIntent.get(b.intent.id)).toBe(0);
    expect(() => match([
      request("a", 3, [s], [b]), request("b", 3, [s], [b]),
    ], balances)).toThrow(/cannot cover aggregate reservation/);
    expect([...balances.buyerCashByActorCurrency.values()]).toEqual([100]);
  });

  it("rejects wrong-side/region, unknown endpoint and forged aggregate reservations before matching", () => {
    const s = seller("s", 10), b = buyer("b", 10);
    const valid = request("a", 3, [s], [b]);
    const balances = budgets([s], [b]);
    expect(() => match([{ ...valid, sellers: [b] }], balances))
      .toThrow("side, region, good or residual mismatch");
    expect(() => match([valid], { ...balances, sellerExportableByEndpoint: new Map() }))
      .toThrow("missing explicit seller endpoint");
    expect(() => match([{ ...valid, reservation: { ...valid.reservation, linkId: "link:wrong" as TransportLinkId } }], balances))
      .toThrow("does not match accepted aggregate reservation");
    expect(() => match([{ ...valid, reservation: { ...valid.reservation, refusal: "LINK_UNUSABLE" } }], balances))
      .toThrow("does not match accepted aggregate reservation");
  });

  it("keeps refused zero-quantity plans empty with untouched physical/cash balances", () => {
    const s = seller("s", 4), b = buyer("b", 4);
    const r = request("a", 0, [s], [b]);
    const refused = { ...r, reservation: { ...r.reservation, refusal: "INSUFFICIENT_SHARED_RESIDUAL" as const } };
    const balances = budgets([s], [b]);
    const out = match([refused], balances);
    expect(out.lots).toEqual([]);
    expect(out.remainingSellerByEndpoint).toEqual(balances.sellerExportableByEndpoint);
    expect(out.remainingBuyerCashByActorCurrency).toEqual(balances.buyerCashByActorCurrency);
  });
});
