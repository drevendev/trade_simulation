import { describe, expect, it } from "vitest";
import type { ExactStockAmount } from "../domain/exactStockAmount";
import { splitExactPaidSale } from "./exactPaidSaleAmounts";

// Independent integer oracle in units of 2^-1074, from the raw IEEE bits.
function scaledNumber(value: number): bigint {
  const bytes = new DataView(new ArrayBuffer(8));
  bytes.setFloat64(0, value);
  const raw = bytes.getBigUint64(0);
  const exponent = Number((raw >> 52n) & 2047n);
  const significand = (raw & ((1n << 52n) - 1n)) + (exponent ? 1n << 52n : 0n);
  return (raw >> 63n ? -significand : significand) << BigInt(exponent ? exponent - 1 : 0);
}

function scaled(amount: ExactStockAmount): bigint {
  return amount.coefficient << BigInt(amount.exponent + 1074);
}

function assertSplit(gross: number, tax: number, quantity: number) {
  const result = splitExactPaidSale(gross, tax, quantity);
  expect(scaled(result.gross)).toBe(scaledNumber(gross));
  expect(scaled(result.collectedTax)).toBe(scaledNumber(tax));
  expect(scaled(result.quantity)).toBe(scaledNumber(quantity));
  expect(scaled(result.sellerNet)).toBe(scaledNumber(gross) - scaledNumber(tax));
  expect(scaled(result.sellerNet) + scaled(result.collectedTax)).toBe(scaled(result.gross));
  expect(Object.isFrozen(result)).toBe(true);
}

describe("exact paid sale amount construction (#1326)", () => {
  it("preserves ordinary decimals, sub-ULP tax, and extreme finite amounts", () => {
    const cases: [number, number, number][] = [
      [0.3, 0.1, 0.2], [1e15, 0.0625, 0.1],
      [0.1, Number.MIN_VALUE, Number.MIN_VALUE],
      [Number.MAX_VALUE, Number.MIN_VALUE, Number.MAX_VALUE],
      [1, 1, 1], [1, -0, 1], [Number.MIN_VALUE, Number.MIN_VALUE, Number.MIN_VALUE],
      [1, 0.01, 0.3],
    ];
    for (const [gross, tax, quantity] of cases) assertSplit(gross, tax, quantity);
    // Negative control: independent rounded seller net loses the collected tax.
    expect(1e15 - 0.0625).toBe(1e15);
    expect(scaled(splitExactPaidSale(1e15, 0.0625, 1).sellerNet))
      .not.toBe(scaledNumber(1e15 - 0.0625));
  });

  it("conserves all finite power-of-two gross amounts across the binary64 exponent range", () => {
    for (let exponent = -1074; exponent <= 1023; exponent++) {
      const gross = 2 ** exponent;
      assertSplit(gross, gross / 2, 1);
      assertSplit(gross, gross, 1);
      assertSplit(gross, Number.MIN_VALUE, 1);
    }
  });

  it("refuses invalid nominal values and an excessive tax", () => {
    const cases: [number, number, number][] = [
      [0, 0, 1], [-1, 0, 1], [1, -0.01, 1], [1, 1.01, 1],
      [1, 0, 0], [1, 0, -1], [NaN, 0, 1], [1, Infinity, 1],
      [1, 0, NaN], [Infinity, 0, 1], [1, -Infinity, 1], [1, 0, Infinity],
      [1, 0, undefined as unknown as number],
    ];
    for (const [gross, tax, quantity] of cases) {
      expect(() => splitExactPaidSale(gross, tax, quantity)).toThrow();
    }
  });
});
