import { describe, expect, it, vi } from "vitest";
import {
  EXACT_ZERO, exactAdd, exactFromNumber, exactNegate, exactSubtract,
} from "../domain/exactStockAmount";
import { preflightExactEndpointChanges } from "./exactEndpointPreflight";

const money = "COHORT:c:1/WALLET/cur:1";
const input = "PU:p:1/INPUT/g:1";
const output = "PU:p:1/OUTPUT/g:1";
const posting = (endpointKey: string, value: number) => ({
  endpointKey, delta: exactFromNumber(value),
});

describe("exact resolved endpoint preflight", () => {
  it("retains 1000 sub-ULP transfers with zero exact residual", () => {
    const initial = exactFromNumber(1e7);
    const small = exactFromNumber(1e-9);
    const total = { coefficient: small.coefficient * 125n, exponent: small.exponent + 3 };
    const recipient = "COHORT:c:2/WALLET/cur:1";
    const openings = new Map([[money, initial], [recipient, EXACT_ZERO]]);
    const legs = Array.from({ length: 1000 }, () => [
      { endpointKey: money, delta: exactNegate(small) },
      { endpointKey: recipient, delta: small },
    ]).flat();
    const result = preflightExactEndpointChanges(openings, legs);
    expect(result).toEqual([
      { endpointKey: money, opening: initial, closing: exactSubtract(initial, total),
        netDelta: exactNegate(total) },
      { endpointKey: recipient, opening: EXACT_ZERO, closing: total, netDelta: total },
    ]);
    const debit = result[0];
    const credit = result[1];
    if (!debit || !credit) throw new Error("Missing paired endpoint changes");
    expect(exactAdd(debit.closing, credit.closing)).toEqual(initial);
    expect(openings.get(money)).toBe(initial);
  });

  it("rejects a masked negative final balance even below epsilon", () => {
    const openings = new Map([[money, exactFromNumber(1e15)]]);
    expect(() => preflightExactEndpointChanges(openings, [
      posting(money, -Number.MIN_VALUE), posting(money, -1e15),
    ])).toThrow(/negative/);
    expect(openings.get(money)).toEqual(exactFromNumber(1e15));
  });

  it("nets atomic aliases before checking final stock, including transient overflow", () => {
    const max = exactFromNumber(Number.MAX_VALUE);
    const openings = new Map([[money, EXACT_ZERO], [input, max]]);
    expect(preflightExactEndpointChanges(openings, [
      posting(money, -1), posting(input, Number.MIN_VALUE),
      posting(money, 1), posting(input, -Number.MIN_VALUE),
    ])).toEqual([
      { endpointKey: money, opening: EXACT_ZERO, closing: EXACT_ZERO, netDelta: EXACT_ZERO },
      { endpointKey: input, opening: max, closing: max, netDelta: EXACT_ZERO },
    ]);
  });

  it("preserves a subnormal residual through a full-range atomic alias cycle", () => {
    const max = exactFromNumber(Number.MAX_VALUE);
    const min = exactFromNumber(Number.MIN_VALUE);
    // Independent integer oracle in units of 2^-1074: MAX_VALUE = (2^53-1)*2^2045.
    const maxLessMin = { coefficient: (((1n << 53n) - 1n) << 2045n) - 1n, exponent: -1074 };
    const legs = [
      posting(output, -Number.MAX_VALUE), posting(input, Number.MAX_VALUE),
      posting(output, -Number.MIN_VALUE), posting(input, Number.MIN_VALUE),
      posting(input, -Number.MAX_VALUE), posting(output, Number.MAX_VALUE),
      posting(input, -Number.MAX_VALUE), posting(output, Number.MAX_VALUE),
    ];
    // The ordered cycle crosses both physical limits before netting to legal
    // endpoints. The solvent ordering has the same legs but never crosses
    // either physical limit, so both orderings must produce identical stocks.
    const solventOrder = [
      ...legs.slice(4, 6), ...legs.slice(0, 2),
      ...legs.slice(6, 8), ...legs.slice(2, 4),
    ];
    for (const ordered of [legs, solventOrder]) {
      const openings = new Map([[input, max], [output, EXACT_ZERO]]);
      const changes = preflightExactEndpointChanges(openings, ordered);
      expect(changes).toHaveLength(2);
      expect(new Map(changes.map(change => [change.endpointKey, change]))).toEqual(new Map([
        [input, { endpointKey: input, opening: max, closing: min,
          netDelta: { coefficient: -maxLessMin.coefficient, exponent: -1074 } }],
        [output, { endpointKey: output, opening: EXACT_ZERO, closing: maxLessMin,
          netDelta: maxLessMin }],
      ]));
      expect([...openings.entries()]).toEqual([[input, max], [output, EXACT_ZERO]]);
    }
  });

  it("does not allow another bucket to mask an overdraft", () => {
    const openings = new Map([[input, EXACT_ZERO], [output, EXACT_ZERO]]);
    expect(() => preflightExactEndpointChanges(openings, [
      posting(input, 1), posting(output, -1),
    ])).toThrow(/negative/);
    expect([...openings.values()]).toEqual([EXACT_ZERO, EXACT_ZERO]);
  });

  it("rejects final overflow even if its Number projection would be finite", () => {
    const openings = new Map([[money, exactFromNumber(Number.MAX_VALUE)]]);
    expect(() => preflightExactEndpointChanges(openings, [
      posting(money, Number.MIN_VALUE),
    ])).toThrow(/storage range/);
  });

  it("rejects missing endpoint, malformed leg and invalid opening without partial writes", () => {
    const openings = new Map([[money, exactFromNumber(1)]]);
    const good = posting(money, 1);
    expect(() => preflightExactEndpointChanges(openings, [good, posting(input, 0)]))
      .toThrow(/Unknown/);
    expect(() => preflightExactEndpointChanges(openings, [good, posting(" ", 0)]))
      .toThrow(/Missing/);
    expect(() => preflightExactEndpointChanges(openings, [good,
      { endpointKey: money, delta: { coefficient: 2n, exponent: 0 } },
    ])).toThrow(/normalized/);
    expect(() => preflightExactEndpointChanges(
      new Map([[money, exactFromNumber(-1)]]), [good],
    )).toThrow(/negative/);
    expect(openings.get(money)).toEqual(exactFromNumber(1));
  });

  it("reads each touched opening once and returns frozen independent values", () => {
    const mutable = { coefficient: 1n, exponent: 0 };
    const openings = new Map([[money, mutable], [input, EXACT_ZERO], [output, EXACT_ZERO]]);
    const get = vi.spyOn(openings, "get");
    const result = preflightExactEndpointChanges(openings, [
      posting(input, Number.MIN_VALUE), posting(money, 1), posting(money, -1),
    ]);
    expect(get.mock.calls).toEqual([[input], [money]]);
    mutable.coefficient = 3n;
    expect(result).toEqual([
      { endpointKey: input, opening: EXACT_ZERO, closing: exactFromNumber(Number.MIN_VALUE),
        netDelta: exactFromNumber(Number.MIN_VALUE) },
      { endpointKey: money, opening: exactFromNumber(1), closing: exactFromNumber(1),
        netDelta: EXACT_ZERO },
    ]);
    expect(Object.isFrozen(result)).toBe(true);
    for (const change of result) {
      expect(Object.isFrozen(change)).toBe(true);
      expect(Object.isFrozen(change.opening)).toBe(true);
      expect(Object.isFrozen(change.closing)).toBe(true);
      expect(Object.isFrozen(change.netDelta)).toBe(true);
    }
  });
});
