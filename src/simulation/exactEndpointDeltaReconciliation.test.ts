import { describe, expect, it } from "vitest";
import { exactFromNumber, exactAdd, exactSubtract, EXACT_ZERO } from "../domain/exactStockAmount";
import { assertExactEndpointDeltaReconciliation as audit, type ExactEndpointAuditLeg } from "./exactEndpointDeltaReconciliation";

const buyer = '["MONEY","buyer","WALLET","CUR"]';
const seller = '["MONEY","seller","WALLET","CUR"]';
const input = '["GOOD","buyer","INPUT","grain"]';
const output = '["GOOD","seller","OUTPUT","grain"]';
const other = '["GOOD","buyer","INVESTMENT","grain"]';
const n = exactFromNumber;
const leg = (endpointKey: string, value: number): ExactEndpointAuditLeg =>
  Object.freeze({ endpointKey, delta: n(value) });

describe("exact endpoint delta reconciliation", () => {
  const opening = new Map([
    [buyer, n(1e15)], [seller, n(1e15)],
    [input, EXACT_ZERO], [output, n(1)], [other, EXACT_ZERO],
  ]);
  const closing = new Map([
    [buyer, exactSubtract(n(1e15), n(0.0625))],
    [seller, exactAdd(n(1e15), n(0.0625))],
    [input, n(0.1)], [output, exactSubtract(n(1), n(0.1))],
    [other, EXACT_ZERO],
  ]);
  const legs = Object.freeze([
    leg(buyer, -0.0625), leg(seller, 0.0625),
    leg(input, 0.1), leg(output, -0.1),
  ]);

  it("accepts independent exact decimal and sub-ULP changes, regardless of iteration order", () => {
    expect(() => audit(opening, closing, legs)).not.toThrow();
    expect(() => audit(opening, new Map([...closing].reverse()), [...legs].reverse())).not.toThrow();
  });

  it("refuses either absorbed money delta and permits valid retry", () => {
    for (const key of [buyer, seller]) {
      const bad = new Map(closing).set(key, n(1e15));
      expect(() => audit(opening, bad, legs)).toThrow("Exact endpoint delta mismatch: " + key);
      expect(() => audit(opening, closing, legs)).not.toThrow();
    }
  });

  it("refuses balanced goods moved into a wrong bucket and unjournaled changes", () => {
    const wrongBucket = new Map(closing).set(input, EXACT_ZERO).set(other, n(0.1));
    expect(() => audit(opening, wrongBucket, legs)).toThrow(/delta mismatch/);
    const hidden = new Map(closing)
      .set(output, exactSubtract(closing.get(output)!, n(0.25)))
      .set(other, n(0.25));
    expect(() => audit(opening, hidden, legs)).toThrow(/delta mismatch/);
    expect(() => audit(opening, closing, legs.slice(0, 2))).toThrow(/delta mismatch/);
  });

  it("accepts repeated alias netting and explicit zero legs", () => {
    const stock = new Map([[buyer, EXACT_ZERO], [other, EXACT_ZERO]]);
    const alias = [leg(buyer, -1), leg(buyer, 1), leg(other, 0)];
    expect(() => audit(stock, stock, alias)).not.toThrow();
    expect(() => audit(stock, stock, alias.slice(0, 1))).toThrow(/delta mismatch/);
  });

  it("refuses changed endpoint universes, even if stocks are zero", () => {
    const missing = new Map(closing);
    missing.delete(other);
    expect(() => audit(opening, missing, legs)).toThrow(/universe/);
    expect(() => audit(opening, new Map(closing).set("extra", EXACT_ZERO), legs)).toThrow(/universe/);
    expect(() => audit(opening, missing.set("extra", EXACT_ZERO), legs)).toThrow(/Missing/);
    expect(() => audit(opening, closing, [...legs, leg("extra", 0)])).toThrow(/Unknown/);
  });

  it("rejects malformed or negative stocks on untouched endpoints and malformed legs", () => {
    const malformed = { coefficient: 2n, exponent: 0 };
    for (const bad of [n(-1), malformed]) {
      expect(() => audit(new Map(opening).set(other, bad), closing, legs)).toThrow();
      expect(() => audit(opening, new Map(closing).set(other, bad), legs)).toThrow();
    }
    expect(() => audit(opening, closing, [...legs, { endpointKey: other, delta: malformed }])).toThrow();
    expect(() => audit(opening, closing, [...legs, leg(" ", 0)])).toThrow(/Missing/);
    const badKey = new Map([[" ", EXACT_ZERO]]);
    expect(() => audit(badKey, badKey, [])).toThrow(/Missing/);
  });

  it("rejects individually out-of-range cancelling legs even when observed net is zero", () => {
    const stock = new Map([[buyer, EXACT_ZERO]]);
    const huge = { coefficient: 1n, exponent: 1024 };
    const negativeHuge = { coefficient: -1n, exponent: 1024 };
    const positive = { endpointKey: buyer, delta: huge };
    const negative = { endpointKey: buyer, delta: negativeHuge };
    for (const invalid of [[positive, negative], [negative, positive]]) {
      expect(() => audit(stock, stock, invalid)).toThrow(/outside the finite binary64 storage range/);
    }
    expect(() => audit(stock, stock, [leg(buyer, 1), leg(buyer, -1)])).not.toThrow();
  });

  it("rejects unchanged out-of-range and negative physical stocks with no legs", () => {
    const oversized = new Map([[buyer, { coefficient: 1n, exponent: 1024 }]]);
    const negative = new Map([[buyer, n(-1)]]);
    expect(() => audit(oversized, oversized, [])).toThrow(/outside the finite binary64 storage range/);
    expect(() => audit(negative, negative, [])).toThrow(/cannot be negative/);
    const valid = new Map([[buyer, n(Number.MAX_VALUE)]]);
    expect(() => audit(valid, valid, [])).not.toThrow();
  });

  it("accepts finite legs with an oversized intermediate net in every distinct ordering", () => {
    const max = Number.MAX_VALUE;
    const before = new Map([[buyer, EXACT_ZERO]]);
    const after = new Map([[buyer, n(max)]]);
    for (const values of [[max, max, -max], [max, -max, max], [-max, max, max]]) {
      expect(() => audit(before, after, values.map(value => leg(buyer, value)))).not.toThrow();
    }
    expect(() => audit(before, after, [leg(buyer, max), leg(buyer, max)])).toThrow(/delta mismatch/);
  });

  it("does not mutate snapshots or legs on a late refusal or successful retry", () => {
    const before = [...opening];
    const after = [...closing];
    const posted = legs.map(x => ({ ...x }));
    const wrong = new Map(closing).set(other, n(1));
    const wrongBefore = [...wrong];
    expect(() => audit(opening, wrong, legs)).toThrow(/delta mismatch/);
    expect(() => audit(opening, closing, legs)).not.toThrow();
    expect([...opening]).toEqual(before);
    expect([...closing]).toEqual(after);
    expect([...wrong]).toEqual(wrongBefore);
    expect(legs).toEqual(posted);
  });

  it("rejects a negative opening or closing stock even when its signed delta reconciles exactly", () => {
    const zero = new Map([[buyer, EXACT_ZERO]]);
    const negative = new Map([[buyer, n(-1)]]);
    expect(() => audit(negative, zero, [leg(buyer, 1)])).toThrow(/cannot be negative/);
    expect(() => audit(zero, negative, [leg(buyer, -1)])).toThrow(/cannot be negative/);
    expect(() => audit(zero, new Map([[buyer, n(1)]]), [leg(buyer, 1)])).not.toThrow();
  });

  it("rejects an oversized opening or closing stock even when its signed delta reconciles exactly", () => {
    const max = n(Number.MAX_VALUE);
    const valid = new Map([[buyer, max]]);
    const oversized = new Map([[buyer, exactAdd(max, n(Number.MIN_VALUE))]]);
    expect(() => audit(oversized, valid, [leg(buyer, -Number.MIN_VALUE)])).toThrow(/outside the finite binary64 storage range/);
    expect(() => audit(valid, oversized, [leg(buyer, Number.MIN_VALUE)])).toThrow(/outside the finite binary64 storage range/);
    const below = new Map([[buyer, exactSubtract(max, n(Number.MIN_VALUE))]]);
    expect(() => audit(below, valid, [leg(buyer, Number.MIN_VALUE)])).not.toThrow();
  });
});
