/** Regression for M5 #852 ephemeral shared directed-link capacity preflight. */
import { describe, expect, it } from "vitest";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { GoodId, TransportLinkId } from "../domain/id";
import { planTransportCapacityPreflight, type TransportCapacityRequest } from "./transportCapacityPreflight";
import { buildInitialWorld, type TransportLinkState } from "./worldState";

const config = createDefaultSimulationConfig();
const seededWorld = buildInitialWorld({
  ...baselineScenario,
  transportLinks: [{ ...baselineScenario.transportLinks[0]!, bidirectional: true }],
}, baselineDefinitionPack, config, 77);
const directedLinks = [...seededWorld.transportLinks.values()];
if (directedLinks.length !== 2) throw new Error("test fixture requires two directed edges");
const forward: TransportLinkState = directedLinks[0]!;
const reverse: TransportLinkState = directedLinks[1]!;

function linkWithCapacity(link: TransportLinkState, baseCapacity = 20, condition = 0.5): TransportLinkState {
  return { ...link, seed: { ...link.seed, baseCapacity, condition } };
}

function candidate(
  planId: string,
  link: TransportLinkState,
  goodId: GoodId,
  score: number,
  requestedQuantity: number,
  cargoWeightPerUnit: number,
): TransportCapacityRequest {
  return {
    planId,
    linkId: link.linkId,
    fromRegionId: link.fromRegionId,
    toRegionId: link.toRegionId,
    goodId,
    score,
    requestedQuantity,
    cargoWeightPerUnit,
  };
}

const wood = "good:wood" as GoodId;
const iron = "good:iron" as GoodId;

function preflight(
  requests: readonly TransportCapacityRequest[],
  links: readonly TransportLinkState[] = [linkWithCapacity(forward)],
  eligible: readonly TransportLinkId[] = links.map((l) => l.linkId),
  factors: ReadonlyMap<TransportLinkId, number> = new Map(links.map((l) => [l.linkId, 1])),
) {
  return planTransportCapacityPreflight(
    { transportLinks: new Map(links.map((l) => [l.linkId, l])) },
    config,
    requests,
    factors,
    new Set(eligible),
  );
}

describe("M5 shared directed-link cargo reservation (#852)", () => {
  it("reserves ONE weight-unit budget across different goods in stable score order", () => {
    const first = candidate("high", forward, iron, 5, 3, 2);
    const second = candidate("low", forward, wood, 2, 8, 1);
    const result = preflight([second, first]);
    expect(result.reservations.map((r) => [r.planId, r.reservedQuantity, r.capacityUsed, r.refusal]))
      .toEqual([["high", 3, 6, null], ["low", 4, 4, null]]);
    expect(result.usedByLink.get(forward.linkId)).toBe(10);
    expect(result.remainingByLink.get(forward.linkId)).toBe(0);
    expect([...seededWorld.transportLinks.values()][0]?.seed.baseCapacity)
      .toBe(baselineScenario.transportLinks[0]?.baseCapacity);
  });

  it("does not award additional capacity to a third good after the same edge is exhausted", () => {
    const result = preflight([
      candidate("a", forward, iron, 3, 5, 2),
      candidate("b", forward, wood, 2, 1, 1),
      candidate("c", forward, iron, 1, 1, 1),
    ]);
    expect(result.reservations.map((r) => r.reservedQuantity)).toEqual([5, 0, 0]);
    expect(result.reservations.slice(1).map((r) => r.refusal))
      .toEqual(["CAPACITY_EXHAUSTED", "CAPACITY_EXHAUSTED"]);
  });

  it("keeps independently directed reverse edge budgets separate", () => {
    const a = linkWithCapacity(forward);
    const b = linkWithCapacity(reverse);
    expect(a.fromRegionId).toBe(b.toRegionId);
    expect(a.toRegionId).toBe(b.fromRegionId);
    const result = preflight([
      candidate("a", a, wood, 2, 5, 2),
      candidate("b", b, iron, 2, 5, 2),
    ], [a, b]);
    expect(result.reservations.map((r) => r.reservedQuantity)).toEqual([5, 5]);
    expect(result.usedByLink.get(a.linkId)).toBe(10);
    expect(result.usedByLink.get(b.linkId)).toBe(10);
  });

  it("ignores request order and Map insertion order, ties resolve by good then plan ID", () => {
    const requests = [
      candidate("z", forward, wood, 1, 7, 1),
      candidate("b", forward, iron, 1, 3, 2),
      candidate("a", forward, iron, 1, 3, 2),
    ];
    const x = preflight(requests, [linkWithCapacity(reverse), linkWithCapacity(forward)]);
    const y = preflight([...requests].reverse(), [linkWithCapacity(forward), linkWithCapacity(reverse)]);
    expect(y.reservations).toEqual(x.reservations);
    expect(x.reservations.map((r) => r.planId)).toEqual(["a", "b", "z"]);
    expect(x.reservations.map((r) => r.reservedQuantity)).toEqual([3, 2, 0]);
  });

  it("fails closed when eligibility excludes a link or physical condition/capacity is insufficient", () => {
    const request = candidate("a", forward, wood, 1, 2, 1);
    const disabled = preflight([request], [linkWithCapacity(forward)], []);
    expect(disabled.reservations[0]).toMatchObject({
      reservedQuantity: 0,
      capacityUsed: 0,
      refusal: "LINK_NOT_ELIGIBLE",
    });
    expect(preflight([request], [linkWithCapacity(forward, 20, 0.049)]).reservations[0]?.refusal)
      .toBe("NO_PHYSICAL_CAPACITY");
    expect(preflight([request], [linkWithCapacity(forward, 0, 1)]).reservations[0]?.refusal)
      .toBe("NO_PHYSICAL_CAPACITY");
    expect(() => preflight([request], [linkWithCapacity(forward)], [forward.linkId], new Map()))
      .toThrow(/factor/);
  });

  it("never overbooks floating-point capacity and refuses invisible tiny reservations", () => {
    const edge = linkWithCapacity(forward, 0.3, 1);
    const requests = ["a", "b", "c"].map((id) =>
      candidate(id, edge, wood, 1, 1, 0.1));
    const result = preflight(requests, [edge]);
    expect(result.usedByLink.get(edge.linkId)!).toBeLessThanOrEqual(0.3);
    expect(result.remainingByLink.get(edge.linkId)!).toBeGreaterThanOrEqual(0);
    for (const r of result.reservations) {
      expect(r.capacityUsed).toBeLessThanOrEqual(r.requestedQuantity * 0.1);
    }
    const huge = linkWithCapacity(forward, 1e24, 1);
    expect(() => preflight([candidate("tiny", huge, wood, 1, 1, 1)], [huge]))
      .toThrow(/precision/);
  });

  it("refuses phantom cargo debit from mixed-magnitude lots in BOTH score orders (#871)", () => {
    const edge = linkWithCapacity(forward, 10_000_000_000_001_000, 1);
    const huge = candidate("huge", edge, wood, 2, 10_000_000_000_000_000, 1);
    const small = candidate("small", edge, iron, 1, 3, 1);
    // BigInt witnesses the exact SUM OF INDIVIDUAL INTEGER LOTS. A Number
    // reduce would round 1e16 + 3 to 1e16 + 4 and hide the regression.
    const trueTotal = BigInt(huge.requestedQuantity) + BigInt(small.requestedQuantity);
    expect(trueTotal).toBe(10_000_000_000_000_003n);
    expect(BigInt(10_000_000_000_000_004)).not.toBe(trueTotal);

    for (const lots of [
      [huge, small], [small, huge], [{ ...small, score: 3 }, huge],
    ]) {
      expect(() => preflight(lots, [edge])).toThrow(/precision/);
    }
    // Even one 3-unit debit cannot round its residual to a 4-unit debit.
    expect(() => preflight([small], [edge])).toThrow(/precision/);

    function expectExactAcceptedIntegers(
      lots: readonly TransportCapacityRequest[], link: TransportLinkState,
    ): void {
      const result = preflight(lots, [link]);
      expect(result.reservations.every((r) => r.refusal === null)).toBe(true);
      const exactAccepted = result.reservations.reduce(
        (total, r) => total + BigInt(r.capacityUsed), 0n,
      );
      expect(BigInt(result.usedByLink.get(link.linkId)!)).toBe(exactAccepted);
      expect(BigInt(result.remainingByLink.get(link.linkId)!))
        .toBe(BigInt(link.seed.baseCapacity) - exactAccepted);
    }

    // Positive control: 1e16 + 4 IS binary64-representable at this scale.
    const representable = { ...small, requestedQuantity: 4 };
    expectExactAcceptedIntegers([huge, representable], edge);
    expectExactAcceptedIntegers([{ ...representable, score: 3 }, huge], edge);

    // Positive control: both 1e12 and the additional 3 fit precisely.
    const smaller = linkWithCapacity(forward, 1_000_000_001_000, 1);
    expectExactAcceptedIntegers([
      candidate("large", smaller, wood, 2, 1_000_000_000_000, 1),
      candidate("small", smaller, iron, 1, 3, 1),
    ], smaller);
  });

  it("reconciles fractional cargo lots against one high-capacity link without lost debits (#866)", () => {
    const link = linkWithCapacity(forward, 100_000_000, 1);
    const requests = Array.from({ length: 200 }, (_, i) =>
      candidate(`fraction-${i.toString().padStart(3, "0")}`, link, wood, 200 - i, 1, 0.1));
    const result = preflight(requests, [link]);
    expect(result.reservations).toHaveLength(200);
    expect(result.reservations.every((r) => r.refusal === null && r.reservedQuantity === 1))
      .toBe(true);

    const acceptedLots = result.reservations.reduce((sum, r) => sum + r.capacityUsed, 0);
    const booked = result.usedByLink.get(link.linkId)!;
    // The old repeatedly-decremented-budget implementation reports
    // 19.999998807907104 rather than 20 here, exceeding the existing epsilon.
    expect(Math.abs(acceptedLots - booked)).toBeLessThanOrEqual(config.numeric.quantityEpsilon!);
    expect(booked).toBe(20);
    expect(result.remainingByLink.get(link.linkId)).toBe(link.seed.baseCapacity - booked);
    expect(booked + result.remainingByLink.get(link.linkId)!).toBe(link.seed.baseCapacity);
    expect(preflight([...requests].reverse(), [link])).toEqual(result);

    // Integral usage is the positive control: it should not be rejected merely
    // because the starting budget is large.
    const integral = preflight(requests.map((r) => ({ ...r, cargoWeightPerUnit: 1 })), [link]);
    expect(integral.reservations.every((r) => r.refusal === null)).toBe(true);
    expect(integral.usedByLink.get(link.linkId)).toBe(200);
    expect(integral.remainingByLink.get(link.linkId)).toBe(99_999_800);
  });

  it("rechecks the minimum lot after conservative cargo resizing (#1302)", () => {
    const epsilon = config.numeric.quantityEpsilon!;
    expect(epsilon).toBe(1e-9);
    const capacity = 9.109292186237873e-8;
    const weight = 91.09292186237872;
    const link = linkWithCapacity(forward, capacity, 1);
    const rounded = capacity / weight;
    expect(rounded).toBeGreaterThan(epsilon);
    expect(rounded * weight).toBeGreaterThan(capacity);
    expect(rounded * (1 - Number.EPSILON)).toBe(epsilon);
    const edge = candidate("edge", link, wood, 2, 1, weight);
    const later = candidate("later", link, iron, 1, capacity / 2, 1);
    const opening = structuredClone({ link, edge, later });

    const refused = preflight([edge], [link]);
    expect(refused.reservations[0]).toMatchObject({
      reservedQuantity: 0, capacityUsed: 0, refusal: "QUANTITY_BELOW_EPSILON",
    });
    expect(refused.usedByLink.get(link.linkId)).toBe(0);
    expect(refused.remainingByLink.get(link.linkId)).toBe(capacity);

    const laterOnly = preflight([later], [link]);
    for (const order of [[edge, later], [later, edge]]) {
      const result = preflight(order, [link]);
      expect(result.reservations).toEqual([
        refused.reservations[0], laterOnly.reservations[0],
      ]);
      expect(result.usedByLink).toEqual(laterOnly.usedByLink);
      expect(result.remainingByLink).toEqual(laterOnly.remainingByLink);
    }
    const direct = preflight([{ ...edge, requestedQuantity: epsilon }], [link]);
    expect(direct.reservations[0]).toMatchObject({
      reservedQuantity: 0, capacityUsed: 0, refusal: "QUANTITY_BELOW_EPSILON",
    });
    const largerLink = linkWithCapacity(forward, 2 * capacity, 1);
    const positive = preflight([edge], [largerLink]);
    expect(positive.reservations[0]).toMatchObject({
      reservedQuantity: 2 * epsilon, refusal: null,
    });
    expect(positive.usedByLink.get(link.linkId)).toBeLessThanOrEqual(2 * capacity);
    expect({ link, edge, later }).toEqual(opening);
  });

  it("rejects combined rounding drift even when both individual errors fit epsilon (#1302)", () => {
    const link = linkWithCapacity(forward, 2 ** 24, 1);
    const prefix = candidate("prefix", link, wood, 3, 2 ** 24 / 3, 1);
    const first = candidate("first", link, iron, 2, 0.1, 1);
    const second = candidate("second", link, iron, 1, 0.3, 1);
    // Exact opening-minus-closing differs from the accepted lots by
    // 1.303851610012785e-9, although both rounded-use error components
    // individually fit the configured 1e-9 tolerance.
    for (const lots of [[prefix, first, second], [second, first, prefix]]) {
      expect(() => preflight(lots, [link])).toThrow(/final cargo-capacity reconciliation/);
    }
    expect(link.seed.baseCapacity).toBe(2 ** 24);
  });

  it("retains tolerated one-tail and exact-quarter cargo controls (#1302)", () => {
    const link = linkWithCapacity(forward, 2 ** 24, 1);
    const prefix = candidate("prefix", link, wood, 3, 2 ** 24 / 3, 1);
    const first = candidate("first", link, iron, 2, 0.1, 1);
    const second = candidate("second", link, iron, 1, 0.3, 1);
    for (const lots of [
      [prefix, first],
      [prefix, { ...first, requestedQuantity: 0.25 }, { ...second, requestedQuantity: 0.25 }],
    ]) {
      const result = preflight(lots, [link]);
      expect(result.reservations.map(r => r.reservedQuantity))
        .toEqual(lots.map(r => r.requestedQuantity));
      expect(result.reservations.every(r => r.refusal === null)).toBe(true);
      expect(result.remainingByLink.get(link.linkId)).toBe(
        link.seed.baseCapacity - result.usedByLink.get(link.linkId)!,
      );
      expect(preflight([...lots].reverse(), [link])).toEqual(result);
    }
  });

  it("rejects exact physical overbooking even below publication epsilon (SLP-1303-01)", () => {
    const cap = 2 ** 24;
    const link = linkWithCapacity(forward, cap, 1);
    const a = candidate("a", link, wood, 2, 0.1, 1);
    const b = candidate("b", link, iron, 1, cap - 0.1, 1);
    // Independent integer witness: scaling each binary64 operand by 2^55
    // is exact for these fixtures. Convert BEFORE adding, not after.
    const scaled = (value: number) => BigInt(value * 2 ** 55);
    const excess = scaled(a.requestedQuantity) + scaled(b.requestedQuantity) - scaled(cap);
    expect(excess).toBe(13421773n);
    expect(Number(excess) / 2 ** 55).toBeLessThan(config.numeric.quantityEpsilon!);
    expect(a.requestedQuantity + b.requestedQuantity).toBe(cap);
    for (const lots of [[a, b], [b, a]]) {
      expect(() => preflight(lots, [link])).toThrow(/exact cargo use exceeds physical capacity/);
    }
    expect(link.seed.baseCapacity).toBe(cap);
  });

  it("accepts exact physical saturation in either input order (SLP-1303-01)", () => {
    const cap = 2 ** 24;
    const link = linkWithCapacity(forward, cap, 1);
    const a = candidate("a", link, wood, 2, 0.25, 1);
    const b = candidate("b", link, iron, 1, cap - 0.25, 1);
    for (const lots of [[a, b], [b, a]]) {
      const result = preflight(lots, [link]);
      expect(result.reservations.map(r => [r.capacityUsed, r.refusal]))
        .toEqual([[0.25, null], [cap - 0.25, null]]);
      const exactAccepted = result.reservations.reduce(
        (sum, r) => sum + BigInt(r.capacityUsed * 4), 0n,
      );
      expect(exactAccepted).toBe(BigInt(cap) * 4n);
      expect(result.usedByLink.get(link.linkId)).toBe(cap);
      expect(result.remainingByLink.get(link.linkId)).toBe(0);
    }
  });

  it("retains the exact accumulated tail after subsequent exact additions (#1302)", () => {
    const link = linkWithCapacity(forward, 1, 1);
    // Exact prefix, then an inexact addition, then TWO exact additions of
    // the rounded projection. Dropping the retained dyad at either would
    // hide a physical overrun of 2^-55.
    const amounts = [0.125, 0.125, 0.1, 0.4, 0.25];
    const lots = amounts.map((amount, i) =>
      candidate(`sticky-${i}`, link, wood, amounts.length - i, amount, 1));
    expect(amounts.reduce((sum, amount) => sum + amount, 0)).toBe(1);
    const exactUnits = amounts.reduce((sum, amount) => sum + BigInt(amount * 2 ** 55), 0n);
    expect(exactUnits - 2n ** 55n).toBe(1n);
    for (const order of [lots, [...lots].reverse()]) {
      expect(() => preflight(order, [link])).toThrow(/exact cargo use exceeds physical capacity/);
    }

    // Same exact prefix and final quantity; all additions are exact.
    const exactLots = lots.map((lot, i) =>
      ({ ...lot, requestedQuantity: [0.125, 0.125, 0.125, 0.375, 0.25][i]! }));
    const result = preflight(exactLots, [link]);
    expect(result.reservations.every(r => r.refusal === null)).toBe(true);
    expect(result.usedByLink.get(link.linkId)).toBe(1);
    expect(result.remainingByLink.get(link.linkId)).toBe(0);
    expect(preflight([...exactLots].reverse(), [link])).toEqual(result);
  });

  it("isolates promoted cargo totals across interleaved directed links (#1302)", () => {
    const a = linkWithCapacity(forward, 1, 1);
    const b = linkWithCapacity(reverse, 1, 1);
    const forwardAmounts = [0.125, 0.125, 0.1, 0.4, 0.25];
    const forwardLots = forwardAmounts.map((amount, i) =>
      candidate(`forward-${i}`, a, wood, 10 - 2 * i, amount, 1));
    const reverseLots = [0.25, 0.5, 0.25].map((amount, i) =>
      candidate(`reverse-${i}`, b, iron, 9 - 2 * i, amount * 2, 0.5));

    const exactUnits = (amounts: readonly number[]) =>
      amounts.reduce((sum, amount) => sum + BigInt(amount * 2 ** 55), 0n);
    const capacityUnits = 2n ** 55n;
    expect(exactUnits(forwardAmounts)).toBe(capacityUnits + 1n);
    expect(forwardAmounts.reduce((sum, amount) => sum + amount, 0)).toBe(1);

    // Keep the promoted prefix, but remove precisely the excess from the
    // last lot. Unlike an all-dyadic control, this must pass after promotion.
    const last = forwardLots[4]!;
    const legalForward = [...forwardLots.slice(0, 4),
      { ...last, requestedQuantity: 0.25 - 2 ** -55 }];
    expect(exactUnits(legalForward.map(lot => lot.requestedQuantity))).toBe(capacityUnits);

    const illegal = [...forwardLots, ...reverseLots];
    const legal = [...legalForward, ...reverseLots];
    const opening = structuredClone({ a, b, illegal, legal });
    let accepted: ReturnType<typeof preflight> | undefined;
    for (const reversed of [false, true]) {
      const links = reversed ? [b, a] : [a, b];
      expect(() => preflight(reversed ? [...illegal].reverse() : illegal, links))
        .toThrow(/exact cargo use exceeds physical capacity/);

      const result = preflight(reversed ? [...legal].reverse() : legal, links);
      expect(result.reservations.map(r => r.planId)).toEqual([
        "forward-0", "reverse-0", "forward-1", "reverse-1",
        "forward-2", "reverse-2", "forward-3", "forward-4",
      ]);
      expect(result.reservations.every(r => r.refusal === null)).toBe(true);
      for (const link of [a, b]) {
        const actualLots = result.reservations.filter(r => r.linkId === link.linkId);
        expect(exactUnits(actualLots.map(r => r.capacityUsed))).toBe(capacityUnits);
        expect(result.usedByLink.get(link.linkId)).toBe(1);
        expect(result.remainingByLink.get(link.linkId)).toBe(0);
      }
      if (accepted !== undefined) expect(result).toEqual(accepted);
      accepted = result;
      expect({ a, b, illegal, legal }).toEqual(opening);
    }
  });

  it("rejects invalid ID/score/quantity/cargo arithmetic and cannot expose a partial plan", () => {
    const good = candidate("ok", forward, wood, 1, 2, 1);
    const bad: TransportCapacityRequest[] = [
      { ...good, planId: " " },
      { ...good, score: Number.NaN },
      { ...good, score: Infinity },
      { ...good, requestedQuantity: 0 },
      { ...good, requestedQuantity: -2 },
      { ...good, requestedQuantity: Number.MAX_VALUE, cargoWeightPerUnit: 2 },
      { ...good, cargoWeightPerUnit: 0 },
      { ...good, cargoWeightPerUnit: Infinity },
      { ...good, requestedQuantity: Number.MIN_VALUE, cargoWeightPerUnit: Number.MIN_VALUE },
      { ...good, fromRegionId: reverse.fromRegionId },
      { ...good, linkId: "link:does-not-exist" as TransportLinkId },
    ];
    for (const [index, value] of bad.entries()) {
      // A duplicate planId would also throw, masking the intended negative
      // controls. Give each malformed candidate a distinct ID except blank ID.
      const invalid = value.planId.trim().length === 0
        ? value
        : { ...value, planId: `invalid-${index}` };
      expect(() => preflight([good, invalid])).toThrow();
    }
    expect(() => preflight([good, { ...good, planId: good.planId }])).toThrow(/planId/);
    expect(() => preflight([good], [linkWithCapacity(forward)], [forward.linkId], new Map()))
      .toThrow(/factor/);
    expect(() => preflight([good], [linkWithCapacity(forward, Number.MAX_VALUE, 1)],
      [forward.linkId], new Map([[forward.linkId, 2]]))).toThrow();
  });
});
