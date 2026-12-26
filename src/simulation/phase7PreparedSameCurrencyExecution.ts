/**
 * M5 / #673 — commit an owner-matched, pre-priced SAME-CURRENCY prepared
 * Phase-7 trade plan and derive Phase-8 residuals from actual settlements.
 *
 * This is an opt-in atomic boundary. All intermediate immutable WorldState,
 * cargo and journal revisions stay local until every planned lot and the
 * committed-only Phase-8 residual projection succeed. No M4 path is changed.
 *
 * Quote components are supplied by the current-tick policy/pricing owner;
 * this adapter NEVER guesses tariffs, fees, consumption taxes or FX. Mixed
 * currency opportunities with reservations must use a later FX coordinator.
 */
import type { RegionId, ShipmentId, StateId, TransportLinkId } from "../domain/id";
import { actorRefKey } from "../domain/genesisLedger";
import type { MarketIntent } from "./marketIntent";
import {
  projectPhase8CommittedTradeResiduals,
  type CommittedPhase7ShipmentLot,
} from "./phase7CommittedIntentResiduals";
import { settleSameCurrencyTradeDispatch } from "./phase7SameCurrencyDispatch";
import { applyRoutineDispatchLoss } from "./routineDispatchLoss";
import { cargoCapacityUse } from "./transportCapacity";
import {
  preparePhase7TradePlan,
  type Phase7PreparedTradePlan,
  type Phase7PreparedTradePlanInput,
} from "./phase7TradePlan";
import type { TradeShipmentState } from "./tradeShipmentState";
import {
  createTransactionBundleId, type EconomicTransaction,
} from "./tickOrchestrator";
import type { WorldState } from "./worldState";

export interface Phase7SameCurrencyPriceTerms {
  /** Frozen current-tick, destination-currency charges; no implicit receiver. */
  readonly sellerNetUnitPrice: number;
  readonly transportFeePerUnitDest: number;
  readonly tariffPerUnitDest: number;
  readonly consumptionTaxPerUnitDest: number;
}

export interface Phase7SameCurrencyExecutionInput {
  readonly tick: number;
  readonly planInput: Phase7PreparedTradePlanInput;
  readonly termsByTradePlanId: ReadonlyMap<string, Phase7SameCurrencyPriceTerms>;
  /** Phase-1 effective jurisdiction, not mutable Phase-14 policy. */
  readonly effectiveJurisdictionByRegion: ReadonlyMap<RegionId, StateId | null>;
  /** Live residual AFTER earlier real Phase-7 commitments, not reservations. */
  readonly remainingCargoWeightByLink: ReadonlyMap<TransportLinkId, number>;
  readonly priorTransactions: readonly EconomicTransaction[];
  /** Actual post-Phase-4 MAIN intent evidence; not provisional plan residuals. */
  readonly phase8MainIntents: readonly MarketIntent[];
}

export interface Phase7SameCurrencyExecutionResult {
  readonly world: WorldState;
  readonly prepared: Phase7PreparedTradePlan;
  readonly transactions: readonly EconomicTransaction[];
  readonly remainingCargoWeightByLink: ReadonlyMap<TransportLinkId, number>;
  readonly committedLots: readonly CommittedPhase7ShipmentLot[];
  readonly phase8MainIntents: readonly MarketIntent[];
}

function invalid(reason: string): never {
  throw new Error("Phase-7 prepared same-currency execution: " + reason);
}

function nonnegative(value: number, field: string): void {
  if (!Number.isFinite(value) || value < 0) invalid(field + " must be finite and nonnegative");
}

// Physical dispatch/loss rows carry goods only, never monetary or FX evidence.
function carriesPaymentFields(row: EconomicTransaction): boolean {
  return row.currencyId !== undefined || row.moneyAmount !== undefined ||
    row.grossMoneyAmount !== undefined || row.assessedTaxAmount !== undefined ||
    row.taxAmount !== undefined || row.unitPrice !== undefined ||
    row.fxSettlementId !== undefined;
}

/**
 * Re-plan from current owner-supplied budgets, re-preflight every matched lot
 * against LIVE stock/cash/capacity and only project residual intents after
 * all returned shipment and economic journal evidence has been verified.
 */
export function executePreparedSameCurrencyTradePlan(
  openingWorld: WorldState,
  input: Phase7SameCurrencyExecutionInput,
): Phase7SameCurrencyExecutionResult {
  if (!Number.isSafeInteger(input.tick) || input.tick < 0) invalid("invalid tick");
  if (!Array.isArray(input.priorTransactions)) invalid("missing committed journal");
  if (!(input.remainingCargoWeightByLink instanceof Map) ||
      !(input.effectiveJurisdictionByRegion instanceof Map) ||
      !(input.termsByTradePlanId instanceof Map)) {
    invalid("missing explicit live capacity, jurisdiction or quote map");
  }

  const prepared = preparePhase7TradePlan(
    openingWorld, openingWorld.simulationConfig, input.planInput,
  );
  const candidates = new Map(prepared.rankedCandidates.map((c) => [c.tradePlanId, c]));
  const quotes = new Map(input.planInput.opportunities.map((o) => [o.planId, o]));
  const quantityEpsilon = openingWorld.simulationConfig.numeric.quantityEpsilon;
  const moneyEpsilon = openingWorld.simulationConfig.numeric.moneyEpsilon;
  if (quantityEpsilon === undefined || moneyEpsilon === undefined ||
      !Number.isFinite(quantityEpsilon) || quantityEpsilon < 0 ||
      !Number.isFinite(moneyEpsilon) || moneyEpsilon < 0) {
    invalid("unresolved canonical numeric tolerances");
  }

  // MAIN intents are independent post-Phase-4 evidence. An opaque intent ID
  // alone cannot identify who actually paid or surrendered inventory: reject a
  // same-ID actor/bucket substitution before staging any settlement. The
  // residual projector also verifies good, region, side and quantity/budget.
  const mainById = new Map(input.phase8MainIntents.map((intent) => [intent.id, intent]));
  for (const lot of prepared.actorMatches.lots) {
    const sellerMain = mainById.get(lot.sellerIntentId);
    const buyerMain = mainById.get(lot.buyerIntentId);
    if (!sellerMain || !buyerMain ||
        actorRefKey(sellerMain.actor) !== actorRefKey(lot.seller) ||
        actorRefKey(buyerMain.actor) !== actorRefKey(lot.buyer) ||
        (sellerMain.inventoryBucket ?? "GENERAL") !== lot.sellerInventoryBucket ||
        (buyerMain.inventoryBucket ?? "GENERAL") !== lot.buyerInventoryBucket) {
      invalid("stale Phase-8 MAIN intent actor/owner or inventory bucket for prepared lot");
    }
  }

  // Do not silently discard prepared FX trades when executing a same-currency
  // batch. In particular, reject BEFORE settling any earlier domestic lot.
  for (const reservation of prepared.aggregate.reservations) {
    if (reservation.allocatedQuantity <= 0) continue;
    const candidate = candidates.get(reservation.tradePlanId);
    if (!candidate || candidate.sourceCurrencyId !== candidate.destinationCurrencyId) {
      invalid("reserved cross-currency lot requires an FX coordinator");
    }
  }

  let world = openingWorld;
  let transactions: readonly EconomicTransaction[] = input.priorTransactions;
  let capacity: ReadonlyMap<TransportLinkId, number> = input.remainingCargoWeightByLink;
  const committed: CommittedPhase7ShipmentLot[] = [];

  for (const [ordinal, lot] of prepared.actorMatches.lots.entries()) {
    const candidate = candidates.get(lot.tradePlanId);
    const opportunity = quotes.get(lot.tradePlanId);
    const terms = input.termsByTradePlanId.get(lot.tradePlanId);
    if (!candidate || !opportunity || !terms) invalid("matched lot lacks frozen quote");
    if (candidate.sourceCurrencyId !== candidate.destinationCurrencyId) {
      invalid("cross-currency matched lot cannot use same-currency settlement");
    }
    nonnegative(terms.sellerNetUnitPrice, "seller net unit price");
    nonnegative(terms.transportFeePerUnitDest, "transport fee");
    nonnegative(terms.tariffPerUnitDest, "tariff");
    nonnegative(terms.consumptionTaxPerUnitDest, "consumption tax");
    if (terms.sellerNetUnitPrice !== candidate.sourceSellerNetUnitPrice) {
      invalid("settlement seller unit price differs from ranked candidate");
    }
    const unitGross = terms.sellerNetUnitPrice + terms.transportFeePerUnitDest +
      terms.tariffPerUnitDest + terms.consumptionTaxPerUnitDest;
    const expectedUnitGross = opportunity.landedGrossUnitCostDest;
    const tolerance = Math.min(moneyEpsilon,
      Number.EPSILON * Math.max(1, unitGross, expectedUnitGross));
    if (!Number.isFinite(unitGross) || unitGross <= 0 ||
        Math.abs(unitGross - expectedUnitGross) > tolerance) {
      invalid("actual charges disagree with planner's buyer gross quote");
    }
    const link = world.transportLinks.get(candidate.linkId);
    if (!link || link.travelTicks === undefined) invalid("missing travel-time evidence");
    const invoice = lot.quantity * terms.sellerNetUnitPrice;
    const fee = lot.quantity * terms.transportFeePerUnitDest;
    const tariff = lot.quantity * terms.tariffPerUnitDest;
    const tax = lot.quantity * terms.consumptionTaxPerUnitDest;
    const buyerGross = invoice + fee + tariff + tax;
    const plannedGross = lot.quantity * expectedUnitGross;
    if (![invoice, fee, tariff, tax, buyerGross, plannedGross].every(Number.isFinite) ||
        buyerGross <= 0 || Math.abs(buyerGross - plannedGross) > moneyEpsilon) {
      invalid("lot invoice or gross payment loses numeric precision");
    }
    const shipmentId = `sh:m5:${input.tick}:${candidate.tradePlanId}:${ordinal}` as ShipmentId;
    const bundleId = createTransactionBundleId(
      `tb:m5:${input.tick}:${candidate.tradePlanId}:${ordinal}`,
    );
    const shipment: TradeShipmentState = {
      id: shipmentId,
      originRegionId: candidate.originRegionId,
      destinationRegionId: candidate.destinationRegionId,
      transportLinkId: candidate.linkId,
      routeLinkIds: [candidate.linkId],
      goodId: candidate.goodId,
      quantity: lot.quantity,
      seller: lot.seller,
      buyer: lot.buyer,
      beneficialOwner: lot.buyer,
      destinationInventoryBucket: lot.buyerInventoryBucket,
      departureTick: input.tick,
      arrivalTick: input.tick + link.travelTicks,
      status: "IN_TRANSIT",
      invoiceCurrencyId: candidate.sourceCurrencyId,
      buyerPaymentCurrencyId: candidate.destinationCurrencyId,
      sellerNetUnitPrice: terms.sellerNetUnitPrice,
      buyerGoodsPaymentAmount: invoice,
      transportFeeAmount: fee,
      tariffAmount: tariff,
      consumptionTaxAmount: tax,
    };
    const settled = settleSameCurrencyTradeDispatch(world, {
      tick: input.tick, bundleId, shipment,
      sellerInventoryBucket: lot.sellerInventoryBucket,
      cargoWeightPerUnit: opportunity.cargoWeightPerUnit,
      phase1EligibleDirectedLinkIds: input.planInput.eligibleDirectedLinkIdsAtPhase1,
      effectiveJurisdictionByRegion: input.effectiveJurisdictionByRegion,
      remainingCargoWeightByLink: capacity,
      priorTransactions: transactions,
    });
    // The capacity receipt is part of the same atomic dispatch result.
    // Charge dispatched quantity, not the cargo surviving routine loss,
    // and preserve every unrelated link's current residual exactly.
    const available = capacity.get(candidate.linkId);
    const returnedCapacity = settled.remainingCargoWeightByLink;
    if (available === undefined || !(returnedCapacity instanceof Map) ||
        returnedCapacity.size !== capacity.size ||
        returnedCapacity.get(candidate.linkId) !==
          available - cargoCapacityUse(lot.quantity, opportunity.cargoWeightPerUnit) ||
        [...capacity].some(([id, weight]) => id !== candidate.linkId &&
          (!returnedCapacity.has(id) || !Object.is(returnedCapacity.get(id), weight)))) {
      invalid("committed cargo capacity does not match frozen dispatch");
    }
    // The dispatcher appends the exact new row objects to the existing journal.
    // Authenticate that published view as well: otherwise a validated receipt
    // could debit MAIN while a different, truncated or duplicated journal escapes.
    if (settled.transactions.length !== transactions.length + settled.newTransactions.length ||
        transactions.some((row, index) => settled.transactions[index] !== row) ||
        settled.newTransactions.some((row, index) =>
          settled.transactions[transactions.length + index] !== row)) {
      invalid("committed journal is not the exact prior prefix plus new dispatch rows");
    }
    const persisted = settled.world.shipments?.get(shipmentId);
    const sales = settled.newTransactions.filter((tx) =>
      tx.bundleId === bundleId && tx.type === "TRADE_GOODS_SALE");
    const dispatches = settled.newTransactions.filter((tx) =>
      tx.bundleId === bundleId && tx.type === "SHIPMENT_DISPATCH");
    if (!persisted || sales.length !== 1 || dispatches.length !== 1 ||
        sales[0]!.quantity !== lot.quantity ||
        sales[0]!.goodId !== candidate.goodId ||
        actorRefKey(sales[0]!.source!) !== actorRefKey(lot.buyer) ||
        dispatches[0]!.quantity !== persisted.quantity ||
        dispatches[0]!.amount !== persisted.quantity ||
        dispatches[0]!.tick !== input.tick ||
        dispatches[0]!.phase !== 7 ||
        carriesPaymentFields(dispatches[0]!) ||
        dispatches[0]!.transactionId !== `tx:${bundleId}:dispatch` ||
        dispatches[0]!.goodId !== candidate.goodId ||
        dispatches[0]!.sourceRegionId !== candidate.originRegionId ||
        dispatches[0]!.destinationRegionId !== candidate.destinationRegionId ||
        actorRefKey(persisted.seller) !== actorRefKey(lot.seller) ||
        actorRefKey(persisted.buyer) !== actorRefKey(lot.buyer) ||
        actorRefKey(persisted.beneficialOwner) !== actorRefKey(lot.buyer) ||
        persisted.destinationInventoryBucket !== lot.buyerInventoryBucket ||
        actorRefKey(dispatches[0]!.source!) !== actorRefKey(lot.seller) ||
        actorRefKey(dispatches[0]!.destination!) !== actorRefKey(lot.buyer)) {
      invalid("atomic dispatch did not commit matching goods, shipment and journal");
    }
    // Authenticate the persistent cargo receipt independently of its journal.
    // Quantity is verified against routine loss below; actors and bucket above.
    const frozenFields = [
      "id", "goodId", "originRegionId", "destinationRegionId",
      "transportLinkId", "departureTick", "arrivalTick", "status",
      "invoiceCurrencyId", "buyerPaymentCurrencyId", "sellerNetUnitPrice",
      "buyerGoodsPaymentAmount", "transportFeeAmount", "tariffAmount",
      "consumptionTaxAmount", "fxSettlementId",
    ] as const;
    if (frozenFields.some(field => persisted[field] !== shipment[field]) ||
        persisted.travelTicksAtDispatch !== link.travelTicks ||
        !Array.isArray(persisted.routeLinkIds) ||
        persisted.routeLinkIds.length !== shipment.routeLinkIds.length ||
        shipment.routeLinkIds.some((id, index) => persisted.routeLinkIds[index] !== id)) {
      invalid("persistent paid shipment does not match frozen dispatch");
    }
    // Authenticate each named payment before it becomes exact MAIN budget
    // evidence. Equal gross totals alone cannot prove who paid whom, in which
    // currency, or that offsetting misattributed legs match the frozen dispatch.
    const controller = input.effectiveJurisdictionByRegion.get(candidate.destinationRegionId);
    const treasury = controller == null ? null : { type: "STATE" as const, stateId: controller };
    const expectedDebits = [
      { type: "TRADE_GOODS_SALE", suffix: "goods", amount: invoice, recipient: lot.seller },
      { type: "TRANSPORT_FEE", suffix: "transport", amount: fee, recipient: link.feeReceiver },
      { type: "IMPORT_TARIFF", suffix: "tariff", amount: tariff, recipient: treasury },
      { type: "CONSUMPTION_TAX", suffix: "tax", amount: tax, recipient: treasury },
    ].filter(part => part.type === "TRADE_GOODS_SALE" || part.amount > 0);
    const debitRows = settled.newTransactions.filter(tx =>
      ["TRADE_GOODS_SALE", "TRANSPORT_FEE", "IMPORT_TARIFF",
        "CONSUMPTION_TAX"].includes(tx.type));
    if (debitRows.length !== expectedDebits.length ||
        expectedDebits.some(part => {
          const matches = debitRows.filter(row => row.type === part.type);
          const row = matches[0];
          return matches.length !== 1 || !row ||
            row.bundleId !== bundleId || row.tick !== input.tick || row.phase !== 7 ||
            row.transactionId !== `tx:${bundleId}:${part.suffix}` ||
            row.sourceRegionId !== candidate.originRegionId ||
            row.destinationRegionId !== candidate.destinationRegionId ||
            row.currencyId !== candidate.destinationCurrencyId ||
            row.fxSettlementId !== undefined ||
            // Named direct payments are not withholding/assessment records.
            row.grossMoneyAmount !== undefined ||
            row.assessedTaxAmount !== undefined || row.taxAmount !== undefined ||
            (part.type === "TRADE_GOODS_SALE"
              ? row.unitPrice !== terms.sellerNetUnitPrice
              : row.goodId !== undefined || row.quantity !== undefined ||
                row.unitPrice !== undefined) ||
            row.moneyAmount !== part.amount || row.amount !== part.amount ||
            !row.source || actorRefKey(row.source) !== actorRefKey(lot.buyer) ||
            !row.destination || !part.recipient ||
            actorRefKey(row.destination) !== actorRefKey(part.recipient);
        })) {
      invalid("committed named buyer debit does not match frozen payment leg");
    }
    // Authenticate the complete physical side of the bundle. A valid sale
    // and dispatch cannot justify extra, missing or forged destruction rows.
    const expectedLoss = applyRoutineDispatchLoss(world, shipment, bundleId);
    const lossRows = settled.newTransactions.filter(tx => tx.type === "GOODS_TRANSPORT_LOSS");
    const loss = expectedLoss.destruction;
    const actualLoss = lossRows[0];
    if (persisted.quantity !== expectedLoss.survivingShipment.quantity ||
        settled.newTransactions.length !== debitRows.length + 1 + (loss ? 1 : 0) ||
        lossRows.length !== (loss ? 1 : 0) ||
        (loss && (!actualLoss ||
          actualLoss.transactionId !== loss.transactionId ||
          actualLoss.bundleId !== loss.bundleId ||
          actualLoss.tick !== loss.tick || actualLoss.phase !== loss.phase ||
          actualLoss.goodId !== loss.goodId || actualLoss.quantity !== loss.quantity ||
          actualLoss.amount !== loss.amount || actualLoss.reason !== loss.reason ||
          actualLoss.sourceRegionId !== loss.sourceRegionId ||
          actualLoss.destinationRegionId !== loss.destinationRegionId ||
          !actualLoss.source || !loss.source ||
          actorRefKey(actualLoss.source) !== actorRefKey(loss.source) ||
          actualLoss.destination !== undefined || carriesPaymentFields(actualLoss)))) {
      invalid("committed physical loss does not match frozen dispatch bundle");
    }
    const debitAmounts = debitRows.map(row => row.moneyAmount ?? NaN);
    const charged = debitAmounts.reduce((sum, amount) => sum + amount, 0);
    if (debitAmounts.some((amount) => !Number.isFinite(amount) || amount < 0) ||
        !Number.isFinite(charged) || Math.abs(charged - buyerGross) > moneyEpsilon) {
      invalid("committed buyer debit differs from gross settlement");
    }
    committed.push({
      shipmentId, sellerIntentId: lot.sellerIntentId,
      buyerIntentId: lot.buyerIntentId,
      originRegionId: candidate.originRegionId,
      destinationRegionId: candidate.destinationRegionId,
      goodId: candidate.goodId,
      dispatchedQuantity: lot.quantity,
      buyerTotalDebitDest: charged,
      // Preserve actual positive journal legs for exact MAIN authorization.
      // The rounded gross is an observation, not the sum's exact authority.
      buyerDebitAmountsDest: debitAmounts.filter((amount) => amount > 0),
    });
    world = settled.world;
    transactions = settled.transactions;
    capacity = settled.remainingCargoWeightByLink;
  }
  const phase8MainIntents = projectPhase8CommittedTradeResiduals(
    input.phase8MainIntents, committed, { quantityEpsilon, moneyEpsilon },
  );
  return {
    world, prepared, transactions, remainingCargoWeightByLink: capacity,
    committedLots: committed, phase8MainIntents,
  };
}
