/**
 * Pure amount construction for a paid sale (HANDOFF-REPAIR-M4-009 §4).
 * Not a settlement, beneficiary authorization, or WorldState mutation API.
 * Gross and tax are already computed by the existing economic formulas.
 */
import {
  EXACT_ZERO, exactCompare, exactFromNumber, exactSubtract,
  type ExactStockAmount,
} from "../domain/exactStockAmount";

export interface ExactPaidSaleAmounts {
  readonly gross: ExactStockAmount;
  readonly collectedTax: ExactStockAmount;
  readonly sellerNet: ExactStockAmount;
  readonly quantity: ExactStockAmount;
}

/** Decode the three nominal binary64 amounts once; never round seller net. */
export function splitExactPaidSale(
  gross: number,
  collectedTax: number,
  quantity: number,
): ExactPaidSaleAmounts {
  const exactGross = exactFromNumber(gross);
  const exactTax = exactFromNumber(collectedTax);
  const exactQuantity = exactFromNumber(quantity);
  if (exactCompare(exactGross, EXACT_ZERO) <= 0 ||
      exactCompare(exactQuantity, EXACT_ZERO) <= 0) {
    throw new Error("exact paid sale requires positive gross and quantity");
  }
  if (exactCompare(exactTax, EXACT_ZERO) < 0 ||
      exactCompare(exactTax, exactGross) > 0) {
    throw new Error("exact paid sale tax must be between zero and gross");
  }
  return Object.freeze({
    gross: exactGross,
    collectedTax: exactTax,
    sellerNet: exactSubtract(exactGross, exactTax),
    quantity: exactQuantity,
  });
}
