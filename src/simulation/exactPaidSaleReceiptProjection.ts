/**
 * HANDOFF-REPAIR-M4-009 §§3–5: the legacy EconomicTransaction Number view
 * of an already staged exact local paid-sale posting set. This is not a
 * persistent exact receipt or authorization to mutate stocks or consume IDs.
 */
import type { ActorRef } from "../domain/genesisLedger";
import { actorRefKey } from "../domain/genesisLedger";
import type { CurrencyId, GoodId } from "../domain/id";
import {
  EXACT_ZERO, exactAdd, exactCompare, exactNegate,
  assertPhysicalExactStock, projectExactToNumber, type ExactStockAmount,
} from "../domain/exactStockAmount";
import type { MarketAllocation } from "./marketClearing";
import type { EconomicTransaction, TransactionId, TransactionBundleId } from "./tickOrchestrator";

type SaleActor = Extract<ActorRef, { type: "STATE" | "COHORT" | "PRODUCTION_UNIT" }>;
type Bucket = MarketAllocation["buyerInventoryBucket"];
// Structural boundary until the independently reviewed posting/identity seams land.
type Leg =
  | { readonly kind: "MONEY"; readonly owner: SaleActor; readonly bucket: "WALLET" | "TREASURY";
      readonly currencyId: CurrencyId; readonly delta: ExactStockAmount }
  | { readonly kind: "GOOD"; readonly owner: SaleActor; readonly bucket: Bucket;
      readonly goodId: GoodId; readonly delta: ExactStockAmount };
type SaleMetadata = Pick<MarketAllocation, "buyer" | "seller" | "buyerInventoryBucket" |
  "sellerInventoryBucket" | "marketCurrencyId" | "goodId" | "regionId" |
  "sellerNetUnitPrice" | "destinationStateId">;
type Reservation = Readonly<{
  bundleId: TransactionBundleId;
  marketSaleTransactionId: TransactionId;
  consumptionTaxTransactionId: TransactionId | null;
}>;

function sameOwner(a: SaleActor, b: ActorRef): boolean {
  const key = actorRefKey(a);
  return typeof key === "string" && a.type === b.type && key === actorRefKey(b);
}

function requireMoney(leg: Leg | undefined, owner: ActorRef, currency: CurrencyId): ExactStockAmount {
  if (leg?.kind !== "MONEY" || !sameOwner(leg.owner, owner) ||
      leg.currencyId !== currency || leg.bucket !== (owner.type === "STATE" ? "TREASURY" : "WALLET")) {
    throw new Error("Exact receipt money endpoint mismatch");
  }
  return leg.delta;
}

function requireGoods(leg: Leg | undefined, owner: ActorRef, bucket: Bucket, good: GoodId): ExactStockAmount {
  if (leg?.kind !== "GOOD" || !sameOwner(leg.owner, owner) ||
      leg.goodId !== good || leg.bucket !== bucket ||
      (owner.type === "PRODUCTION_UNIT" ? bucket === "GENERAL" : bucket !== "GENERAL")) {
    throw new Error("Exact receipt goods endpoint mismatch");
  }
  return leg.delta;
}

/** Caller owns live owner resolution, gross authorization, and journal collision preflight. */
export function projectExactPaidSaleReceipts(
  legs: readonly Leg[], metadata: SaleMetadata, ids: Reservation, tick: number, phase: number,
): readonly EconomicTransaction[] {
  const taxed = legs.length === 5;
  if ((!taxed && legs.length !== 4) || taxed !== (ids.consumptionTaxTransactionId !== null) ||
      ids.marketSaleTransactionId === ids.consumptionTaxTransactionId) {
    throw new Error("Exact receipt leg count or tax identity mismatch");
  }
  if (!Number.isSafeInteger(tick) || tick < 0 || !Number.isSafeInteger(phase) || phase < 0 || phase > 15 ||
      !Number.isFinite(metadata.sellerNetUnitPrice) || metadata.sellerNetUnitPrice < 0) {
    throw new Error("Invalid exact receipt causal or price metadata");
  }
  const currency = metadata.marketCurrencyId;
  const good = metadata.goodId;
  const gross = exactNegate(requireMoney(legs[0], metadata.buyer, currency));
  const net = requireMoney(legs[1], metadata.seller, currency);
  const state = metadata.destinationStateId;
  let tax = EXACT_ZERO;
  if (taxed) {
    if (state === null || typeof state !== "string" || state.trim() === "") throw new Error("Missing tax beneficiary");
    tax = requireMoney(legs[2], { type: "STATE", stateId: state }, currency);
    if (tax.coefficient <= 0n) throw new Error("Tax leg must be positive");
  }
  const sold = exactNegate(requireGoods(legs[taxed ? 3 : 2], metadata.seller, metadata.sellerInventoryBucket, good));
  const received = requireGoods(legs[taxed ? 4 : 3], metadata.buyer, metadata.buyerInventoryBucket, good);
  for (const amount of [gross, net, tax, sold, received]) assertPhysicalExactStock(amount);
  if (gross.coefficient <= 0n || sold.coefficient <= 0n ||
      exactCompare(exactAdd(net, tax), gross) !== 0 || exactCompare(sold, received) !== 0) {
    throw new Error("Exact receipt amount split mismatch");
  }

  // Only here project to binary64. These fields are presentation/compatibility
  // values and must never be decoded back as posting authority or summed as
  // exact conservation evidence (sub-ULP tax is an intentional witness).
  const money = projectExactToNumber(net);
  const buyer = Object.freeze({ ...metadata.buyer });
  const seller = Object.freeze({ ...metadata.seller });
  const sale: EconomicTransaction = Object.freeze({
    tick, phase, type: "MARKET_SALE", transactionId: ids.marketSaleTransactionId,
    bundleId: ids.bundleId, source: buyer, destination: seller,
    goodId: good, quantity: projectExactToNumber(sold), currencyId: currency,
    unitPrice: metadata.sellerNetUnitPrice, moneyAmount: money, amount: money,
    sourceRegionId: metadata.regionId, destinationRegionId: metadata.regionId,
  });
  const taxId = ids.consumptionTaxTransactionId;
  if (!taxed || taxId === null || state === null) return Object.freeze([sale]);
  const collected = projectExactToNumber(tax);
  const taxReceipt: EconomicTransaction = Object.freeze({
    tick, phase, type: "CONSUMPTION_TAX", transactionId: taxId,
    bundleId: ids.bundleId, originatingTransactionId: ids.marketSaleTransactionId,
    source: buyer, destination: Object.freeze({ type: "STATE" as const, stateId: state }),
    currencyId: currency, taxAmount: collected, moneyAmount: collected, amount: collected,
  });
  return Object.freeze([sale, taxReceipt]);
}
