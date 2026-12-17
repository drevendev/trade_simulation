import type {
  EconomicTransaction,
  TransactionBundleId,
  TransactionId,
} from "./tickOrchestrator";

/** Identity-only view of the existing canonical journal, not a second ledger. */
type JournalIdentity = Pick<EconomicTransaction, "transactionId" | "bundleId">;

/** Structural subset of a reserved local market settlement identity. */
export interface PaidSaleJournalIdentity {
  readonly bundleId: TransactionBundleId;
  readonly marketSaleTransactionId: TransactionId;
  readonly consumptionTaxTransactionId: TransactionId | null;
}

function assertIdentity(value: unknown, prefix: "tx:" | "tb:"): void {
  if (typeof value !== "string" ||
      !value.startsWith(prefix) ||
      value.slice(prefix.length).trim() === "") {
    throw new Error(`Invalid journal identity (expected ${prefix})`);
  }
}

function addTransactionId(seen: Set<TransactionId>, id: TransactionId): void {
  assertIdentity(id, "tx:");
  if (seen.has(id)) throw new Error(`Duplicate journal transaction ID: ${id}`);
  seen.add(id);
}

/**
 * HANDOFF-REPAIR-M4-009 §5: preflight identity collisions before publishing
 * any local paid-sale batch. Scan the current journal once for the whole
 * proposed batch, using only private, short-lived identity sets.
 *
 * Existing transactions can share a bundle (e.g. sale and tax); a newly
 * reserved bundle must be absent from the current journal and earlier
 * proposals. Every transaction ID must be globally unique in this journal.
 * This does not verify reservation arithmetic, receipt contents or stock
 * deltas. The eventual atomic publisher must use the same journal snapshot.
 */
export function assertNewPaidSaleJournalIdentities(
  journal: readonly JournalIdentity[],
  proposals: readonly PaidSaleJournalIdentity[],
): void {
  const transactionIds = new Set<TransactionId>();
  const bundleIds = new Set<TransactionBundleId>();

  for (const entry of journal) {
    addTransactionId(transactionIds, entry.transactionId);
    if (entry.bundleId !== undefined) {
      assertIdentity(entry.bundleId, "tb:");
      bundleIds.add(entry.bundleId);
    }
  }

  for (const proposal of proposals) {
    assertIdentity(proposal.bundleId, "tb:");
    if (bundleIds.has(proposal.bundleId)) {
      throw new Error(`Reused paid-sale bundle ID: ${proposal.bundleId}`);
    }
    bundleIds.add(proposal.bundleId);
    addTransactionId(transactionIds, proposal.marketSaleTransactionId);
    if (proposal.consumptionTaxTransactionId !== null) {
      addTransactionId(transactionIds, proposal.consumptionTaxTransactionId);
    }
  }
}
