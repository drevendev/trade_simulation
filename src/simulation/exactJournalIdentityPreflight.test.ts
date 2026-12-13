import { describe, expect, it } from "vitest";
import {
  createTransactionBundleId,
  createTransactionId,
  type EconomicTransaction,
  type TransactionId,
} from "./tickOrchestrator";
import {
  assertNewPaidSaleJournalIdentities,
  type PaidSaleJournalIdentity,
} from "./exactJournalIdentityPreflight";

const tx = (id: string) => createTransactionId(`tx:${id}`);
const bundle = (id: string) => createTransactionBundleId(`tb:${id}`);

function reservation(id: string, ordinal: number, taxed = true): PaidSaleJournalIdentity {
  return Object.freeze({
    bundleId: bundle(id),
    marketSaleTransactionId: tx(`5:8:market-sale:${ordinal}`),
    consumptionTaxTransactionId: taxed ? tx(`5:8:consumption-tax:${ordinal + 1}`) : null,
  });
}

function receipts(identity: PaidSaleJournalIdentity): readonly EconomicTransaction[] {
  const sale: EconomicTransaction = Object.freeze({
    tick: 5, phase: 8, type: "MARKET_SALE", amount: 10,
    transactionId: identity.marketSaleTransactionId, bundleId: identity.bundleId,
  });
  const taxId = identity.consumptionTaxTransactionId;
  if (taxId === null) return Object.freeze([sale]);
  return Object.freeze([sale, Object.freeze({
    tick: 5, phase: 8, type: "CONSUMPTION_TAX", amount: 1,
    transactionId: taxId, bundleId: identity.bundleId,
    originatingTransactionId: sale.transactionId,
  })]);
}

describe("exact paid-sale journal identity preflight", () => {
  it("allows unique taxed and untaxed batches and existing paired receipts", () => {
    const proposed = Object.freeze([reservation("new-a", 3), reservation("new-b", 5, false)]);
    expect(() => assertNewPaidSaleJournalIdentities([], proposed)).not.toThrow();
    const existing = receipts(reservation("old", 0));
    const unbundled: EconomicTransaction = {
      tick: 5, phase: 5, type: "WAGE", amount: 1, transactionId: tx("5:5:wage:2"),
    };
    expect(() => assertNewPaidSaleJournalIdentities([...existing, unbundled], proposed)).not.toThrow();
  });

  it("rejects bundle reuse even when all proposed transaction IDs are new", () => {
    const existing = receipts(reservation("old", 0));
    expect(() => assertNewPaidSaleJournalIdentities(existing, [reservation("old", 9)]))
      .toThrow(/Reused paid-sale bundle ID/);
  });

  it("rejects transaction collisions independently of bundle identity, including tax", () => {
    const old = reservation("old", 0);
    const existing = receipts(old);
    expect(() => assertNewPaidSaleJournalIdentities(existing, [reservation("new", 0, false)]))
      .toThrow(/Duplicate journal transaction ID/);
    const taxOnlyCollision = { ...reservation("new", 9), consumptionTaxTransactionId: old.consumptionTaxTransactionId };
    expect(() => assertNewPaidSaleJournalIdentities(existing, [taxOnlyCollision]))
      .toThrow(/Duplicate journal transaction ID/);
  });

  it("rejects duplicate proposed bundles, transaction IDs and same-ID sale/tax", () => {
    const first = reservation("a", 0);
    expect(() => assertNewPaidSaleJournalIdentities([], [first, reservation("a", 3)]))
      .toThrow(/Reused paid-sale bundle ID/);
    expect(() => assertNewPaidSaleJournalIdentities([], [first, reservation("b", 0)]))
      .toThrow(/Duplicate journal transaction ID/);
    expect(() => assertNewPaidSaleJournalIdentities([], [
      { ...first, consumptionTaxTransactionId: first.marketSaleTransactionId },
    ])).toThrow(/Duplicate journal transaction ID/);
    expect(() => assertNewPaidSaleJournalIdentities([], [
      first, { ...reservation("b", 9), marketSaleTransactionId: tx("5:8:consumption-tax:1") },
    ])).toThrow(/Duplicate journal transaction ID/);
  });

  it("fails closed on a duplicate transaction ID already in the journal", () => {
    const old = receipts(reservation("old", 0));
    expect(() => assertNewPaidSaleJournalIdentities([...old, ...old], [reservation("new", 9)]))
      .toThrow(/Duplicate journal transaction ID/);
  });

  it("rejects malformed identities rather than trusting branded strings", () => {
    const valid = reservation("new", 9);
    expect(() => assertNewPaidSaleJournalIdentities([], [
      { ...valid, bundleId: bundle(" ") },
    ])).toThrow(/Invalid journal identity/);
    expect(() => assertNewPaidSaleJournalIdentities([], [
      { ...valid, marketSaleTransactionId: "wrong" as TransactionId },
    ])).toThrow(/Invalid journal identity/);
    expect(() => assertNewPaidSaleJournalIdentities([], [
      { ...valid, consumptionTaxTransactionId: tx("") },
    ])).toThrow(/Invalid journal identity/);
    const malformed: EconomicTransaction = {
      tick: 5, phase: 8, type: "MARKET_SALE", amount: 1, transactionId: tx(" "),
    };
    expect(() => assertNewPaidSaleJournalIdentities([malformed], [valid]))
      .toThrow(/Invalid journal identity/);
  });

  it("registers unbundled transaction IDs before any proposed sale or tax", () => {
    const wage: EconomicTransaction = Object.freeze({
      tick: 5, phase: 5, type: "WAGE", amount: 1, transactionId: tx("5:5:wage:2"),
    });
    const journal = Object.freeze([wage]);
    const valid = reservation("new", 9);
    const saleCollision = Object.freeze({ ...valid, marketSaleTransactionId: wage.transactionId });
    const taxCollision = Object.freeze({ ...valid, consumptionTaxTransactionId: wage.transactionId });
    const duplicateJournal = Object.freeze([wage, wage]);
    const before = JSON.stringify({ journal, duplicateJournal, valid, saleCollision, taxCollision });

    expect(() => assertNewPaidSaleJournalIdentities(journal, [saleCollision]))
      .toThrow(/Duplicate journal transaction ID/);
    expect(() => assertNewPaidSaleJournalIdentities(journal, [taxCollision]))
      .toThrow(/Duplicate journal transaction ID/);
    expect(() => assertNewPaidSaleJournalIdentities(duplicateJournal, []))
      .toThrow(/Duplicate journal transaction ID/);
    expect(() => assertNewPaidSaleJournalIdentities(journal, [valid])).not.toThrow();
    expect(JSON.stringify({ journal, duplicateJournal, valid, saleCollision, taxCollision })).toBe(before);
  });

  it("validates existing bundle identity even without any proposed reservations", () => {
    const valid = reservation("new", 9);
    const existing = receipts(reservation("old", 0));
    const malformed = Object.freeze({ ...existing[0]!, bundleId: bundle(" ") });
    const invalidJournal = Object.freeze([malformed]);
    const before = JSON.stringify({ invalidJournal, valid });

    expect(() => assertNewPaidSaleJournalIdentities(invalidJournal, []))
      .toThrow(/Invalid journal identity/);
    expect(() => assertNewPaidSaleJournalIdentities(invalidJournal, [valid]))
      .toThrow(/Invalid journal identity/);
    expect(() => assertNewPaidSaleJournalIdentities(existing, [])).not.toThrow();
    expect(() => assertNewPaidSaleJournalIdentities(existing, [valid])).not.toThrow();
    expect(JSON.stringify({ invalidJournal, valid })).toBe(before);
  });

  it("does not mutate the existing journal or consume reservations on late refusal", () => {
    const existing = receipts(reservation("old", 0));
    const valid = reservation("new", 3);
    const invalid = reservation("old", 9);
    const proposals = Object.freeze([valid, invalid]);
    const before = JSON.stringify({ existing, proposals });
    expect(() => assertNewPaidSaleJournalIdentities(existing, proposals)).toThrow(/Reused/);
    expect(JSON.stringify({ existing, proposals })).toBe(before);
    expect(() => assertNewPaidSaleJournalIdentities(existing, [valid])).not.toThrow();
    expect(() => assertNewPaidSaleJournalIdentities(existing, [valid])).not.toThrow();
    expect(JSON.stringify({ existing, proposals })).toBe(before);
  });
});
