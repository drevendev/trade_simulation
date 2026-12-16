/**
 * Pure ordered paid-sale posting proposal, HANDOFF-REPAIR-M4-009 §§3–5.
 * The caller must resolve live owners, destination jurisdiction and units.
 * This module neither authorizes WorldState mutation nor allocates IDs.
 */
import type { ActorRef, InventoryBucket } from "../domain/genesisLedger";
import type { CurrencyId, GoodId, StateId } from "../domain/id";
import {
  EXACT_ZERO, exactAdd, exactCompare, exactNegate, assertPhysicalExactStock,
  type ExactStockAmount,
} from "../domain/exactStockAmount";

type SaleActor = Extract<ActorRef, { type: "STATE" | "COHORT" | "PRODUCTION_UNIT" }>;
type Bucket = InventoryBucket | "GENERAL";
type SaleAmounts = Readonly<{
  gross: ExactStockAmount;
  collectedTax: ExactStockAmount;
  sellerNet: ExactStockAmount;
  quantity: ExactStockAmount;
}>;
type MoneyLeg = Readonly<{
  kind: "MONEY";
  owner: SaleActor;
  bucket: "WALLET" | "TREASURY";
  currencyId: CurrencyId;
  delta: ExactStockAmount;
}>;
type GoodsLeg = Readonly<{
  kind: "GOOD";
  owner: SaleActor;
  bucket: Bucket;
  goodId: GoodId;
  delta: ExactStockAmount;
}>;
export type ExactPaidSaleLeg = MoneyLeg | GoodsLeg;

export interface ExactPaidSalePostingInput {
  readonly buyer: SaleActor;
  readonly seller: SaleActor;
  readonly buyerBucket: Bucket;
  readonly sellerBucket: Bucket;
  readonly currencyId: CurrencyId;
  readonly goodId: GoodId;
  readonly amounts: SaleAmounts;
  /** Proposed beneficiary, checked against separately resolved destination. */
  readonly taxBeneficiaryStateId: StateId | null;
  readonly resolvedDestinationStateId: StateId | null;
}

function requireId(id: string): void {
  if (typeof id !== "string" || id.trim() === "") throw new Error("Missing posting identity");
}

function copyActor(actor: SaleActor): SaleActor {
  switch (actor.type) {
    case "STATE":
      requireId(actor.stateId);
      return Object.freeze({ type: actor.type, stateId: actor.stateId });
    case "COHORT":
      requireId(actor.cohortId);
      return Object.freeze({ type: actor.type, cohortId: actor.cohortId });
    case "PRODUCTION_UNIT":
      requireId(actor.productionUnitId);
      return Object.freeze({ type: actor.type, productionUnitId: actor.productionUnitId });
    default:
      throw new Error("Unsupported paid-sale actor");
  }
}

function requireBucket(actor: SaleActor, bucket: Bucket): void {
  if (actor.type === "PRODUCTION_UNIT"
    ? bucket !== "INPUT" && bucket !== "OUTPUT" && bucket !== "INVESTMENT"
    : bucket !== "GENERAL") {
    throw new Error("Invalid paid-sale inventory bucket");
  }
}

function copyAmount(amount: ExactStockAmount): ExactStockAmount {
  assertPhysicalExactStock(amount);
  return exactAdd(amount, EXACT_ZERO);
}

export function stageExactPaidSalePostings(
  input: ExactPaidSalePostingInput,
): readonly ExactPaidSaleLeg[] {
  const buyer = copyActor(input.buyer);
  const seller = copyActor(input.seller);
  requireBucket(buyer, input.buyerBucket);
  requireBucket(seller, input.sellerBucket);
  requireId(input.currencyId);
  requireId(input.goodId);
  const gross = copyAmount(input.amounts.gross);
  const tax = copyAmount(input.amounts.collectedTax);
  const net = copyAmount(input.amounts.sellerNet);
  const quantity = copyAmount(input.amounts.quantity);
  if (gross.coefficient <= 0n || quantity.coefficient <= 0n ||
      exactCompare(exactAdd(net, tax), gross) !== 0) {
    throw new Error("Invalid exact paid-sale amount split");
  }
  const money = (owner: SaleActor, delta: ExactStockAmount): MoneyLeg =>
    Object.freeze({ kind: "MONEY", owner,
      bucket: owner.type === "STATE" ? "TREASURY" : "WALLET",
      currencyId: input.currencyId, delta });
  const goods = (owner: SaleActor, bucket: Bucket, delta: ExactStockAmount): GoodsLeg =>
    Object.freeze({ kind: "GOOD", owner, bucket, goodId: input.goodId, delta });
  const legs: ExactPaidSaleLeg[] = [money(buyer, exactNegate(gross)), money(seller, net)];
  if (tax.coefficient > 0n) {
    const beneficiary = input.taxBeneficiaryStateId;
    if (beneficiary === null || beneficiary !== input.resolvedDestinationStateId) {
      throw new Error("Paid-sale tax beneficiary does not match resolved destination");
    }
    requireId(beneficiary);
    legs.push(money(Object.freeze({ type: "STATE", stateId: beneficiary }), tax));
  }
  legs.push(goods(seller, input.sellerBucket, exactNegate(quantity)),
    goods(buyer, input.buyerBucket, quantity));
  return Object.freeze(legs);
}
