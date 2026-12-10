import { describe, expect, it } from "vitest";
import { EXACT_ZERO, exactAdd, exactCompare, exactFromNumber } from "../domain/exactStockAmount";
import type { CohortId, GoodId, ProductionUnitId, RegionId } from "../domain/id";
import { createMarketIntentId, type MarketIntent } from "./marketIntent";
import {
  capPhase7IntentDispatchQuantity,
  projectPhase8CommittedTradeResiduals as projectWithPrecision,
  type CommittedPhase7ShipmentLot,
} from "./phase7CommittedIntentResiduals";

// Handoff/03 §3: canonical numeric quantity/money precision (both 1e-9).
const precision = { quantityEpsilon: 1e-9, moneyEpsilon: 1e-9 } as const;
function projectPhase8CommittedTradeResiduals(
  intents: readonly MarketIntent[], lots: readonly CommittedPhase7ShipmentLot[],
): MarketIntent[] {
  return projectWithPrecision(intents, lots, precision);
}

const origin = "region:origin" as RegionId;
const destination = "region:destination" as RegionId;
const food = "good:food" as GoodId;
const tools = "good:tools" as GoodId;

const seller: MarketIntent = {
  id: createMarketIntentId("mi:dispatch-seller"),
  actor: { type: "PRODUCTION_UNIT", productionUnitId: "unit:seller" as ProductionUnitId },
  regionId: origin, goodId: food, side: "SELL",
  purpose: "INVENTORY_REBALANCE", desiredQuantity: 8,
  minimumReserveQuantity: 2, inventoryBucket: "OUTPUT",
  sourcePlanId: "plan:seller",
};
const buyer: MarketIntent = {
  id: createMarketIntentId("mi:dispatch-buyer"),
  actor: { type: "COHORT", cohortId: "cohort:buyer" as CohortId },
  regionId: destination, goodId: food, side: "BUY",
  purpose: "CONSUMPTION", desiredQuantity: 6, maxSpend: 60,
  sourcePlanId: "plan:buyer",
};

function committed(shipmentId: string, quantity: number, debit: number): CommittedPhase7ShipmentLot {
  return {
    shipmentId, sellerIntentId: seller.id, buyerIntentId: buyer.id,
    originRegionId: origin, destinationRegionId: destination,
    goodId: food, dispatchedQuantity: quantity, buyerTotalDebitDest: debit,
  };
}

function byId(intents: readonly MarketIntent[], id: MarketIntent["id"]): MarketIntent {
  const found = intents.find((intent) => intent.id === id);
  if (!found) throw new Error(`missing intent ${id}`);
  return found;
}

describe("M5 #670 committed Phase-7 -> Phase-8 MAIN residual projection", () => {
  it("subtracts only REALIZED dispatched quantity and buyer destination-currency spend", () => {
    const inputs = [seller, buyer];
    const receipts = [committed("sh:1", 4, 40)];
    const projection = projectPhase8CommittedTradeResiduals(inputs, receipts);
    expect(byId(projection, seller.id)).toMatchObject({
      desiredQuantity: 4, inventoryBucket: "OUTPUT", minimumReserveQuantity: 2,
    });
    expect(byId(projection, buyer.id)).toMatchObject({
      desiredQuantity: 2, maxSpend: 20, purpose: "CONSUMPTION",
    });
    expect(inputs).toEqual([seller, buyer]);
    expect(receipts).toEqual([committed("sh:1", 4, 40)]);
    expect(projection[0]).not.toBe(inputs[1]);
  });

  it("debits multiple committed shipments exactly once and is insertion-order invariant", () => {
    const lots = [committed("sh:b", 2, 20), committed("sh:a", 3, 30)];
    const forward = projectPhase8CommittedTradeResiduals([seller, buyer], lots);
    const reverse = projectPhase8CommittedTradeResiduals([buyer, seller], [...lots].reverse());
    expect(reverse).toEqual(forward);
    expect(byId(forward, seller.id).desiredQuantity).toBe(3);
    expect(byId(forward, buyer.id).desiredQuantity).toBe(1);
    expect(byId(forward, buyer.id).maxSpend).toBe(10);
  });

  it("keeps uncommitted planning from stealing any Phase-8 resources", () => {
    const result = projectPhase8CommittedTradeResiduals([seller, buyer], []);
    expect(result).toEqual([buyer, seller]); // canonical MarketIntent id order
    expect(result[0]).not.toBe(buyer);
  });

  it("rejects duplicate shipment and duplicate MarketIntent IDs", () => {
    expect(() => projectPhase8CommittedTradeResiduals([seller, buyer], [
      committed("sh:one", 1, 10), committed("sh:one", 1, 10),
    ])).toThrow(/unique persistent shipment IDs/);
    expect(() => projectPhase8CommittedTradeResiduals([seller, seller, buyer], []))
      .toThrow(/duplicate MarketIntent/);
  });

  it("rejects wrong intent identity, sides, good, origin or destination", () => {
    const base = committed("sh:one", 1, 10);
    const changes: Partial<CommittedPhase7ShipmentLot>[] = [
      { sellerIntentId: buyer.id },
      { buyerIntentId: seller.id },
      { sellerIntentId: createMarketIntentId("mi:unknown") },
      { goodId: tools },
      { originRegionId: destination },
      { destinationRegionId: origin },
    ];
    for (const change of changes) {
      expect(() => projectPhase8CommittedTradeResiduals([seller, buyer], [
        { ...base, ...change },
      ])).toThrow(/stale intent, good or region evidence/);
    }
  });

  it("rejects oversold goods, overallocated demand and overdrawn buyer cash", () => {
    expect(() => projectPhase8CommittedTradeResiduals([seller, buyer], [
      committed("sh:one", 7, 7),
    ])).toThrow(/buyer quantity exceeds/);
    expect(() => projectPhase8CommittedTradeResiduals([seller, buyer], [
      committed("sh:one", 1, 61),
    ])).toThrow(/buyer destination-currency spend exceeds/);
    expect(() => projectPhase8CommittedTradeResiduals([seller, buyer], [
      committed("sh:one", 4, 30), committed("sh:two", 4, 30),
    ])).toThrow(/buyer quantity exceeds/);
    const shortSeller = { ...seller, desiredQuantity: 1 };
    expect(() => projectPhase8CommittedTradeResiduals([shortSeller, buyer], [
      committed("sh:one", 2, 20),
    ])).toThrow(/seller quantity exceeds/);
  });

  it("fails closed on nonpositive/nonfinite quantities, zero cash debit and malformed IDs", () => {
    for (const invalid of [0, -1, NaN, Infinity]) {
      expect(() => projectPhase8CommittedTradeResiduals([seller, buyer], [
        committed("sh:one", invalid, 1),
      ])).toThrow(/dispatchedQuantity/);
      expect(() => projectPhase8CommittedTradeResiduals([seller, buyer], [
        committed("sh:one", 1, invalid),
      ])).toThrow(/buyerTotalDebitDest/);
    }
    expect(() => projectPhase8CommittedTradeResiduals([seller, buyer], [
      committed("not-a-shipment", 1, 1),
    ])).toThrow(/unique persistent shipment IDs/);
  });

  it("refuses a rounded goods subtraction that changes stock by MORE than the committed quantity", () => {
    const hugeSeller = { ...seller, desiredQuantity: 1e16 };
    // 1e16 - 3 rounds to 1e16 - 4. A merely observable debit is not correct.
    expect(hugeSeller.desiredQuantity - (hugeSeller.desiredQuantity - 3)).toBe(4);
    expect(() => projectPhase8CommittedTradeResiduals([hugeSeller, buyer], [
      committed("sh:three-units", 3, 3),
    ])).toThrow(/seller quantity loses binary64 debit precision/);

    // Exact representable decrement at the same scale is still allowed.
    const exact = projectPhase8CommittedTradeResiduals([hugeSeller, buyer], [
      committed("sh:four-units", 4, 4),
    ]);
    expect(byId(exact, seller.id).desiredQuantity).toBe(1e16 - 4);
  });

  it("refuses a rounded buyer-cash subtraction that spends MORE than the settled debit", () => {
    const hugeWalletBuyer = { ...buyer, maxSpend: 1e16 };
    expect(hugeWalletBuyer.maxSpend - (hugeWalletBuyer.maxSpend - 3)).toBe(4);
    expect(() => projectPhase8CommittedTradeResiduals([seller, hugeWalletBuyer], [
      committed("sh:three-cash", 1, 3),
    ])).toThrow(/buyer destination-currency spend loses binary64 debit precision/);
  });

  it("permits harmless sub-epsilon binary64 rounding and rejects invalid configured tolerances", () => {
    const decimalBuyer = { ...buyer, desiredQuantity: 0.3, maxSpend: 0.3 };
    const decimalSeller = { ...seller, desiredQuantity: 0.3 };
    const residuals = projectPhase8CommittedTradeResiduals([decimalSeller, decimalBuyer], [
      committed("sh:decimal", 0.1, 0.1),
    ]);
    expect(byId(residuals, buyer.id).maxSpend).toBeCloseTo(0.2, 12);

    for (const invalid of [NaN, Infinity, -1]) {
      expect(() => projectWithPrecision([seller, buyer], [], {
        quantityEpsilon: invalid, moneyEpsilon: 1e-9,
      })).toThrow(/finite nonnegative quantity and money precision/);
      expect(() => projectWithPrecision([seller, buyer], [], {
        quantityEpsilon: 1e-9, moneyEpsilon: invalid,
      })).toThrow(/finite nonnegative quantity and money precision/);
    }
  });

  it("refuses positive binary64 debits that leave authority numerically unchanged", () => {
    const hugeSeller = { ...seller, desiredQuantity: 1e16 };
    expect(() => projectPhase8CommittedTradeResiduals([hugeSeller, buyer], [
      committed("sh:one", 0.01, 0.01),
    ])).toThrow(/seller quantity loses binary64 debit precision/);
    const hugeBuyer = { ...buyer, maxSpend: 1e16 };
    expect(() => projectPhase8CommittedTradeResiduals([seller, hugeBuyer], [
      committed("sh:one", 1, 0.01),
    ])).toThrow(/buyer destination-currency spend loses binary64 debit precision/);
  });
  it("rejects cumulative seller receipt drift even though each shipment decrement fits epsilon", () => {
    const largeSeller = { ...seller, desiredQuantity: 10_000_000 };
    const largeBuyer = { ...buyer, desiredQuantity: 10_000_000, maxSpend: 10_000_000 };
    const receipts = [committed("sh:a", 0.3, 0.3), committed("sh:b", 0.3, 0.3)];
    // Each subtraction is individually tolerable (7.45e-10 error).
    // Their combined observed loss exceeds the SAME 1e-9 intent tolerance.
    const final = 10_000_000 - 0.3 - 0.3;
    expect(Math.abs((10_000_000 - final) - 0.6)).toBeGreaterThan(precision.quantityEpsilon);
    expect(() => projectPhase8CommittedTradeResiduals(
      [largeSeller, largeBuyer], receipts,
    )).toThrow(/seller quantity cumulative binary64 debit precision/);
    expect(largeSeller.desiredQuantity).toBe(10_000_000);
    expect(largeBuyer.maxSpend).toBe(10_000_000);
    expect(receipts[0]?.dispatchedQuantity).toBe(0.3);
  });

  it("rejects cumulative buyer quantity loss independently of ordinary seller and spend", () => {
    const smallSeller = { ...seller, desiredQuantity: 2 };
    const largeBuyer = { ...buyer, desiredQuantity: 10_000_000, maxSpend: 2 };
    const receipts = [committed("sh:a", 0.3, 0.3), committed("sh:b", 0.3, 0.3)];
    expect(() => projectPhase8CommittedTradeResiduals(
      [smallSeller, largeBuyer], receipts,
    )).toThrow(/buyer quantity cumulative binary64 debit precision/);
    expect(largeBuyer.desiredQuantity).toBe(10_000_000);
  });

  it("rejects cumulative destination-currency spend loss without quantity drift", () => {
    const smallSeller = { ...seller, desiredQuantity: 2 };
    const cashRichBuyer = { ...buyer, desiredQuantity: 2, maxSpend: 10_000_000 };
    const receipts = [committed("sh:a", 0.3, 0.3), committed("sh:b", 0.3, 0.3)];
    expect(() => projectPhase8CommittedTradeResiduals(
      [smallSeller, cashRichBuyer], receipts,
    )).toThrow(/buyer destination-currency spend cumulative binary64 debit precision/);
    expect(cashRichBuyer.maxSpend).toBe(10_000_000);
  });

  function largeFirstFixture(
    owner: "seller" | "buyer" | "cash", tail: number,
  ) {
    const opening = 1e16;
    const large = opening - 10_000_000;
    const quantities = owner === "cash" ? [1, 1, 1] : [large, tail, tail];
    const debits = owner === "cash" ? [large, tail, tail] : [1, 1, 1];
    const targetSeller = { ...seller, desiredQuantity: opening };
    const targetBuyer = { ...buyer,
      desiredQuantity: owner === "cash" ? 3 : opening,
      maxSpend: owner === "cash" ? opening : 3,
    };
    const sellers = owner === "seller" ? [targetSeller] : quantities.map((q, i) => ({
      ...seller, id: createMarketIntentId(`mi:counter-seller-${i}`), desiredQuantity: q,
    }));
    const buyers = owner !== "seller" ? [targetBuyer] : quantities.map((q, i) => ({
      ...buyer, id: createMarketIntentId(`mi:counter-buyer-${i}`),
      desiredQuantity: q, maxSpend: debits[i]!,
    }));
    const lots = quantities.map((q, i) => ({
      ...committed(`sh:large-first-${i}`, q, debits[i]!),
      sellerIntentId: sellers[owner === "seller" ? 0 : i]!.id,
      buyerIntentId: buyers[owner === "seller" ? i : 0]!.id,
    }));
    return { intents: [...sellers, ...buyers], lots, opening, large };
  }

  it.each([
    ["seller", "seller quantity"],
    ["buyer", "buyer quantity"],
    ["cash", "buyer destination-currency spend"],
  ] as const)("detects masked cumulative tail drift in %s after a large first receipt", (owner, label) => {
    const f = largeFirstFixture(owner, 0.3);
    const before = structuredClone(f);
    const residual = ((f.opening - f.large) - 0.3) - 0.3;
    expect(Math.abs((10_000_000 - (10_000_000 - 0.3)) - 0.3))
      .toBeLessThan(1e-9);
    expect(Math.abs((10_000_000 - residual) - 0.6)).toBeGreaterThan(1e-9);
    // Both old rounded cumulative operands erase the material tail error.
    expect(f.opening - residual).toBe(f.large + 0.6);
    expect(() => projectPhase8CommittedTradeResiduals(f.intents, f.lots))
      .toThrow(`Phase-7 committed residual ${label} cumulative binary64 debit precision`);
    expect(f).toEqual(before);
  });

  it.each(["seller", "buyer", "cash"] as const)(
    "allows an exact large-first fractional tail for %s with deterministic replay", (owner) => {
      const f = largeFirstFixture(owner, 0.25);
      const before = structuredClone(f);
      const result = projectPhase8CommittedTradeResiduals(f.intents, f.lots);
      const replay = projectPhase8CommittedTradeResiduals(
        [...f.intents].reverse(), [...f.lots].reverse(),
      );
      const target = byId(result, owner === "seller" ? seller.id : buyer.id);
      expect(owner === "cash" ? target.maxSpend : target.desiredQuantity).toBe(9_999_999.5);
      expect(replay).toEqual(result);
      expect(f).toEqual(before);
    },
  );

  function openingBoundFixture(owner: "seller" | "buyer" | "cash", amounts: readonly number[]) {
    const quantities = owner === "cash" ? amounts.map(() => 1) : amounts;
    const debits = owner === "cash" ? amounts : amounts.map(() => 1);
    const targetSeller = { ...seller, desiredQuantity: 1, minimumReserveQuantity: 0 };
    const targetBuyer = {
      ...buyer, desiredQuantity: owner === "cash" ? amounts.length : 1,
      maxSpend: owner === "cash" ? 1 : amounts.length,
    };
    const sellers = owner === "seller" ? [targetSeller] : quantities.map((q, i) => ({
      ...seller, id: createMarketIntentId(`mi:bound-seller-${i}`),
      desiredQuantity: q, minimumReserveQuantity: 0,
    }));
    const buyers = owner !== "seller" ? [targetBuyer] : quantities.map((q, i) => ({
      ...buyer, id: createMarketIntentId(`mi:bound-buyer-${i}`),
      desiredQuantity: q, maxSpend: 1,
    }));
    const lots = quantities.map((q, i) => ({
      ...committed(`sh:bound-${i}`, q, debits[i]!),
      sellerIntentId: sellers[owner === "seller" ? 0 : i]!.id,
      buyerIntentId: buyers[owner === "seller" ? i : 0]!.id,
    }));
    return { intents: [...sellers, ...buyers], lots };
  }

  describe.each([
    ["seller", "seller quantity"],
    ["buyer", "buyer quantity"],
    ["cash", "buyer destination-currency spend"],
  ] as const)("exact opening bound for %s", (owner, label) => {
    it.each([
      ["two lots", [0.1, 0.9]],
      ["five lots", [0.125, 0.125, 0.1, 0.4, 0.25]],
    ] as const)("rejects rounded saturation with exact overrun: %s", (_name, amounts) => {
      const f = openingBoundFixture(owner, amounts);
      const before = structuredClone(f);
      expect(amounts.reduce((remaining: number, debit) => remaining - debit, 1)).toBe(0);
      for (const reverse of [false, true]) {
        const intents = reverse ? [...f.intents].reverse() : f.intents;
        const lots = reverse ? [...f.lots].reverse() : f.lots;
        const prefix = `Phase-7 committed residual ${label} exceeds exact opening intent budget: `;
        let message: string | undefined;
        try {
          projectPhase8CommittedTradeResiduals(intents, lots);
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          message = error.message;
        }
        expect(message).toBeDefined();
        expect(message!.startsWith(prefix)).toBe(true);
        // Both negative sequences sum to exactly 1 + 2^-55, despite
        // their rounded residual being zero. The refusal must identify the
        // specific owner and ordered real receipt evidence, not just 1.
        expect(JSON.parse(message!.slice(prefix.length))).toEqual({
          intentId: owner === "seller" ? seller.id : buyer.id,
          opening: 1, roundedResidual: 0,
          exactOpening: { coefficient: "1", exponent: 0 },
          exactCommitted: { coefficient: "36028797018963969", exponent: -55 },
          exactExcess: { coefficient: "1", exponent: -55 },
          receipts: f.lots.map(lot => ({
            shipmentId: lot.shipmentId, dispatchedQuantity: lot.dispatchedQuantity,
            buyerTotalDebitDest: lot.buyerTotalDebitDest,
          })),
        });
      }
      expect(f).toEqual(before);
    });

    it.each([
      ["decimal exact saturation", [0.3, 0.2, 0.5], 0],
      ["conservative predecessor", [0.3, 0.2, 0.49999999999999994], 0],
      ["dyadic saturation", [0.25, 0.25, 0.5], 0],
    ] as const)("reconciles canonical receipt order: %s", (_name, amounts, expected) => {
      const f = openingBoundFixture(owner, amounts);
      const before = structuredClone(f);
      const result = projectPhase8CommittedTradeResiduals(f.intents, f.lots);
      const target = byId(result, owner === "seller" ? seller.id : buyer.id);
      expect(owner === "cash" ? target.maxSpend : target.desiredQuantity).toBe(expected);
      expect(projectPhase8CommittedTradeResiduals(
        [...f.intents].reverse(), [...f.lots].reverse(),
      )).toEqual(result);
      expect(f).toEqual(before);
    });

    it("refuses the immediate successor of the exactly authorized final receipt", () => {
      const f = openingBoundFixture(owner, [0.3, 0.2, 0.5000000000000001]);
      const before = structuredClone(f);
      for (const reverse of [false, true]) {
        expect(() => projectPhase8CommittedTradeResiduals(
          reverse ? [...f.intents].reverse() : f.intents,
          reverse ? [...f.lots].reverse() : f.lots,
        )).toThrow(`Phase-7 committed residual ${label} exceeds remaining intent budget`);
      }
      expect(f).toEqual(before);
    });

    it.each([
      ["exact saturation", [0.125, 0.875], 0],
      ["exact underfill", [0.125, 0.25], 0.625],
      ["ordinary decimal underfill", [0.1, 0.2], 0.7],
    ] as const)("accepts %s and preserves deterministic inputs", (_name, amounts, expected) => {
      const f = openingBoundFixture(owner, amounts);
      const before = structuredClone(f);
      const result = projectPhase8CommittedTradeResiduals(f.intents, f.lots);
      const replay = projectPhase8CommittedTradeResiduals(
        [...f.intents].reverse(), [...f.lots].reverse(),
      );
      const target = byId(result, owner === "seller" ? seller.id : buyer.id);
      expect(owner === "cash" ? target.maxSpend : target.desiredQuantity).toBeCloseTo(expected, 12);
      expect(replay).toEqual(result);
      expect(f).toEqual(before);
    });
  });

  it.each([
    ["outward-rounded single debit", [0.1], 0.8999999999999999],
    ["outward-rounded cumulative debit", [0.1, 0.1], 0.7999999999999999],
    ["already conservative debit", [0.3], 0.7],
    ["exact dyadic remainder", [0.25, 0.125], 0.625],
    ["exact saturation", [0.25, 0.75], 0],
  ] as const)("never publishes additional Phase-8 spend authority: %s", (_name, debits, expected) => {
    const intents = [seller, { ...buyer, maxSpend: 1 }];
    const lots = debits.map((debit, i) => committed(`sh:cash-${i}`, 1, debit));
    const before = structuredClone({ intents, lots });
    const result = projectPhase8CommittedTradeResiduals(intents, lots);
    const residual = byId(result, buyer.id).maxSpend!;
    expect(residual).toBe(expected);
    const exactUsed = debits.reduce(
      (sum, debit) => exactAdd(sum, exactFromNumber(debit)), EXACT_ZERO,
    );
    expect(exactCompare(exactAdd(exactUsed, exactFromNumber(residual)), exactFromNumber(1)))
      .not.toBe(1);
    expect(projectPhase8CommittedTradeResiduals([...intents].reverse(), [...lots].reverse()))
      .toEqual(result);
    expect({ intents, lots }).toEqual(before);
  });

  describe.each(["seller", "buyer"] as const)("Phase-8 exact remaining %s quantity", (owner) => {
    it.each([
      ["outward-rounded single receipt", [0.1], 0.8999999999999999],
      ["outward-rounded cumulative receipt", [0.1, 0.1], 0.7999999999999999],
      ["already conservative receipt", [0.3], 0.7],
      ["exact dyadic remainder", [0.25, 0.125], 0.625],
      ["exact saturation", [0.25, 0.75], 0],
    ] as const)("never publishes additional quantity authority: %s", (_name, amounts, expected) => {
      // Counterparty intents are exactly saturated; the target's quantity is
      // independent of cash (all receipts carry an exactly representable debit).
      const f = openingBoundFixture(owner, amounts);
      const before = structuredClone(f);
      const result = projectPhase8CommittedTradeResiduals(f.intents, f.lots);
      const target = byId(result, owner === "seller" ? seller.id : buyer.id);
      expect(target.desiredQuantity).toBe(expected);
      const exactUsed = amounts.reduce(
        (sum, quantity) => exactAdd(sum, exactFromNumber(quantity)), EXACT_ZERO,
      );
      expect(exactCompare(exactAdd(exactUsed, exactFromNumber(target.desiredQuantity)),
        exactFromNumber(1))).not.toBe(1);
      expect(projectPhase8CommittedTradeResiduals(
        [...f.intents].reverse(), [...f.lots].reverse(),
      )).toEqual(result);
      expect(f).toEqual(before);
    });
  });

  it.each([
    ["exact remainder", 0, true, 0],
    ["no conservative representation within epsilon", 1, false, 7],
    ["outward midpoint with admissible floor", 4, true, 4],
    ["inward nearest with admissible floor", 5, true, 3],
  ] as const)("checks the final representability boundary: %s", (_name, extra, allowed, gap) => {
    // At 10M the adjacent residuals are 2^-29 apart. All inputs in this
    // fixture are exact multiples of 2^-32, so integer arithmetic is an
    // independent oracle (not the production exact-stock/floor helpers).
    const opening = 10_000_000;
    const unit = 2 ** -32;
    const ulp = 2 ** -29;
    const debit = 0.25 + extra * unit;
    const units = (amount: number) => BigInt(amount * 2 ** 32);
    const exactRemaining = units(opening) - units(debit);
    const nearest = opening - debit;
    const nearestError = units(nearest) - exactRemaining;
    const floor = nearestError > 0n ? nearest - ulp : nearest;
    const floorGap = exactRemaining - units(floor);
    expect(floorGap).toBe(BigInt(gap));
    expect(units(floor)).toBeLessThanOrEqual(exactRemaining);
    expect(units(floor + ulp)).toBeGreaterThan(exactRemaining);
    expect(Math.abs(Number(nearestError)) * unit).toBeLessThanOrEqual(precision.moneyEpsilon);
    expect(Number(floorGap) * unit <= precision.moneyEpsilon).toBe(allowed);

    const intents = [seller, { ...buyer, maxSpend: opening }];
    const lots = [{
      ...committed("sh:representability", 1, debit),
      buyerDebitAmountsDest: extra === 0 ? [0.25] : [0.25, extra * unit],
    }];
    const before = structuredClone({ intents, lots });
    const run = (reverse: boolean) => projectPhase8CommittedTradeResiduals(
      reverse ? [...intents].reverse() : intents,
      reverse ? [...lots].reverse() : lots,
    );
    if (allowed) {
      const result = run(false);
      expect(byId(result, buyer.id).maxSpend).toBe(floor);
      expect(byId(result, buyer.id).desiredQuantity).toBe(5);
      expect(byId(result, seller.id).desiredQuantity).toBe(7);
      expect(run(true)).toEqual(result);
    } else {
      // The nearest value passes reconciliation but over-authorizes; even
      // the greatest conservative value would lose more than epsilon.
      // Refusing is required regardless of the sequential-vs-final policy.
      expect(nearestError).toBeGreaterThan(0n);
      for (const reverse of [false, true]) {
        expect(() => run(reverse)).toThrow(
          /buyer destination-currency spend cumulative binary64 debit precision/,
        );
      }
    }
    expect({ intents, lots }).toEqual(before);
  });

  it("retains legitimate repeated decimal receipts, canonical order and unchanged inputs", () => {
    const regularSeller = { ...seller, desiredQuantity: 2 };
    const regularBuyer = { ...buyer, desiredQuantity: 2, maxSpend: 2 };
    const receipts = [committed("sh:b", 0.3, 0.3), committed("sh:a", 0.3, 0.3)];
    const originals = [regularSeller, regularBuyer];
    const first = projectPhase8CommittedTradeResiduals(originals, receipts);
    const reordered = projectPhase8CommittedTradeResiduals(
      [...originals].reverse(), [...receipts].reverse(),
    );
    expect(first).toEqual(reordered);
    expect(byId(first, seller.id).desiredQuantity).toBeCloseTo(1.4, 12);
    expect(byId(first, buyer.id).desiredQuantity).toBeCloseTo(1.4, 12);
    expect(byId(first, buyer.id).maxSpend).toBeCloseTo(1.4, 12);
    expect(originals).toEqual([regularSeller, regularBuyer]);
    expect(receipts).toEqual([committed("sh:b", 0.3, 0.3), committed("sh:a", 0.3, 0.3)]);
  });

});

describe("M5 #1294 conservative pre-dispatch intent quantity ceiling", () => {
  it("resizes the actual tick-9 competing-route witness before committing the second FX lot", () => {
    const first = 0.39398592079724226;
    const planned = 9.606014079202758;
    const used = exactFromNumber(first);
    const opening = exactFromNumber(10);
    expect(10 - first).toBe(planned);
    expect(exactCompare(exactAdd(used, exactFromNumber(planned)), opening)).toBe(1);
    const capped = capPhase7IntentDispatchQuantity(planned, 10, used, precision.quantityEpsilon);
    expect(capped).toBe(9.606014079202756);
    expect(exactCompare(exactAdd(used, exactFromNumber(capped)), opening)).toBe(-1);
    const intents = [{ ...seller, desiredQuantity: 10 },
      { ...buyer, desiredQuantity: 10, maxSpend: 100 }];
    const receipts = [committed("sh:1", first, 1), committed("sh:2", capped, 2)];
    const original = structuredClone({ intents, receipts });
    const result = projectPhase8CommittedTradeResiduals(intents, receipts);
    expect(result).toEqual(projectPhase8CommittedTradeResiduals(
      [...intents].reverse(), [...receipts].reverse(),
    ));
    expect({ intents, receipts }).toEqual(original);
  });

  it.each([
    [1, 0, 0.5, 0.5],
    [1, 0.125, 0.875, 0.875],
    [1, 0.1, 0.2, 0.2],
    [1, 1, Number.EPSILON, 0],
    [1, 0.1, 0.9, 0.8999999999999999],
    [Number.MIN_VALUE, 0, Number.MIN_VALUE, Number.MIN_VALUE],
  ])("retains authorized quantities and floors only an overshoot: %s / %s / %s",
    (opening, prior, planned, expected) => {
      const result = capPhase7IntentDispatchQuantity(
        planned, opening, exactFromNumber(prior), precision.quantityEpsilon,
      );
      expect(result).toBe(expected);
      expect(exactCompare(exactAdd(exactFromNumber(prior), exactFromNumber(result)),
        exactFromNumber(opening))).not.toBe(1);
    });

  it("rejects material mismatches, prior overruns and malformed quantities", () => {
    expect(() => capPhase7IntentDispatchQuantity(0.75, 1, exactFromNumber(0.5), 1e-9))
      .toThrow(/materially exceeds/);
    expect(() => capPhase7IntentDispatchQuantity(0, 1, exactFromNumber(2), 1e-9))
      .toThrow(/prior dispatch exceeds/);
    expect(() => capPhase7IntentDispatchQuantity(NaN, 1, EXACT_ZERO, 1e-9))
      .toThrow(/invalid exact dispatch/);
    expect(() => capPhase7IntentDispatchQuantity(1, 1, exactFromNumber(-1), 1e-9))
      .toThrow(/invalid exact dispatch/);
  });
});
