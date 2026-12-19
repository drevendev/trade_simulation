/**
 * HANDOFF-REPAIR-M4-009 §§3–5: isolated exact local paid-sale transition.
 *
 * This draft candidate has one private exact stock map, exact journal and
 * ordinal. It does NOT attach a second stock store to WorldState, write back
 * Number projections, resume a v1 run, or activate stockEncodingVersion=2.
 * The legacy snapshot is imported once for development fixtures only.
 * Live intent authorization, all-domain adoption and endpoint-local storage
 * (#800) are prerequisites of any eventual runtime publication.
 */
import type { ActorRef } from "../domain/genesisLedger";
import { actorRefKey } from "../domain/genesisLedger";
import {
  EXACT_ZERO, exactAdd, exactCompare, exactFromNumber, exactNegate,
  exactSubtract, projectExactToNumber, type ExactStockAmount,
} from "../domain/exactStockAmount";
import type { WorldState } from "./worldState";
import type { MarketAllocation } from "./marketClearing";
import type { EconomicTransaction } from "./tickOrchestrator";
import { captureLegacyLocalEndpointSnapshot } from "./captureLegacyLocalEndpointSnapshot";
import { splitExactPaidSale } from "./exactPaidSaleAmounts";
import { stageExactPaidSalePostings, type ExactPaidSaleLeg } from "./exactPaidSalePostings";
import { preflightExactEndpointChanges } from "./exactEndpointPreflight";
import { reserveMarketSettlementIdentity } from "./marketSettlement";
import { assertNewPaidSaleJournalIdentities } from "./exactJournalIdentityPreflight";
import { projectExactPaidSaleReceipts } from "./exactPaidSaleReceiptProjection";
import { assertExactEndpointDeltaReconciliation } from "./exactEndpointDeltaReconciliation";
import { assertExactJournalLegMultiset, type ExactJournalLegIdentity } from "./exactJournalLegMultiset";

type SaleActor = Extract<ActorRef, { type: "STATE" | "COHORT" | "PRODUCTION_UNIT" }>;

function saleActor(actor: ActorRef): SaleActor {
  if (actor.type === "STATE" || actor.type === "COHORT" || actor.type === "PRODUCTION_UNIT") {
    return actor;
  }
  throw new Error("Unsupported exact local sale actor");
}

function endpointKey(leg: ExactPaidSaleLeg): string {
  return JSON.stringify([leg.kind, actorRefKey(leg.owner), leg.bucket,
    leg.kind === "MONEY" ? leg.currencyId : leg.goodId]);
}

// Reconcile the compatibility receipts against independently known sale
// amounts, allocation metadata and reserved identities before any publication.
// This is a projection check, not an exact stock conservation calculation.
function assertReceiptRecord(
  actual: EconomicTransaction | undefined, expected: EconomicTransaction,
): void {
  if (!actual?.source || !actual.destination || !expected.source || !expected.destination ||
      actual.source.type !== expected.source.type ||
      actual.destination.type !== expected.destination.type ||
      actorRefKey(actual.source) !== actorRefKey(expected.source) ||
      actorRefKey(actual.destination) !== actorRefKey(expected.destination)) {
    throw new Error("Exact candidate receipt owner mismatch");
  }
  const { source: _source, destination: _destination, ...observed } = actual;
  const { source: _expectedSource, destination: _expectedDestination, ...required } = expected;
  if (Object.keys(observed).length !== Object.keys(required).length ||
      !Object.entries(required).every(([key, value]) =>
        Object.prototype.hasOwnProperty.call(observed, key) &&
        Object.is(observed[key as keyof typeof observed], value))) {
    throw new Error("Exact candidate receipt field mismatch");
  }
}

function assertReceiptView(
  actual: readonly EconomicTransaction[], allocation: MarketAllocation,
  amounts: ReturnType<typeof splitExactPaidSale>,
  ids: ReturnType<typeof reserveMarketSettlementIdentity>, tick: number, phase: number,
): void {
  const taxed = amounts.collectedTax.coefficient > 0n;
  if (actual.length !== (taxed ? 2 : 1) ||
      taxed !== (ids.consumptionTaxTransactionId !== null)) {
    throw new Error("Exact candidate receipt count mismatch");
  }
  const net = projectExactToNumber(amounts.sellerNet);
  assertReceiptRecord(actual[0], {
    tick, phase, type: "MARKET_SALE", transactionId: ids.marketSaleTransactionId,
    bundleId: ids.bundleId, source: allocation.buyer, destination: allocation.seller,
    goodId: allocation.goodId, quantity: projectExactToNumber(amounts.quantity),
    currencyId: allocation.marketCurrencyId, unitPrice: allocation.sellerNetUnitPrice,
    moneyAmount: net, amount: net, sourceRegionId: allocation.regionId,
    destinationRegionId: allocation.regionId,
  });
  if (taxed) {
    if (ids.consumptionTaxTransactionId === null || allocation.destinationStateId === null) {
      throw new Error("Exact candidate receipt tax identity mismatch");
    }
    const tax = projectExactToNumber(amounts.collectedTax);
    assertReceiptRecord(actual[1], {
      tick, phase, type: "CONSUMPTION_TAX", transactionId: ids.consumptionTaxTransactionId,
      bundleId: ids.bundleId, originatingTransactionId: ids.marketSaleTransactionId,
      source: allocation.buyer, destination: { type: "STATE", stateId: allocation.destinationStateId },
      currencyId: allocation.marketCurrencyId, taxAmount: tax, moneyAmount: tax, amount: tax,
    });
  }
}

export interface ExactLocalSaleCandidate {
  readonly nextOrdinal: number;
  readonly receipts: readonly EconomicTransaction[];
  readonly journal: readonly ExactJournalLegIdentity[];
  /** A detached observation, never a mutable reference to the candidate stock. */
  snapshot(): ReadonlyMap<string, ExactStockAmount>;
  /** Return all successor state together, or throw without changing this candidate. */
  settle(allocation: MarketAllocation): ExactLocalSaleCandidate;
}

/** Diagnostic import of one frozen local topology; not a save/resume API. */
export function createExactLocalSaleCandidate(
  world: WorldState, tick: number, phase: 4 | 8, firstOrdinal = 0,
): ExactLocalSaleCandidate {
  if (!Number.isSafeInteger(tick) || tick < 0 ||
      (phase !== 4 && phase !== 8) ||
      !Number.isSafeInteger(firstOrdinal) || firstOrdinal < 0) {
    throw new Error("Invalid exact local candidate causality or ordinal");
  }
  const regions = new Map([...world.regions].map(([id, region]) => [id, {
    id: region.regionId, key: region.seed.key, currency: region.settlementCurrencyId,
    controller: region.controllerStateId,
  }] as const));
  const markets = new Map([...world.markets].map(([id, market]) => [id, {
    id: market.marketId, regionKey: market.seed.regionKey,
  }] as const));

  // Region membership is part of the frozen local topology, not a balance
  // property: owning a wallet in the market currency does not make a remote
  // cohort or production unit a local participant. States own stock without
  // a canonical Region; their jurisdiction/tax checks remain separate.
  const cohortRegions = new Map([...world.cohorts].map(([id, cohort]) =>
    [id, cohort.seed.regionKey] as const));
  const unitRegions = new Map([...world.productionUnits].map(([id, unit]) =>
    [id, unit.seed.regionKey] as const));
  function assertLocalOwner(actor: ActorRef, regionKey: string): void {
    // Unknown owners retain the physical-endpoint refusal below.
    if ((actor.type === "COHORT" && cohortRegions.has(actor.cohortId) &&
         cohortRegions.get(actor.cohortId) !== regionKey) ||
        (actor.type === "PRODUCTION_UNIT" && unitRegions.has(actor.productionUnitId) &&
         unitRegions.get(actor.productionUnitId) !== regionKey)) {
      throw new Error("Exact local sale owner/Region mismatch");
    }
  }

  function build(
    stock: ReadonlyMap<string, ExactStockAmount>,
    receipts: readonly EconomicTransaction[],
    journal: readonly ExactJournalLegIdentity[],
    nextOrdinal: number,
  ): ExactLocalSaleCandidate {
    return Object.freeze({
      nextOrdinal, receipts, journal,
      snapshot: () => new Map(stock),
      settle(allocation: MarketAllocation): ExactLocalSaleCandidate {
        const region = regions.get(allocation.regionId);
        const market = markets.get(allocation.marketId);
        if (!region || region.id !== allocation.regionId ||
            !market || market.id !== allocation.marketId || market.regionKey !== region.key ||
            allocation.marketCurrencyId !== region.currency ||
            allocation.destinationStateId !== region.controller ||
            allocation.pass !== (phase === 4 ? "PRE_PRODUCTION" : "MAIN")) {
          throw new Error("Exact local sale topology or phase mismatch");
        }
        assertLocalOwner(allocation.buyer, region.key);
        assertLocalOwner(allocation.seller, region.key);
        // Keep the existing nominal price formulas and compatibility tolerance,
        // but do not use the legacy rounded seller receipt as posting authority.
        for (const value of [allocation.quantity, allocation.sellerNetUnitPrice,
          allocation.buyerGrossUnitPrice, allocation.consumptionTaxAmount]) {
          if (!Number.isFinite(value) || value < 0) throw new Error("Invalid nominal exact local sale");
        }
        const gross = allocation.quantity * allocation.buyerGrossUnitPrice;
        const nominalNet = allocation.quantity * allocation.sellerNetUnitPrice;
        if (!Number.isFinite(nominalNet) ||
            (allocation.quantity > 0 && allocation.sellerNetUnitPrice > 0 && nominalNet === 0)) {
          throw new Error("Invalid nominal seller receipt");
        }
        const amounts = splitExactPaidSale(gross, allocation.consumptionTaxAmount, allocation.quantity);
        const difference = exactSubtract(exactFromNumber(nominalNet), amounts.sellerNet);
        const magnitude = difference.coefficient < 0n ? exactNegate(difference) : difference;
        // A nominal Number can be the nearest binary64 view of the exact net
        // while their exact residual is large (e.g. half an ULP at 1e15).
        // Keep the existing absolute tolerance for nonidentical projections;
        // never use the projected value as a stock or journal amount.
        if (exactCompare(magnitude, exactFromNumber(1e-8)) > 0 &&
            nominalNet !== projectExactToNumber(amounts.sellerNet)) {
          throw new Error("Nominal seller receipt incompatible with exact gross minus tax");
        }
        const legs = stageExactPaidSalePostings({
          buyer: saleActor(allocation.buyer), seller: saleActor(allocation.seller),
          buyerBucket: allocation.buyerInventoryBucket, sellerBucket: allocation.sellerInventoryBucket,
          currencyId: allocation.marketCurrencyId, goodId: allocation.goodId, amounts,
          taxBeneficiaryStateId: allocation.destinationStateId,
          resolvedDestinationStateId: region.controller,
        });
        const resolved = legs.map(leg => ({ endpointKey: endpointKey(leg), delta: leg.delta }));
        // Gross authorization is independent of net alias closure: incoming
        // proceeds or a tax refund in the same bundle cannot fund its debit.
        const debits = new Map<string, ExactStockAmount>();
        for (const leg of resolved) {
          if (leg.delta.coefficient < 0n) {
            debits.set(leg.endpointKey, exactAdd(debits.get(leg.endpointKey) ?? EXACT_ZERO,
              exactNegate(leg.delta)));
          }
        }
        for (const [key, debit] of debits) {
          const opening = stock.get(key);
          if (!opening || exactCompare(opening, debit) < 0) {
            throw new Error("Insufficient exact gross opening stock: " + key);
          }
        }
        const changes = preflightExactEndpointChanges(stock, resolved);
        const taxed = amounts.collectedTax.coefficient > 0n;
        const ids = reserveMarketSettlementIdentity(allocation, tick, phase, nextOrdinal, taxed);
        assertNewPaidSaleJournalIdentities(receipts, [ids]);
        const additions = projectExactPaidSaleReceipts(legs, allocation, ids, tick, phase);
        assertReceiptView(additions, allocation, amounts, ids, tick, phase);
        const posted = Object.freeze(resolved.map((leg, index): ExactJournalLegIdentity => {
          const isTax = taxed && index === 2;
          const transactionId = isTax ? ids.consumptionTaxTransactionId : ids.marketSaleTransactionId;
          if (transactionId === null) throw new Error("Missing exact tax identity");
          return Object.freeze({ ...leg, transactionId, bundleId: ids.bundleId, tick, phase,
            reason: isTax ? "CONSUMPTION_TAX" : "MARKET_SALE" });
        }));

        // Net reconciliation alone cannot detect a balanced but forged exact
        // pair; Number receipts can also hide a sub-ULP change. Derive the
        // expected attributed legs from the admitted amounts, not the stager.
        const expectedLeg = (
          kind: "MONEY" | "GOOD", owner: ActorRef, bucket: string, asset: string,
          delta: ExactStockAmount, isTax = false,
        ): ExactJournalLegIdentity => {
          const transactionId = isTax ? ids.consumptionTaxTransactionId : ids.marketSaleTransactionId;
          if (transactionId === null) throw new Error("Missing exact tax identity");
          return {
            endpointKey: JSON.stringify([kind, actorRefKey(owner), bucket, asset]),
            delta, transactionId, bundleId: ids.bundleId, tick, phase,
            reason: isTax ? "CONSUMPTION_TAX" : "MARKET_SALE",
          };
        };
        const moneyBucket = (owner: ActorRef) => owner.type === "STATE" ? "TREASURY" : "WALLET";
        const expected = [
          expectedLeg("MONEY", allocation.buyer, moneyBucket(allocation.buyer),
            allocation.marketCurrencyId, exactNegate(amounts.gross)),
          expectedLeg("MONEY", allocation.seller, moneyBucket(allocation.seller),
            allocation.marketCurrencyId, amounts.sellerNet),
        ];
        if (taxed) {
          if (region.controller === null) throw new Error("Missing exact tax beneficiary");
          expected.push(expectedLeg("MONEY", { type: "STATE", stateId: region.controller },
            "TREASURY", allocation.marketCurrencyId, amounts.collectedTax, true));
        }
        expected.push(
          expectedLeg("GOOD", allocation.seller, allocation.sellerInventoryBucket,
            allocation.goodId, exactNegate(amounts.quantity)),
          expectedLeg("GOOD", allocation.buyer, allocation.buyerInventoryBucket,
            allocation.goodId, amounts.quantity),
        );
        assertExactJournalLegMultiset(expected, posted);

        // Apply the actual ordered legs to a private successor, not the
        // preflight closings. Validate actual resulting balances and all
        // untouched endpoints against the attributed posting set.
        const successor = new Map(stock);
        for (const leg of posted) {
          const before = successor.get(leg.endpointKey);
          if (!before) throw new Error("Unknown exact candidate endpoint");
          successor.set(leg.endpointKey, exactAdd(before, leg.delta));
        }
        for (const change of changes) {
          const actual = successor.get(change.endpointKey);
          if (!actual || exactCompare(actual, change.closing) !== 0) {
            throw new Error("Exact candidate preflight/commit mismatch");
          }
        }
        assertExactEndpointDeltaReconciliation(stock, successor, posted);
        return build(successor, Object.freeze([...receipts, ...additions]),
          Object.freeze([...journal, ...posted]), ids.nextOrdinal);
      },
    });
  }
  return build(captureLegacyLocalEndpointSnapshot(world), Object.freeze([]),
    Object.freeze([]), firstOrdinal);
}
