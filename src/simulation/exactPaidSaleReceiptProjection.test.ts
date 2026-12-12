import { describe, expect, it } from "vitest";
import type { StateId, ProductionUnitId, CurrencyId, GoodId, RegionId } from "../domain/id";
import { exactFromNumber, exactSubtract, exactNegate } from "../domain/exactStockAmount";
import type { TransactionId, TransactionBundleId } from "./tickOrchestrator";
import { projectExactPaidSaleReceipts } from "./exactPaidSaleReceiptProjection";

const buyer = Object.freeze({ type: "STATE" as const, stateId: "s:1" as StateId });
const seller = Object.freeze({ type: "PRODUCTION_UNIT" as const, productionUnitId: "pu:1" as ProductionUnitId });
const currency = "cur:1" as CurrencyId;
const good = "good:1" as GoodId;
const region = "r:1" as RegionId;
const saleId = "tx:1:8:market-sale:0" as TransactionId;
const taxId = "tx:1:8:consumption-tax:1" as TransactionId;
const bundleId = "tb:fixture" as TransactionBundleId;

function fixture(gross = 10, tax = 3) {
  const g = exactFromNumber(gross);
  const t = exactFromNumber(tax);
  const quantity = exactFromNumber(0.1);
  type Leg = Parameters<typeof projectExactPaidSaleReceipts>[0][number];
  const legs: Leg[] = [
    { kind: "MONEY", owner: buyer, bucket: "TREASURY", currencyId: currency, delta: exactNegate(g) },
    { kind: "MONEY", owner: seller, bucket: "WALLET", currencyId: currency, delta: exactSubtract(g, t) },
  ];
  if (tax > 0) legs.push({ kind: "MONEY", owner: buyer, bucket: "TREASURY", currencyId: currency, delta: t });
  legs.push({ kind: "GOOD", owner: seller, bucket: "OUTPUT", goodId: good, delta: exactNegate(quantity) },
    { kind: "GOOD", owner: buyer, bucket: "GENERAL", goodId: good, delta: quantity });
  return {
    legs: Object.freeze(legs.map(l => Object.freeze(l))),
    metadata: Object.freeze({
      buyer, seller, buyerInventoryBucket: "GENERAL" as const, sellerInventoryBucket: "OUTPUT" as const,
      marketCurrencyId: currency, goodId: good, regionId: region, destinationStateId: buyer.stateId,
      sellerNetUnitPrice: 99, quantity: 123, consumptionTaxAmount: 456,
    }),
    ids: Object.freeze({ bundleId, marketSaleTransactionId: saleId, consumptionTaxTransactionId: tax > 0 ? taxId : null }),
  };
}

describe("exact paid-sale legacy receipt projection", () => {
  it("uses only staged amounts, preserves causal fields and buyer/treasury alias", () => {
    const { legs, metadata, ids } = fixture();
    const records = projectExactPaidSaleReceipts(legs, metadata, ids, 1, 8);
    expect(records).toEqual([
      { tick: 1, phase: 8, type: "MARKET_SALE", transactionId: saleId, bundleId,
        source: buyer, destination: seller, goodId: good, quantity: 0.1, currencyId: currency,
        unitPrice: 99, moneyAmount: 7, amount: 7, sourceRegionId: region, destinationRegionId: region },
      { tick: 1, phase: 8, type: "CONSUMPTION_TAX", transactionId: taxId, bundleId,
        originatingTransactionId: saleId, source: buyer, destination: buyer, currencyId: currency,
        taxAmount: 3, moneyAmount: 3, amount: 3 },
    ]);
    expect(Object.isFrozen(records)).toBe(true);
    for (const record of records) {
      expect(Object.isFrozen(record)).toBe(true);
      expect(Object.isFrozen(record.source)).toBe(true);
      expect(Object.isFrozen(record.destination)).toBe(true);
    }
    expect(projectExactPaidSaleReceipts(legs, metadata, ids, 1, 8)).toEqual(records);
  });

  it("keeps sub-ULP tax separately visible without reconstructing the rounded net", () => {
    const { legs, metadata, ids } = fixture(1e15, 0.0625);
    expect(legs[1]?.delta).toEqual({ coefficient: 15999999999999999n, exponent: -4 });
    const records = projectExactPaidSaleReceipts(legs, metadata, ids, 1, 8);
    expect(records[0]?.moneyAmount).toBe(1e15); // Number view, not exact authority
    expect(records[1]?.taxAmount).toBe(0.0625);
    expect(legs[1]?.delta).toEqual({ coefficient: 15999999999999999n, exponent: -4 });
  });

  it("projects zero tax as one receipt and full tax as zero seller net", () => {
    const zero = fixture(10, 0);
    expect(projectExactPaidSaleReceipts(zero.legs, zero.metadata, zero.ids, 1, 8)).toHaveLength(1);
    const full = fixture(10, 10);
    const records = projectExactPaidSaleReceipts(full.legs, full.metadata, full.ids, 1, 8);
    expect(records[0]?.amount).toBe(0);
    expect(records[1]?.amount).toBe(10);
  });

  it("refuses forged rounded net, quantity, ownership, beneficiary and receipt identities", () => {
    const { legs, metadata, ids } = fixture(1e15, 0.0625);
    const badNet = legs.map((leg, i) => i === 1 ? { ...leg, delta: exactFromNumber(1e15) } : leg);
    const badQuantity = legs.map((leg, i) => i === 4 ? { ...leg, delta: exactFromNumber(0.2) } : leg);
    expect(() => projectExactPaidSaleReceipts(badNet, metadata, ids, 1, 8)).toThrow(/split/);
    expect(() => projectExactPaidSaleReceipts(badQuantity, metadata, ids, 1, 8)).toThrow(/split/);
    expect(() => projectExactPaidSaleReceipts(legs, { ...metadata, sellerInventoryBucket: "INPUT" }, ids, 1, 8)).toThrow(/endpoint/);
    expect(() => projectExactPaidSaleReceipts(legs, { ...metadata, destinationStateId: "s:2" as StateId }, ids, 1, 8)).toThrow(/endpoint/);
    expect(() => projectExactPaidSaleReceipts(legs, { ...metadata, marketCurrencyId: "cur:2" as CurrencyId }, ids, 1, 8)).toThrow(/endpoint/);
    expect(() => projectExactPaidSaleReceipts(legs, metadata, { ...ids, consumptionTaxTransactionId: null }, 1, 8)).toThrow(/identity/);
    expect(() => projectExactPaidSaleReceipts(legs, metadata, { ...ids, consumptionTaxTransactionId: saleId }, 1, 8)).toThrow(/identity/);
    expect(() => projectExactPaidSaleReceipts(legs, metadata, ids, 1, 16)).toThrow(/causal/);
    expect(projectExactPaidSaleReceipts(legs, metadata, ids, 1, 8)).toHaveLength(2);
  });

  it("attributes a distinct beneficiary treasury without changing the sale source or linkage", () => {
    const { legs, metadata, ids } = fixture();
    const beneficiary = Object.freeze({ type: "STATE" as const, stateId: "s:2" as StateId });
    const distinctLegs = Object.freeze(legs.map((leg, i) =>
      i === 2 ? Object.freeze({ ...leg, owner: beneficiary }) : leg));
    const distinctMetadata = Object.freeze({ ...metadata, destinationStateId: beneficiary.stateId });
    const records = projectExactPaidSaleReceipts(distinctLegs, distinctMetadata, ids, 1, 8);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ transactionId: saleId, bundleId, source: buyer, destination: seller });
    expect(records[1]).toMatchObject({
      type: "CONSUMPTION_TAX", transactionId: taxId, bundleId,
      originatingTransactionId: saleId, source: buyer, destination: beneficiary,
      currencyId: currency, taxAmount: 3, amount: 3,
    });
    expect(records[1]?.destination).not.toEqual(buyer);
    expect(projectExactPaidSaleReceipts(distinctLegs, distinctMetadata, ids, 1, 8)).toEqual(records);
  });

  it("refuses independent goods identity and money bucket corruption without changing a valid retry", () => {
    const { legs, metadata, ids } = fixture();
    const expected = projectExactPaidSaleReceipts(legs, metadata, ids, 1, 8);
    const wrongGood = legs.map(leg => leg.kind === "GOOD" && leg.bucket === "OUTPUT"
      ? { ...leg, goodId: "good:2" as GoodId } : leg);
    const wrongBucket = legs.map(leg => leg.kind === "MONEY" && leg.bucket === "WALLET"
      ? { ...leg, bucket: "TREASURY" as const } : leg);
    expect(() => projectExactPaidSaleReceipts(wrongGood, metadata, ids, 1, 8)).toThrow(/endpoint/);
    expect(projectExactPaidSaleReceipts(legs, metadata, ids, 1, 8)).toEqual(expected);
    expect(() => projectExactPaidSaleReceipts(wrongBucket, metadata, ids, 1, 8)).toThrow(/endpoint/);
    expect(projectExactPaidSaleReceipts(legs, metadata, ids, 1, 8)).toEqual(expected);
  });
});
