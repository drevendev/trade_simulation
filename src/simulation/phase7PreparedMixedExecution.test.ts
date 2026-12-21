import { describe, expect, it, vi } from "vitest";
import { createM5PreviewScenario, M5_PREVIEW_TICK } from "../diagnostics/m5PreviewScenario";
import { executeM5AutonomousRegionalTradeTick } from "./m5AutonomousRegionalTradeTick";
import * as crossCurrencyDispatch from "./phase7CrossCurrencyDispatch";
import * as sameCurrencyDispatch from "./phase7SameCurrencyDispatch";
import type { EconomicTransaction } from "./tickOrchestrator";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { CohortId, CurrencyId, GoodId, TransportLinkId } from "../domain/id";
import { actorRefKey, type ActorRef } from "../domain/genesisLedger";
import { createMarketIntentId, type MarketIntent } from "./marketIntent";
import { applyMarketSettlementTransition, readActorWallet, readMarketActorInventory } from "./marketSettlementTransition";
import { createPhase8Handler } from "./phase8MainMarketClearing";
import { marketPriceKey } from "./phase6MarketPriceFormation";
import { executeMarketSettlement } from "./marketSettlement";
import {
  phase7FxOutputKey, phase7RegionCashKey, phase7RegionGoodKey,
} from "./phase7AggregateReservation";
import { phase7BuyerActorCashKey, phase7SellerEndpointKey } from "./phase7IntentMatching";
import { preparePhase7TradePlan, type Phase7PreparedTradePlanInput } from "./phase7TradePlan";
import { quoteFx, resolveCanonicalFxPool } from "./fxWorldPoolAuthority";
import {
  executePreparedCrossCurrencyTradePlan,
  executePreparedMixedCurrencyTradePlan,
  type Phase7PreparedMixedExecutionInput,
} from "./phase7PreparedFxExecution";
import { buildInitialWorld, type WorldState } from "./worldState";
import type { PhaseHandler } from "./tickOrchestrator";
import { createTransactionId } from "./tickOrchestrator";
import { executeM5PreparedTradeTick, type Phase7LiveTradeInputBuilder } from "./m5PreparedTradeTick";
import type { Phase7Phase1TradeLawProvider } from "./phase7AuthorizedRouteDiscovery";

const GOOD = "good:food" as GoodId;
const FX_ID = "plan:7:fx";
const DOMESTIC_ID = "plan:7:domestic";

function addBudget<K>(map: Map<K, number>, key: K, amount: number): void {
  map.set(key, (map.get(key) ?? 0) + amount);
}

/** Two legal directed routes are drawn from real baseline currencies/pools. */
function fixture(root = buildInitialWorld(
  baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 47,
), preferredFxRoute?: readonly [string, string]) {
  const cohorts = [...root.cohorts.values()];
  const fxPoolIds = [...root.monetaryAuthorities.values()].flatMap(authority =>
    [...authority.fxPools.keys()],
  );
  const fxRoute = [...root.transportLinks.values()].flatMap(link => {
    const source = root.regions.get(link.fromRegionId);
    const destination = root.regions.get(link.toRegionId);
    if (!source || !destination || link.travelTicks === undefined ||
        source.settlementCurrencyId === destination.settlementCurrencyId ||
        !destination.controllerStateId) return [];
    if (preferredFxRoute && (source.seed.key !== preferredFxRoute[0] ||
        destination.seed.key !== preferredFxRoute[1])) return [];
    const pair = fxPoolIds.find(pairId => {
      const pool = resolveCanonicalFxPool(root, pairId).pool;
      return (pool.baseCurrencyId === source.settlementCurrencyId &&
        pool.quoteCurrencyId === destination.settlementCurrencyId) ||
        (pool.quoteCurrencyId === source.settlementCurrencyId &&
          pool.baseCurrencyId === destination.settlementCurrencyId);
    });
    const seller = cohorts.find(c => c.seed.regionKey === source.seed.key);
    const buyer = cohorts.find(c => c.seed.regionKey === destination.seed.key);
    const receiver = cohorts.find(c => c.seed.regionKey === source.seed.key &&
      c.cohortId !== seller?.cohortId);
    return pair && seller && buyer && receiver
      ? [{ link, source, destination, pair, seller, buyer, receiver }] : [];
  })[0];
  const domesticRoute = [...root.transportLinks.values()].flatMap(link => {
    const source = root.regions.get(link.fromRegionId);
    const destination = root.regions.get(link.toRegionId);
    if (!source || !destination || link.travelTicks === undefined ||
        source.settlementCurrencyId !== destination.settlementCurrencyId ||
        !destination.controllerStateId) return [];
    const seller = cohorts.find(c => c.seed.regionKey === source.seed.key);
    const buyer = cohorts.find(c => c.seed.regionKey === destination.seed.key);
    const receiver = cohorts.find(c =>
      c.cohortId !== seller?.cohortId && c.cohortId !== buyer?.cohortId);
    return seller && buyer && receiver
      ? [{ link, source, destination, seller, buyer, receiver }] : [];
  })[0];
  if (!fxRoute || !domesticRoute) {
    throw new Error("baseline requires both paired-FX and same-currency trade routes");
  }

  const actor = (id: CohortId): ActorRef => ({ type: "COHORT", cohortId: id });
  const cohortsNext = new Map(root.cohorts);
  const grantStock = (id: CohortId) => {
    const c = cohortsNext.get(id)!;
    cohortsNext.set(id, {
      ...c, householdInventory: new Map(c.householdInventory).set(GOOD, 10),
    });
  };
  const grantCash = (id: CohortId, currency: CurrencyId, minimum: number) => {
    const c = cohortsNext.get(id)!;
    cohortsNext.set(id, {
      ...c, wallet: new Map(c.wallet).set(currency,
        Math.max(minimum, c.wallet.get(currency) ?? 0)),
    });
  };
  grantStock(fxRoute.seller.cohortId);
  grantStock(domesticRoute.seller.cohortId);
  grantCash(fxRoute.buyer.cohortId, fxRoute.destination.settlementCurrencyId, 100);
  grantCash(domesticRoute.buyer.cohortId, domesticRoute.destination.settlementCurrencyId, 100);
  grantCash(fxRoute.receiver.cohortId, fxRoute.destination.settlementCurrencyId, 1);
  grantCash(domesticRoute.receiver.cohortId, domesticRoute.destination.settlementCurrencyId, 1);

  // The "domestic" plan denotes same-currency settlement, not legal
  // sovereignty. Give this test route a distinct Phase-1 controlling State
  // while preserving its two actual regional settlement currencies. This
  // makes its positive import-tariff fixture legally international.
  const foreignStateId = [...root.states.keys()]
    .find(id => id !== domesticRoute.destination.controllerStateId);
  if (!foreignStateId) throw new Error("another State is required for the customs fixture");
  const world: WorldState = {
    ...root, cohorts: cohortsNext,
    regions: new Map(root.regions).set(domesticRoute.source.regionId, {
      ...domesticRoute.source, controllerStateId: foreignStateId,
    }),
    transportLinks: new Map(root.transportLinks)
      .set(fxRoute.link.linkId, {
        ...fxRoute.link, feeReceiver: actor(fxRoute.receiver.cohortId),
      }).set(domesticRoute.link.linkId, {
        ...domesticRoute.link, feeReceiver: actor(domesticRoute.receiver.cohortId),
      }),
  };
  const makeIntents = (prefix: string, seller: ActorRef, buyer: ActorRef,
    sourceRegionId: typeof fxRoute.source.regionId,
    destRegionId: typeof fxRoute.destination.regionId) => {
    const selling: MarketIntent = {
      id: createMarketIntentId(`mi:7:${prefix}:sell`), actor: seller,
      regionId: sourceRegionId, goodId: GOOD, side: "SELL",
      purpose: "INVENTORY_REBALANCE", desiredQuantity: 5,
      minimumReserveQuantity: 0, sourcePlanId: `plan:7:${prefix}:sell`,
    };
    const buying: MarketIntent = {
      id: createMarketIntentId(`mi:7:${prefix}:buy`), actor: buyer,
      regionId: destRegionId, goodId: GOOD, side: "BUY",
      purpose: "CONSUMPTION", desiredQuantity: 5, maxSpend: 50,
      sourcePlanId: `plan:7:${prefix}:buy`,
    };
    return { selling, buying };
  };
  const fxSeller = actor(fxRoute.seller.cohortId);
  const fxBuyer = actor(fxRoute.buyer.cohortId);
  const domSeller = actor(domesticRoute.seller.cohortId);
  const domBuyer = actor(domesticRoute.buyer.cohortId);
  const fx = makeIntents("fx", fxSeller, fxBuyer,
    fxRoute.source.regionId, fxRoute.destination.regionId);
  const dom = makeIntents("dom", domSeller, domBuyer,
    domesticRoute.source.regionId, domesticRoute.destination.regionId);
  const fxUnit = quoteFx(world, fxRoute.pair,
    fxRoute.destination.settlementCurrencyId,
    fxRoute.source.settlementCurrencyId, 3,
  ).requiredInputAmountAtDesiredOutput;
  const fxGross = fxUnit + 1;
  const fxOpportunity = {
    planId: FX_ID, linkId: fxRoute.link.linkId,
    originRegionId: fxRoute.source.regionId,
    destinationRegionId: fxRoute.destination.regionId,
    goodId: GOOD, authorizedAtPhase1: true,
    exportableQuantity: 2, residualImportDemandQuantity: 2,
    buyerRemainingBudgetDest: 50, cargoWeightPerUnit: 1,
    destinationReferenceGrossUnitPrice: fxGross + 8,
    landedGrossUnitCostDest: fxGross,
    sourceSellerNetUnitPrice: 3,
    destinationReferenceNetUnitPrice: fxGross + 8,
    estimatedTransportUnitCostDest: 0.5, estimatedTariffRate: 0.1,
    estimatedFxInputPerSourceCurrency: fxUnit / 3,
    shortageRateDestination: 0.2, fxFeasibleQuantity: 2,
  };
  const domesticOpportunity = {
    planId: DOMESTIC_ID, linkId: domesticRoute.link.linkId,
    originRegionId: domesticRoute.source.regionId,
    destinationRegionId: domesticRoute.destination.regionId,
    goodId: GOOD, authorizedAtPhase1: true,
    exportableQuantity: 2, residualImportDemandQuantity: 2,
    buyerRemainingBudgetDest: 50, cargoWeightPerUnit: 1,
    destinationReferenceGrossUnitPrice: 12, landedGrossUnitCostDest: 4,
    sourceSellerNetUnitPrice: 3, destinationReferenceNetUnitPrice: 12,
    estimatedTransportUnitCostDest: 0.5, estimatedTariffRate: 0.1,
    estimatedFxInputPerSourceCurrency: 1, shortageRateDestination: 0.2,
  };
  const exported = new Map<string, number>();
  const demanded = new Map<string, number>();
  const cash = new Map<string, number>();
  const actorExported = new Map<string, number>();
  const actorCash = new Map<string, number>();
  for (const [route, intents] of [[fxRoute, fx], [domesticRoute, dom]] as const) {
    addBudget(exported, phase7RegionGoodKey(route.source.regionId, GOOD), 2);
    addBudget(demanded, phase7RegionGoodKey(route.destination.regionId, GOOD), 2);
    cash.set(phase7RegionCashKey(
      route.destination.regionId, route.destination.settlementCurrencyId), 100);
    addBudget(actorExported, phase7SellerEndpointKey(intents.selling), 2);
    actorCash.set(phase7BuyerActorCashKey(intents.buying.actor,
      route.destination.settlementCurrencyId), 100);
  }
  const planInput: Phase7PreparedTradePlanInput = {
    opportunities: [fxOpportunity, domesticOpportunity],
    scorePolicy: {
      tradeProfitWeight: 1, shortageWeight: 1,
      minimumTradeScore: 0.05, maximumShortagePremiumShare: 0.25,
    },
    infrastructureFactors: new Map([
      [fxRoute.link.linkId, 1], [domesticRoute.link.linkId, 1],
    ]),
    eligibleDirectedLinkIdsAtPhase1: new Set<TransportLinkId>([
      fxRoute.link.linkId, domesticRoute.link.linkId,
    ]),
    aggregateBudgets: {
      exportableByOriginGood: exported,
      importDemandByDestinationGood: demanded,
      buyerCashByDestinationCurrency: cash,
      fxOutputByPairCurrency: new Map([
        [phase7FxOutputKey(fxRoute.pair, fxRoute.source.settlementCurrencyId), 30],
      ]),
    },
    actorBudgets: {
      sellerExportableByEndpoint: actorExported,
      buyerCashByActorCurrency: actorCash,
    },
    actorsByTradePlanId: new Map([
      [FX_ID, { sellers: [{ intent: fx.selling, residualQuantity: 5 }],
        buyers: [{ intent: fx.buying, residualQuantity: 5, remainingBuyerSpend: 50 }] }],
      [DOMESTIC_ID, { sellers: [{ intent: dom.selling, residualQuantity: 5 }],
        buyers: [{ intent: dom.buying, residualQuantity: 5, remainingBuyerSpend: 50 }] }],
    ]),
    fxPairIdByTradePlanId: new Map([[FX_ID, fxRoute.pair]]),
  };
  const prepared = preparePhase7TradePlan(world, world.simulationConfig, planInput);
  const fxOrdinal = prepared.actorMatches.lots.findIndex(lot => lot.tradePlanId === FX_ID);
  if (fxOrdinal < 0 || prepared.actorMatches.lots.length !== 2) {
    throw new Error("fixture must match exactly one FX and one domestic lot");
  }
  const reservation = {
    tick: 7, requestId: "fx:req:mixed-7", payerKey: actorRefKey(fxBuyer),
    quote: quoteFx(world, fxRoute.pair,
      fxRoute.destination.settlementCurrencyId,
      fxRoute.source.settlementCurrencyId, 30, { maxInputAmount: 100 }),
  };
  const input: Phase7PreparedMixedExecutionInput = {
    tick: 7, planInput,
    termsByTradePlanId: new Map([[FX_ID, {
      sourceSellerNetUnitPrice: 3, transportFeePerUnitDest: 0.5,
      tariffPerUnitDest: 0.25, consumptionTaxPerUnitDest: 0.25,
    }]]),
    sameCurrencyTermsByTradePlanId: new Map([[DOMESTIC_ID, {
      sellerNetUnitPrice: 3, transportFeePerUnitDest: 0.5,
      tariffPerUnitDest: 0.25, consumptionTaxPerUnitDest: 0.25,
    }]]),
    fxReservationByLotOrdinal: new Map([[fxOrdinal, reservation]]),
    effectiveJurisdictionByRegion: new Map(
      [...world.regions].map(([id, region]) => [id, region.controllerStateId]),
    ),
    remainingCargoWeightByLink: new Map([
      [fxRoute.link.linkId, 50], [domesticRoute.link.linkId, 50],
    ]),
    priorTransactions: [],
    phase8MainIntents: [fx.selling, fx.buying, dom.selling, dom.buying],
  };
  return { world, input, fx, dom, fxOrdinal, fxRoute, domesticRoute };
}

describe("M5 #673 mixed prepared same-currency + FX execution", () => {
  it("commits both payment types in one deterministic ordered world and only real Phase-8 residuals", () => {
    const f = fixture();
    const first = executePreparedMixedCurrencyTradePlan(f.world, f.input);
    const replay = executePreparedMixedCurrencyTradePlan(f.world, f.input);
    expect(first.prepared.actorMatches.lots).toHaveLength(2);
    expect(first.committedLots).toHaveLength(2);
    expect(first.unfilledLotOrdinals).toEqual([]);
    expect(first.transactions.filter(tx => tx.type === "FX_INPUT")).toHaveLength(1);
    expect(first.transactions.filter(tx => tx.type === "FX_OUTPUT")).toHaveLength(1);
    expect(first.transactions.filter(tx => tx.type === "TRADE_GOODS_SALE")).toHaveLength(2);
    expect(first.transactions.filter(tx => tx.type === "SHIPMENT_DISPATCH")).toHaveLength(2);
    expect(first.world.shipments?.size).toBe(2);
    expect(first.transactions).toEqual(replay.transactions);
    expect(first.world.shipments).toEqual(replay.world.shipments);
    expect(first.phase8MainIntents).toEqual(replay.phase8MainIntents);
    for (const intent of f.input.phase8MainIntents) {
      const residual = first.phase8MainIntents.find(i => i.id === intent.id);
      expect(residual?.desiredQuantity).toBe(3);
      if (intent.side === "BUY") {
        expect(residual?.maxSpend).toBeLessThan(intent.maxSpend!);
      }
    }
    expect(f.world.shipments?.size).toBe(0);
    expect(f.input.priorTransactions).toEqual([]);
    expect([...f.input.remainingCargoWeightByLink.values()]).toEqual([50, 50]);
    expect([...first.remainingCargoWeightByLink.values()]).toEqual([48, 48]);
  });

  it.each([
    [8, 8, -1], [8, 8, 0], [8, 8, 1], [9, 9, -1], [9, 9, 0], [9, 9, 1],
    [8, 9, 1], [9, 8, 1],
  ])("conserves named domestic debit legs at matched cap %s, MAIN cap %s and tax delta %s", (matchedCap, mainCap, sign) => {
    const f = fixture();
    const buyer = { ...f.dom.buying, maxSpend: matchedCap };
    const planInput: Phase7PreparedTradePlanInput = {
      ...f.input.planInput,
      actorsByTradePlanId: new Map(f.input.planInput.actorsByTradePlanId).set(DOMESTIC_ID, {
        sellers: [{ intent: f.dom.selling, residualQuantity: 5 }],
        buyers: [{ intent: buyer, residualQuantity: 5, remainingBuyerSpend: matchedCap }],
      }),
    };
    const tax = 0.25 + sign * 2 ** -51;
    const input: Phase7PreparedMixedExecutionInput = {
      ...f.input, planInput,
      phase8MainIntents: f.input.phase8MainIntents.map(intent =>
        intent.id === buyer.id ? { ...buyer, maxSpend: mainCap } : intent),
      sameCurrencyTermsByTradePlanId: new Map(f.input.sameCurrencyTermsByTradePlanId)
        .set(DOMESTIC_ID, {
          sellerNetUnitPrice: 3, transportFeePerUnitDest: 0.5,
          tariffPerUnitDest: 0.25, consumptionTaxPerUnitDest: tax,
        }),
    };
    const worldBefore = structuredClone(f.world);
    const inputBefore = structuredClone(input);
    const prepared = preparePhase7TradePlan(f.world, f.world.simulationConfig, planInput);
    expect(prepared.actorMatches.lots.find(lot => lot.tradePlanId === DOMESTIC_ID)?.quantity).toBe(2);

    if (sign === 1 && (matchedCap === 8 || mainCap === 8)) {
      // The rounded gross is 8, but the four named debits total 8 + 2^-50.
      expect(6 + 1 + 0.5 + 2 * tax).toBe(8);
      expect(() => executePreparedMixedCurrencyTradePlan(f.world, input))
        .toThrow(matchedCap === 8
          ? /buyer destination-currency spend exceeds exact matched BUY intent budget/
          : /exceeds exact opening intent budget/);
    } else {
      const result = executePreparedMixedCurrencyTradePlan(f.world, input);
      const receipt = result.committedLots.find(lot => lot.buyerIntentId === buyer.id)!;
      expect(receipt.dispatchedQuantity).toBe(2);
      const rows = result.transactions.filter(tx =>
        tx.bundleId?.startsWith("tb:m5:7:" + DOMESTIC_ID + ":") &&
        ["TRADE_GOODS_SALE", "TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX"].includes(tx.type));
      expect(rows.map(tx => tx.moneyAmount).sort((a, b) => a! - b!))
        .toEqual([0.5, 2 * tax, 1, 6].sort((a, b) => a - b));
      const residual = result.phase8MainIntents.find(intent => intent.id === buyer.id)!.maxSpend!;
      expect(residual).toBeGreaterThanOrEqual(0);
      // Use exact dyadic units at this fixture's scale, not a rounded gross.
      const unit = 2 ** 50;
      const namedUnits = rows.reduce((sum, tx) => sum + BigInt(tx.moneyAmount! * unit), 0n);
      // Residual may have finer binary precision in the under-cap case.
      const maxResidual = Number(BigInt(mainCap * unit) - namedUnits) / unit;
      expect(residual).toBeLessThanOrEqual(maxResidual);
      if (mainCap === 9 && sign === 1) expect(residual).toBeLessThanOrEqual(1 - 2 ** -50);
    }
    expect(f.world).toEqual(worldBefore);
    expect(input).toEqual(inputBefore);
  });

  it("bounds Phase-8 MAIN cash by exact named FX debits, not their rounded total", () => {
    const f = fixture();
    const sourceCurrency = f.fxRoute.source.settlementCurrencyId;
    const destCurrency = f.fxRoute.destination.settlementCurrencyId;
    expect(sourceCurrency).not.toBe(destCurrency);
    const principal = quoteFx(f.world, f.fxRoute.pair, destCurrency, sourceCurrency, 6)
      .requiredInputAmountAtDesiredOutput;
    expect(principal).not.toBe(6);

    // Independent integer oracle for this bounded fixture. Every tested
    // amount is an exact multiple of 2^-53, including the tax perturbation.
    const units = (amount: number) => BigInt(amount * 2 ** 53);
    const sumUnits = (amounts: readonly number[]) =>
      amounts.reduce((sum, amount) => sum + units(amount), 0n);
    // Pick a downward-rounded witness from a fixed, tiny grid around the
    // original tax. This is arithmetic only, not a search over executions.
    // The grid works for either direction of the baseline non-unit FX rate.
    const witness = Array.from({ length: 17 }, (_, i) => 0.25 + (i - 8) * 2 ** -53)
      .map(tax => {
        const legs = [principal, 1, 0.5, 2 * tax];
        const cap = legs.reduce((sum, amount) => sum + amount, 0);
        return { tax, legs, cap, exact: sumUnits(legs) };
      }).find(item => item.exact > units(item.cap));
    expect(witness).toBeDefined();
    const { tax, legs, cap, exact } = witness!;
    expect(exact).toBeGreaterThan(units(cap));

    const withMainCap = (maxSpend: number): Phase7PreparedMixedExecutionInput => ({
      ...f.input,
      termsByTradePlanId: new Map(f.input.termsByTradePlanId).set(FX_ID, {
        ...f.input.termsByTradePlanId.get(FX_ID)!, consumptionTaxPerUnitDest: tax,
      }),
      // Matched authorization and physical wallet remain nonbinding.
      phase8MainIntents: f.input.phase8MainIntents.map(intent =>
        intent.id === f.fx.buying.id ? { ...intent, maxSpend } : intent),
    });
    const legal = withMainCap(cap + 1);
    const illegal = withMainCap(cap);
    const before = structuredClone({ world: f.world, legal, illegal });
    const result = executePreparedMixedCurrencyTradePlan(f.world, legal);
    const receipt = result.committedLots.find(lot => lot.buyerIntentId === f.fx.buying.id)!;
    expect(receipt.dispatchedQuantity).toBe(2);
    const rows = result.transactions.filter(tx =>
      tx.type === "FX_INPUT" || (tx.bundleId?.startsWith("tb:m5fx:7:" + FX_ID + ":") &&
        ["TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX"].includes(tx.type)));
    expect(rows.map(tx => tx.type)).toEqual([
      "FX_INPUT", "TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX",
    ]);
    expect(rows.map(tx => tx.currencyId)).toEqual(Array(4).fill(destCurrency));
    expect(rows.map(tx => tx.moneyAmount)).toEqual(legs);
    expect(receipt.buyerDebitAmountsDest).toEqual(legs);
    expect(receipt.buyerTotalDebitDest).toBe(cap);
    const output = result.transactions.filter(tx => tx.type === "FX_OUTPUT");
    expect(output).toHaveLength(1);
    expect(output[0]?.currencyId).toBe(sourceCurrency);
    expect(output[0]?.moneyAmount).toBe(6);
    const residual = result.phase8MainIntents.find(intent => intent.id === f.fx.buying.id)!.maxSpend!;
    expect(residual).toBeGreaterThan(0);
    expect(sumUnits(rows.map(tx => tx.moneyAmount!)) + units(residual))
      .toBeLessThanOrEqual(units(cap + 1));
    expect(residual).toBeLessThan(1);

    // Continue the SAME paid FX dispatch through the real local MAIN handler
    // and physical settlement in a canonical tick. The baseline border
    // destination has no ProductionUnit; use a distinct resident cohort.
    // Keep the original FX route and precision witness unchanged.
    const participants = new Set([
      f.fxRoute.seller.cohortId, f.fxRoute.buyer.cohortId, f.fxRoute.receiver.cohortId,
      f.domesticRoute.seller.cohortId, f.domesticRoute.buyer.cohortId,
      f.domesticRoute.receiver.cohortId,
    ]);
    const localCohort = [...f.world.cohorts.values()].find(cohort =>
      cohort.seed.regionKey === f.fxRoute.destination.seed.key &&
      !participants.has(cohort.cohortId));
    expect(localCohort).toBeDefined();
    const localSeller: MarketIntent = {
      id: createMarketIntentId("mi:7:fx-continuation:sell"),
      actor: { type: "COHORT", cohortId: localCohort!.cohortId },
      regionId: f.fxRoute.destination.regionId, goodId: GOOD, side: "SELL",
      purpose: "INVENTORY_REBALANCE", desiredQuantity: 4, minimumReserveQuantity: 0,
      inventoryBucket: "GENERAL", sourcePlanId: "plan:7:fx-continuation:sell",
    };
    const market = [...f.world.markets.values()].find(candidate =>
      candidate.seed.regionKey === f.fxRoute.destination.seed.key)!;
    expect(market).toBeDefined();
    const opening: WorldState = {
      ...f.world, cohorts: new Map(f.world.cohorts)
        .set(localCohort!.cohortId, {
          ...localCohort!, householdInventory: new Map(localCohort!.householdInventory).set(GOOD, 4),
        }),
    };
    const openingSnapshot = structuredClone(opening);
    const clear = createPhase8Handler({
      enforceLiveWalletBudgets: true,
      taxPolicy: { getConsumptionTaxRate: () => 0, getCollectionEfficiency: () => 1 },
      getFixtureIntents: (_world, context) => {
        const buyer = context.phase7MainIntents?.find(i => i.id === f.fx.buying.id);
        expect(buyer?.maxSpend).toBe(residual);
        expect(buyer?.desiredQuantity).toBe(3);
        return [localSeller, buyer!];
      },
    });
    let phase8Opening: WorldState | undefined;
    const run = () => executeM5PreparedTradeTick(
      opening, 7, (world, context, pending) => {
        if (context.phase === 1) return {
          ...context, effectiveJurisdictionByRegion: new Map(
            [...world.regions].map(([id, region]) => [id, region.controllerStateId])),
        };
        if (context.phase === 6) return {
          ...context, marketPrices: new Map(context.marketPrices)
            .set(marketPriceKey(market.marketId, GOOD), 1),
        };
        if (context.phase !== 8) return context;
        phase8Opening = world;
        const cleared = clear(world, context, pending);
        // This prepared-tick fixture owns its handler. Use the real settlement
        // bundle constructor here, before returning the journal to the runner,
        // rather than reconstructing a receipt after the tick has finished.
        const counter = { value: 0 };
        const postings = cleared.marketAllocations.flatMap(allocation => {
          const bundle = executeMarketSettlement(allocation, context.tick, 8, counter);
          return bundle.consumptionTaxTransaction
            ? [bundle.marketSaleTransaction, bundle.consumptionTaxTransaction]
            : [bundle.marketSaleTransaction];
        });
        return { ...cleared, transactions: [...cleared.transactions, ...postings] };
      },
      (phase, world, context) => phase === 8
        ? applyMarketSettlementTransition(world, context) : world,
      (_world, context) => ({
        ...legal, tick: context.tick, priorTransactions: context.transactions,
        effectiveJurisdictionByRegion: context.effectiveJurisdictionByRegion,
      }),
    );
    const continued = run();
    expect(continued.phaseTrace).toEqual([...Array(16).keys()]);
    expect(continued.reconciliationErrors).toBeNull();
    expect(continued.phaseBoundaryError).toBeUndefined();
    expect(continued.context.marketAllocations).toHaveLength(1);
    const allocation = continued.context.marketAllocations[0]!;
    expect(allocation.buyerIntentId).toBe(f.fx.buying.id);
    expect(allocation.sellerIntentId).toBe(localSeller.id);
    expect(allocation.quantity).toBe(residual);
    const mainRows = continued.context.transactions.filter(tx => tx.phase === 8);
    expect(mainRows).toHaveLength(1);
    const sale = mainRows[0]!;
    expect(sale).toMatchObject({
      type: "MARKET_SALE", source: f.fx.buying.actor, destination: localSeller.actor,
      currencyId: destCurrency, goodId: GOOD, quantity: residual, moneyAmount: residual,
    });
    expect(sale.bundleId).toBe(`tb:${JSON.stringify([
      7, 8, allocation.pass, allocation.marketId, allocation.regionId,
      allocation.goodId, allocation.marketCurrencyId, allocation.sellerIntentId,
      allocation.buyerIntentId, allocation.id,
    ])}`);
    const continuedFxRows = continued.context.transactions.filter(tx =>
      tx.type === "FX_INPUT" || (tx.bundleId?.startsWith("tb:m5fx:7:" + FX_ID + ":") &&
        ["TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX"].includes(tx.type)));
    expect(continuedFxRows.map(tx => tx.moneyAmount)).toEqual(legs);
    expect(continuedFxRows.map(tx => tx.currencyId)).toEqual(Array(4).fill(destCurrency));
    const actualFxUnits = sumUnits(continuedFxRows.map(tx => tx.moneyAmount!));
    expect(actualFxUnits + units(sale.moneyAmount!)).toBeLessThanOrEqual(units(cap + 1));
    expect(actualFxUnits + units(1)).toBeGreaterThan(units(cap + 1));
    expect(phase8Opening).toBeDefined();
    const buyerCash = readActorWallet(phase8Opening!, f.fx.buying.actor).get(destCurrency)!;
    const sellerCash = readActorWallet(phase8Opening!, localSeller.actor).get(destCurrency)!;
    expect(buyerCash).toBeGreaterThan(3); // cash must not be the binding limit
    expect(readActorWallet(continued.world, f.fx.buying.actor).get(destCurrency))
      .toBe(buyerCash - residual);
    expect(readActorWallet(continued.world, localSeller.actor).get(destCurrency))
      .toBe(sellerCash + residual);
    const buyerStock = readMarketActorInventory(phase8Opening!, f.fx.buying.actor,
      "GENERAL", "buyer").get(GOOD) ?? 0;
    expect(readMarketActorInventory(continued.world, f.fx.buying.actor, "GENERAL", "buyer")
      .get(GOOD)).toBe(buyerStock + residual);
    expect(readMarketActorInventory(continued.world, localSeller.actor, "GENERAL")
      .get(GOOD)).toBe(4 - residual);
    const replay = run();
    expect(continued.context.marketAllocations).toEqual(replay.context.marketAllocations);
    expect(continued.context.transactions).toEqual(replay.context.transactions);
    expect(opening).toEqual(openingSnapshot);

    // The same real dispatch fits the rounded total exactly, but the
    // opening MAIN envelope cannot authorize its positive exact excess.
    expect(() => executePreparedMixedCurrencyTradePlan(f.world, illegal))
      .toThrow(/exceeds exact opening intent budget/);
    expect({ world: f.world, legal, illegal }).toEqual(before);
  });

  it("keeps one autonomous household BUY envelope across paid FX and MAIN journal rows", () => {
    const { opening: initial, options } = createM5PreviewScenario();
    const destination = [...initial.regions.values()].find(region =>
      region.seed.key === "region:b4-chokepoint")!;
    expect(destination).toBeDefined();
    const iron = "good:iron" as GoodId;
    const currency = destination.settlementCurrencyId;
    const buyer = [...initial.cohorts.values()].find(cohort =>
      cohort.seed.regionKey === destination.seed.key)!;
    expect(buyer).toBeDefined();
    const actor: ActorRef = { type: "COHORT", cohortId: buyer.cohortId };
    const cap = 10_000;
    const funded = { ...buyer, wallet: new Map(buyer.wallet).set(currency, 100_000) };
    // Retain the real local closing seller but remove competing destination
    // INPUT procurement in this detached fixture. The household cannot buy
    // in Phase 4; the remaining two units are available to local MAIN.
    const opening: WorldState = {
      ...initial,
      cohorts: new Map(initial.cohorts).set(buyer.cohortId, funded),
      productionUnits: new Map([...initial.productionUnits].filter(([, unit]) =>
        unit.seed.regionKey !== destination.seed.key || unit.status !== "ACTIVE")),
    };
    const before = structuredClone(opening);
    const closingSeller = [...opening.productionUnits.values()].find(unit =>
      unit.seed.regionKey === destination.seed.key && unit.status === "CLOSING")!;
    expect(closingSeller).toBeDefined();
    const seller: ActorRef = { type: "PRODUCTION_UNIT", productionUnitId: closingSeller.productionUnitId };
    // Force a partial import through the actual infrastructure/cargo authority:
    // 150 * 0.85 / 32 = 3.984375, strictly below the 10-unit household demand.
    expect(options.infrastructureFactors.size).toBe(1);
    const partialOptions = {
      ...options,
      infrastructureFactors: new Map([...options.infrastructureFactors].map(
        ([linkId]) => [linkId, 1 / 32] as const)),
    };
    const intent: MarketIntent = {
      id: createMarketIntentId("mi:m5-fx-main-autonomous-household"),
      actor, regionId: destination.regionId, goodId: iron, side: "BUY",
      purpose: "CONSUMPTION", desiredQuantity: 10, maxSpend: cap,
      inventoryBucket: "GENERAL", sourcePlanId: "plan:m5-fx-main-autonomous-household",
    };
    const upstream: PhaseHandler = (world, context) => {
      if (context.phase === 1) return {
        ...context, effectiveJurisdictionByRegion: new Map(
          [...world.regions].map(([id, region]) => [id, region.controllerStateId] as const)),
      };
      return context.phase === 2 ? { ...context, householdMarketIntents: [intent] } : context;
    };
    let before8: WorldState | undefined;
    let after8: WorldState | undefined;
    const run = () => executeM5AutonomousRegionalTradeTick(
      opening, M5_PREVIEW_TICK, upstream, (_phase, world) => world,
      partialOptions, (phase, prior, next) => {
        if (phase === 8) { before8 = prior; after8 = next; }
      },
    );
    const result = run();
    expect(result.phaseTrace).toEqual([...Array(16).keys()]);
    expect(result.phaseBoundaryError).toBeUndefined();
    expect(result.reconciliationErrors).toBeNull();
    const paid = (result.context.phase7CommittedLots ?? []).filter(lot =>
      lot.buyerIntentId === intent.id);
    expect(paid.length).toBeGreaterThan(0);
    const imported = paid.reduce((total, lot) => total + lot.dispatchedQuantity, 0);
    expect(imported, "positive partial import").toBeGreaterThan(0);
    expect(imported, "cargo cap must leave household demand").toBeLessThan(intent.desiredQuantity);
    expect(imported).toBeLessThanOrEqual(3.984375);
    const residual = result.context.phase7MainIntents!.find(item => item.id === intent.id)!;
    expect(residual, "household residual must survive Phase 7").toBeDefined();
    expect(residual.desiredQuantity).toBeGreaterThan(0);
    expect(residual.maxSpend).toBeGreaterThan(0);
    expect(before8).toBeDefined();
    expect(after8).toBeDefined();
    const sellerResidual = result.context.phase7MainIntents!.find(item =>
      item.side === "SELL" && item.goodId === iron && actorRefKey(item.actor) === actorRefKey(seller))!;
    expect(sellerResidual, "local closing SELL must survive Phase 7").toBeDefined();
    expect(sellerResidual.desiredQuantity).toBeGreaterThan(0);
    expect(readMarketActorInventory(before8!, seller, "INPUT").get(iron) ?? 0)
      .toBeGreaterThan(0);
    const local = result.context.marketAllocations.filter(allocation =>
      allocation.buyerIntentId === intent.id);
    expect(local.length, "positive residual demand and local seller must clear").toBeGreaterThan(0);
    expect(local.every(allocation => allocation.sellerIntentId === sellerResidual.id)).toBe(true);
    expect(local.every(allocation => allocation.quantity > 0)).toBe(true);
    const outgoing = result.context.transactions.filter(tx =>
      tx.source !== undefined && actorRefKey(tx.source) === actorRefKey(actor) &&
      tx.currencyId === currency);
    const fx = outgoing.filter(tx => tx.phase === 7 &&
      ["FX_INPUT", "TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX"].includes(tx.type));
    const main = outgoing.filter(tx => tx.phase === 8 &&
      ["MARKET_SALE", "CONSUMPTION_TAX"].includes(tx.type));
    expect(fx.filter(tx => tx.type === "FX_INPUT")).toHaveLength(paid.length);
    expect(main.filter(tx => tx.type === "MARKET_SALE")).toHaveLength(local.length);
    expect(outgoing.filter(tx => tx.phase === 4)).toHaveLength(0);
    expect(fx.map(tx => tx.moneyAmount).sort((a, b) => a! - b!))
      .toEqual(paid.flatMap(lot => [...lot.buyerDebitAmountsDest!]).sort((a, b) => a - b));

    // Independent exact integer oracle: units of the smallest positive
    // binary64 value. No tolerance, production helper or rounded sum.
    const bits = new DataView(new ArrayBuffer(8));
    const units = (amount: number): bigint => {
      expect(Number.isFinite(amount) && amount >= 0).toBe(true);
      bits.setFloat64(0, amount);
      const word = bits.getBigUint64(0);
      const exponent = Number((word >> 52n) & 0x7ffn);
      const fraction = word & ((1n << 52n) - 1n);
      return exponent === 0 ? fraction : ((1n << 52n) | fraction) << BigInt(exponent - 1);
    };
    const sum = (rows: typeof outgoing) =>
      rows.reduce((total, tx) => total + units(tx.moneyAmount!), 0n);
    const exactImported = paid.reduce((total, lot) => total + units(lot.dispatchedQuantity), 0n);
    const exactLocal = local.reduce((total, allocation) => total + units(allocation.quantity), 0n);
    expect(exactImported + units(residual.desiredQuantity)).toBeLessThanOrEqual(units(intent.desiredQuantity));
    expect(exactLocal).toBeLessThanOrEqual(units(residual.desiredQuantity));
    expect(exactImported + exactLocal).toBeLessThanOrEqual(units(intent.desiredQuantity));
    expect(sum(fx) + units(residual.maxSpend!)).toBeLessThanOrEqual(units(cap));
    expect(sum(main)).toBeLessThanOrEqual(units(residual.maxSpend!));
    expect(sum(fx) + sum(main)).toBeLessThanOrEqual(units(cap));
    expect(before8).toBeDefined();
    expect(after8).toBeDefined();
    const cash = (world: WorldState) => readActorWallet(world, actor).get(currency)!;
    const inventory = (world: WorldState) =>
      readMarketActorInventory(world, actor, "GENERAL", "buyer").get(iron) ?? 0;
    expect(cash(before8!) - cash(after8!)).toBeCloseTo(
      main.reduce((total, tx) => total + tx.moneyAmount!, 0), 7);
    expect(inventory(after8!) - inventory(before8!)).toBeCloseTo(
      local.reduce((total, allocation) => total + allocation.quantity, 0), 7);
    const sales = main.filter(tx => tx.type === "MARKET_SALE");
    expect(sales.every(tx => tx.destination !== undefined &&
      actorRefKey(tx.destination) === actorRefKey(seller) && tx.goodId === iron)).toBe(true);
    expect(sales.reduce((total, tx) => total + units(tx.quantity!), 0n)).toBe(exactLocal);
    const sellerStock = (world: WorldState) =>
      readMarketActorInventory(world, seller, "INPUT").get(iron) ?? 0;
    const sellerCash = (world: WorldState) => readActorWallet(world, seller).get(currency) ?? 0;
    expect(sellerStock(before8!) - sellerStock(after8!)).toBeCloseTo(
      local.reduce((total, allocation) => total + allocation.quantity, 0), 7);
    expect(sellerCash(after8!) - sellerCash(before8!)).toBeCloseTo(
      sales.reduce((total, tx) => total + tx.moneyAmount!, 0), 7);
    const replay = run();
    expect(replay.context.transactions).toEqual(result.context.transactions);
    expect(replay.context.phase7CommittedLots).toEqual(result.context.phase7CommittedLots);
    expect(replay.world.cohorts).toEqual(result.world.cohorts);
    expect(opening).toEqual(before);
  });

  it.each([false, true])("rejects a corrupt FX receipt (clipped=%s) atomically", clipped => {
    const f = fixture();
    const prepared = preparePhase7TradePlan(f.world, f.world.simulationConfig, f.input.planInput);
    const lot = prepared.actorMatches.lots[f.fxOrdinal]!;
    const opportunity = f.input.planInput.opportunities.find(q => q.planId === FX_ID)!;
    const input: Phase7PreparedMixedExecutionInput = {
      ...f.input,
      quotedFxTermsByLotOrdinal: new Map([[f.fxOrdinal, {
        terms: f.input.termsByTradePlanId.get(FX_ID)!,
        buyerDebitDest: lot.quantity * opportunity.landedGrossUnitCostDest,
      }]]),
      remainingCargoWeightByLink: new Map(f.input.remainingCargoWeightByLink)
        .set(f.fxRoute.link.linkId, clipped ? lot.quantity / 2 : 50),
    };
    const control = executePreparedMixedCurrencyTradePlan(f.world, input);
    const receipt = control.committedLots.find(r => r.buyerIntentId === f.fx.buying.id)!;
    expect(receipt.dispatchedQuantity).toBe(clipped ? lot.quantity / 2 : lot.quantity);
    const before = structuredClone({ world: f.world, input });
    const realDispatch = crossCurrencyDispatch.settleCrossCurrencyTradeDispatch;
    const spy = vi.spyOn(crossCurrencyDispatch, "settleCrossCurrencyTradeDispatch")
      .mockImplementation((world, request) => {
        const result = realDispatch(world, request);
        if (!result) return result;
        // Full fill: corrupt both totals consistently, leaving only the frozen
        // full quote check to catch the mismatch. Clipped fill: corrupt sizing
        // alone so the actual journal-to-sizing check must catch the mismatch.
        const newTransactions = clipped ? result.newTransactions :
          result.newTransactions.map(tx => tx.type === "FX_INPUT"
            ? { ...tx, moneyAmount: tx.moneyAmount! + 1 } : tx);
        return {
          ...result, newTransactions,
          transactions: [...request.priorTransactions, ...newTransactions],
          sizing: {
            ...result.sizing, buyerGrossDebitDest: result.sizing.buyerGrossDebitDest + 1,
          },
        };
      });
    try {
      expect(() => executePreparedMixedCurrencyTradePlan(f.world, input))
        .toThrow(/actual destination buyer cash debit contradicts FX receipt/);
      expect(spy).toHaveBeenCalledTimes(1);
      expect({ world: f.world, input }).toEqual(before);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(["wrong payer", "wrong recipient", "offset amounts", "different journal"] as const)(
    "authenticates named FX and domestic payments against real dispatch: %s", corruption => {
      for (const fx of [true, false]) {
        const f = fixture();
        const control = executePreparedMixedCurrencyTradePlan(f.world, f.input);
        expect(control.committedLots).toHaveLength(2);
        const before = structuredClone({ world: f.world, input: f.input });
        const seller = fx ? f.fx.selling.actor : f.dom.selling.actor;
        const corrupt = <T extends { readonly newTransactions: readonly EconomicTransaction[];
          readonly transactions: readonly EconomicTransaction[] }>(
          result: T, prior: readonly EconomicTransaction[],
        ): T => {
          const fee = result.newTransactions.find(tx => tx.type === "TRANSPORT_FEE")!;
          const tariff = result.newTransactions.find(tx => tx.type === "IMPORT_TARIFF")!;
          expect(fee.moneyAmount).toBeGreaterThan(0.25);
          expect(tariff.moneyAmount).toBeGreaterThan(0.25);
          expect(actorRefKey(fee.source!)).not.toBe(actorRefKey(seller));
          expect(actorRefKey(fee.destination!)).not.toBe(actorRefKey(seller));
          const newTransactions = result.newTransactions.map(tx => {
            if (tx === fee) {
              if (corruption === "wrong payer" || corruption === "different journal") {
                return { ...tx, source: seller };
              }
              if (corruption === "wrong recipient") return { ...tx, destination: seller };
              return { ...tx, moneyAmount: tx.moneyAmount! + 0.25, amount: tx.amount + 0.25 };
            }
            if (tx === tariff && corruption === "offset amounts") {
              return { ...tx, moneyAmount: tx.moneyAmount! - 0.25, amount: tx.amount - 0.25 };
            }
            return tx;
          });
          // These corruptions preserve the actual total and cardinality.
          expect(newTransactions.reduce((sum, tx) => sum + (tx.moneyAmount ?? 0), 0))
            .toBeCloseTo(result.newTransactions.reduce((sum, tx) => sum + (tx.moneyAmount ?? 0), 0), 12);
          return { ...result, newTransactions, transactions: corruption === "different journal"
            ? result.transactions : [...prior, ...newTransactions] };
        };
        const realFx = crossCurrencyDispatch.settleCrossCurrencyTradeDispatch;
        const realDomestic = sameCurrencyDispatch.settleSameCurrencyTradeDispatch;
        const spy = fx
          ? vi.spyOn(crossCurrencyDispatch, "settleCrossCurrencyTradeDispatch")
            .mockImplementation((world, request) => {
              const result = realFx(world, request);
              return result && corrupt(result, request.priorTransactions);
            })
          : vi.spyOn(sameCurrencyDispatch, "settleSameCurrencyTradeDispatch")
            .mockImplementation((world, request) => corrupt(
              realDomestic(world, request), request.priorTransactions));
        try {
          expect(() => executePreparedMixedCurrencyTradePlan(f.world, f.input))
            .toThrow(corruption === "different journal"
              ? /committed journal is not the exact prior prefix plus new dispatch rows/
              : /committed named payment does not match frozen dispatch leg/);
          expect(spy).toHaveBeenCalledTimes(1);
          expect({ world: f.world, input: f.input }).toEqual(before);
        } finally {
          spy.mockRestore();
        }
        const retry = executePreparedMixedCurrencyTradePlan(f.world, f.input);
        expect(retry.transactions).toEqual(control.transactions);
        expect(retry.world).toEqual(control.world);
        expect(retry.phase8MainIntents).toEqual(control.phase8MainIntents);
      }
    },
  );

  it.each(["extra loss", "missing loss", "duplicate loss", "wrong loss owner",
    "wrong dispatch amount", "restored capacity", "unrelated capacity",
    "persisted FX shipment quantity", "persisted domestic shipment quantity",
    "persisted FX shipment travel time", "persisted domestic shipment travel time",
    "returned FX shipment quantity"] as const)(
    "authenticates physical FX and domestic receipts against real dispatch: %s", corruption => {
      const branches = corruption.startsWith("persisted FX") || corruption === "returned FX shipment quantity"
        ? [true] : corruption.startsWith("persisted domestic") ? [false] : [true, false];
      for (const fx of branches) {
        const f = fixture();
        const lossRate = corruption === "extra loss" ? 0 : 0.125;
        const links = new Map(f.world.transportLinks);
        for (const id of [f.fxRoute.link.linkId, f.domesticRoute.link.linkId]) {
          const link = links.get(id)!;
          links.set(id, { ...link, seed: { ...link.seed, routinePhysicalLossRate: lossRate } });
        }
        const weight = 2;
        const opening: WorldState = { ...f.world, transportLinks: links,
          definitionRegistry: { ...f.world.definitionRegistry, goods: {
            ...f.world.definitionRegistry.goods, [GOOD]: {
              ...f.world.definitionRegistry.goods[GOOD]!, cargoWeightPerUnit: weight,
            },
          } },
        };
        const input: Phase7PreparedMixedExecutionInput = { ...f.input,
          planInput: { ...f.input.planInput, opportunities: f.input.planInput.opportunities.map(q =>
            ({ ...q, cargoWeightPerUnit: weight })) },
          remainingCargoWeightByLink: new Map(f.input.remainingCargoWeightByLink)
            .set(f.fxRoute.link.linkId, weight),
        };
        const control = executePreparedMixedCurrencyTradePlan(opening, input);
        expect(control.committedLots).toHaveLength(2);
        expect(control.committedLots.find(l => l.buyerIntentId === f.fx.buying.id)!
          .dispatchedQuantity).toBe(1);
        expect(control.transactions.filter(tx => tx.type === "GOODS_TRANSPORT_LOSS"))
          .toHaveLength(lossRate ? 2 : 0);
        const before = structuredClone({ opening, input });
        const corrupt = <T extends { readonly newTransactions: readonly EconomicTransaction[];
          readonly transactions: readonly EconomicTransaction[];
          readonly world: WorldState;
          readonly remainingCargoWeightByLink: ReadonlyMap<TransportLinkId, number> }>(
          result: T, prior: readonly EconomicTransaction[],
          previousCapacity: ReadonlyMap<TransportLinkId, number>, linkId: TransportLinkId,
        ): T => {
          const dispatch = result.newTransactions.find(tx => tx.type === "SHIPMENT_DISPATCH")!;
          const loss = result.newTransactions.find(tx => tx.type === "GOODS_TRANSPORT_LOSS");
          const rows = [...result.newTransactions];
          const capacity = new Map(result.remainingCargoWeightByLink);
          if (corruption.startsWith("persisted ")) {
            const shipment = [...result.world.shipments!.values()].find(s => s.transportLinkId === linkId)!;
            expect(shipment).toBeDefined();
            const shipments = new Map(result.world.shipments).set(shipment.id,
              corruption.endsWith("quantity")
                ? { ...shipment, quantity: shipment.quantity + 0.125 }
                : { ...shipment, travelTicksAtDispatch: shipment.travelTicksAtDispatch! + 1 });
            return { ...result, world: { ...result.world, shipments } };
          } else if (corruption === "extra loss") {
            expect(loss).toBeUndefined();
            const { destination, ...physical } = dispatch;
            rows.push({ ...physical, type: "GOODS_TRANSPORT_LOSS",
              transactionId: createTransactionId(dispatch.transactionId + ":forged-loss"),
              source: destination!, quantity: 0.125, amount: 0.125 });
          } else if (corruption === "missing loss") {
            expect(loss).toBeDefined();
            rows.splice(rows.indexOf(loss!), 1);
          } else if (corruption === "duplicate loss") {
            expect(loss).toBeDefined();
            rows.push({ ...loss!, transactionId: createTransactionId(loss!.transactionId + ":duplicate") });
          } else if (corruption === "wrong loss owner") {
            expect(loss).toBeDefined();
            rows[rows.indexOf(loss!)] = { ...loss!, source: dispatch.source! };
          } else if (corruption === "wrong dispatch amount") {
            rows[rows.indexOf(dispatch)] = { ...dispatch, amount: dispatch.amount + 0.125 };
          } else if (corruption === "restored capacity") {
            capacity.set(linkId, previousCapacity.get(linkId)!);
          } else {
            const other = [...capacity.keys()].find(id => id !== linkId)!;
            capacity.set(other, capacity.get(other)! + 1);
          }
          return { ...result, newTransactions: rows, transactions: [...prior, ...rows],
            remainingCargoWeightByLink: capacity };
        };
        const realFx = crossCurrencyDispatch.settleCrossCurrencyTradeDispatch;
        const realDomestic = sameCurrencyDispatch.settleSameCurrencyTradeDispatch;
        const spy = fx
          ? vi.spyOn(crossCurrencyDispatch, "settleCrossCurrencyTradeDispatch")
            .mockImplementation((world, request) => {
              const result = realFx(world, request);
              if (result && corruption === "returned FX shipment quantity") {
                return { ...result, shipment: { ...result.shipment,
                  quantity: result.shipment.quantity + 0.125 } };
              }
              return result && corrupt(result, request.priorTransactions,
                request.remainingCargoWeightByLink, request.transportLinkId);
            })
          : vi.spyOn(sameCurrencyDispatch, "settleSameCurrencyTradeDispatch")
            .mockImplementation((world, request) => corrupt(realDomestic(world, request),
              request.priorTransactions, request.remainingCargoWeightByLink, request.shipment.transportLinkId));
        try {
          const expectedRefusal = corruption.startsWith("persisted ") && corruption.endsWith("quantity")
            ? `Phase-7 prepared FX execution: committed ${fx ? "FX" : "domestic"} shipment, owner or journal does not match prepared lot`
            : corruption.endsWith("travel time") || corruption === "returned FX shipment quantity"
              ? "Phase-7 prepared FX execution: committed physical shipment does not match frozen dispatch"
              : /committed (physical journal|cargo capacity|physical shipment) does not match frozen dispatch/;
          expect(() => executePreparedMixedCurrencyTradePlan(opening, input))
            .toThrow(expectedRefusal);
          expect(spy).toHaveBeenCalledTimes(1);
          expect({ opening, input }).toEqual(before);
        } finally {
          spy.mockRestore();
        }
        expect(executePreparedMixedCurrencyTradePlan(opening, input)).toEqual(control);
      }
    },
  );

  it("rejects a corrupt frozen full FX lot quote before settlement", () => {
    const f = fixture();
    const prepared = preparePhase7TradePlan(f.world, f.world.simulationConfig, f.input.planInput);
    const lot = prepared.actorMatches.lots[f.fxOrdinal]!;
    const opportunity = f.input.planInput.opportunities.find(q => q.planId === FX_ID)!;
    const input: Phase7PreparedMixedExecutionInput = {
      ...f.input,
      quotedFxTermsByLotOrdinal: new Map([[f.fxOrdinal, {
        terms: f.input.termsByTradePlanId.get(FX_ID)!,
        buyerDebitDest: lot.quantity * opportunity.landedGrossUnitCostDest + 1,
      }]]),
    };
    const before = structuredClone({ world: f.world, input });
    const spy = vi.spyOn(crossCurrencyDispatch, "settleCrossCurrencyTradeDispatch");
    try {
      expect(() => executePreparedMixedCurrencyTradePlan(f.world, input))
        .toThrow(/lot-specific buyer debits disagree with accepted aggregate reservation/);
      expect(spy).not.toHaveBeenCalled();
      expect({ world: f.world, input }).toEqual(before);
    } finally {
      spy.mockRestore();
    }
  });

  it("preserves the FX-only guard and rejects missing or wrongly indexed FX promises", () => {
    const f = fixture();
    expect(() => executePreparedCrossCurrencyTradePlan(f.world, f.input))
      .toThrow(/domestic lot requires/);
    expect(() => executePreparedMixedCurrencyTradePlan(f.world, {
      ...f.input, fxReservationByLotOrdinal: new Map(),
    })).toThrow(/lot-specific FX reservation/);
    const domesticOrdinal = f.fxOrdinal === 0 ? 1 : 0;
    expect(() => executePreparedMixedCurrencyTradePlan(f.world, {
      ...f.input, fxReservationByLotOrdinal: new Map([
        ...f.input.fxReservationByLotOrdinal, [domesticOrdinal,
          f.input.fxReservationByLotOrdinal.get(f.fxOrdinal)!],
      ]),
    })).toThrow(/domestic-bound FX lot reservation/);
    expect(f.world.shipments?.size).toBe(0);
  });

  it("fails closed on a malformed domestic quote without exposing an earlier staged FX trade", () => {
    const f = fixture();
    const badQuotes = new Map(f.input.sameCurrencyTermsByTradePlanId);
    badQuotes.set(DOMESTIC_ID, {
      ...badQuotes.get(DOMESTIC_ID)!, consumptionTaxPerUnitDest: 0,
    });
    const beforeFxCash = [...readActorWallet(
      f.world, f.fx.buying.actor)];
    const beforeGoods = readMarketActorInventory(
      f.world, f.dom.selling.actor, "GENERAL").get(GOOD);
    expect(() => executePreparedMixedCurrencyTradePlan(f.world, {
      ...f.input, sameCurrencyTermsByTradePlanId: badQuotes,
    })).toThrow(/domestic charges disagree/);
    expect([...readActorWallet(f.world, f.fx.buying.actor)]).toEqual(beforeFxCash);
    expect(readMarketActorInventory(f.world, f.dom.selling.actor, "GENERAL").get(GOOD))
      .toBe(beforeGoods);
    expect(f.world.shipments?.size).toBe(0);
    expect(f.input.priorTransactions).toEqual([]);
  });

  it("does not charge or shrink FX MAIN intents when FX is unfillable but domestic settles", () => {
    const f = fixture();
    const promised = f.input.fxReservationByLotOrdinal.get(f.fxOrdinal)!;
    const exhausted = {
      ...promised, quote: {
        ...promised.quote, feasibleOutputAmount: 0,
        requiredInputForFeasibleOutput: 0,
      },
    };
    const result = executePreparedMixedCurrencyTradePlan(f.world, {
      ...f.input, fxReservationByLotOrdinal: new Map([[f.fxOrdinal, exhausted]]),
    });
    expect(result.unfilledLotOrdinals).toEqual([f.fxOrdinal]);
    expect(result.committedLots).toHaveLength(1);
    expect(result.transactions.some(tx => tx.type === "FX_INPUT")).toBe(false);
    expect(result.phase8MainIntents.find(i => i.id === f.fx.buying.id)?.desiredQuantity)
      .toBe(5);
    expect(result.phase8MainIntents.find(i => i.id === f.dom.buying.id)?.desiredQuantity)
      .toBe(3);
    expect(f.world.shipments?.size).toBe(0);
  });
});


/**
 * Two DISTINCT buy intents of one physical actor can receive two matched lots
 * from ONE FX route/good candidate. The actor wallet and directed link are
 * shared stocks, never duplicated per buyer intent or per shipment ID.
 * Planning budgets here deliberately reflect the earlier tick; execution
 * must re-check tighter LIVE cash/cargo rather than trusting that preview.
 */
function sharedBuyerAndRouteFixture() {
  const f = fixture();
  const secondBuyer: MarketIntent = {
    ...f.fx.buying,
    id: createMarketIntentId("mi:7:fx:buyer-second"),
    sourcePlanId: "plan:7:fx:buyer-second",
  };
  const fxActors = f.input.planInput.actorsByTradePlanId.get(FX_ID)!;
  const planInput: Phase7PreparedTradePlanInput = {
    ...f.input.planInput,
    opportunities: f.input.planInput.opportunities.filter(q => q.planId === FX_ID),
    actorsByTradePlanId: new Map([[FX_ID, {
      ...fxActors,
      buyers: [...fxActors.buyers, {
        intent: secondBuyer, residualQuantity: 5, remainingBuyerSpend: 50,
      }],
    }]]),
  };
  const prepared = preparePhase7TradePlan(f.world, f.world.simulationConfig, planInput);
  const fxLots = prepared.actorMatches.lots.map((lot, ordinal) => ({ lot, ordinal }))
    .filter(({ lot }) => lot.tradePlanId === FX_ID);
  if (fxLots.length !== 2 || fxLots.some(({ lot }) => lot.quantity !== 1)) {
    throw new Error("shared-buyer fixture requires two real one-unit FX lots");
  }
  const initialReservation = f.input.fxReservationByLotOrdinal.get(f.fxOrdinal)!;
  const input: Phase7PreparedMixedExecutionInput = {
    ...f.input,
    planInput,
    phase8MainIntents: [f.fx.selling, f.fx.buying, secondBuyer],
    fxReservationByLotOrdinal: new Map(fxLots.map(({ ordinal }) =>
      [ordinal, {
        ...initialReservation,
        requestId: "fx:req:shared-buyer:" + ordinal,
      }])),
  };
  return { ...f, input, fxLots, secondBuyer };
}

describe("M5 #673 shared buyer-wallet and directed-route adversarial regressions", () => {
  // SLP-1295-03: exercise real prepared FX dispatch, not fabricated receipts.
  it.each([
    ["SELL", [0.3, 0.2, 0.5]],
    ["BUY", [0.3, 0.2, 0.5]],
    ["SELL", [0.25, 0.25, 0.5]],
    ["BUY", [0.25, 0.25, 0.5]],
    // Two-digit shipment ordinals make canonical ID order differ from dispatch order.
    ["SELL", [0.3, 0.2, ...Array(8).fill(0.03125), 0.125, 0.125]],
    ["BUY", [0.3, 0.2, ...Array(8).fill(0.03125), 0.125, 0.125]],
    ["SELL", [0.25, 0.125, ...Array(10).fill(0.0625)]],
    ["BUY", [0.25, 0.125, ...Array(10).fill(0.0625)]],
  ] as const)("reconciles fractional FX lots against one %s intent (%j)", (sharedSide, quantities) => {
    const f = fixture();
    const shared = { ...(sharedSide === "SELL" ? f.fx.selling : f.fx.buying), desiredQuantity: 1 };
    const other = sharedSide === "SELL" ? f.fx.buying : f.fx.selling;
    const split = quantities.map((quantity, index): MarketIntent => ({
      ...other, id: createMarketIntentId("mi:7:order:" + String(index).padStart(2, "0")),
      sourcePlanId: "plan:7:order:" + String(index).padStart(2, "0"), desiredQuantity: quantity,
    }));
    const sellers = sharedSide === "SELL" ? [shared] : split;
    const buyers = sharedSide === "BUY" ? [shared] : split;
    const build = (reverse: boolean): Phase7PreparedMixedExecutionInput => {
      const order = <T,>(entries: readonly T[]): T[] => reverse ? [...entries].reverse() : [...entries];
      const planInput: Phase7PreparedTradePlanInput = {
        ...f.input.planInput,
        opportunities: f.input.planInput.opportunities.filter(q => q.planId === FX_ID)
          .map(q => ({ ...q, exportableQuantity: 1, residualImportDemandQuantity: 1, fxFeasibleQuantity: 1 })),
        actorsByTradePlanId: new Map([[FX_ID, {
          sellers: order(sellers).map(intent => ({ intent, residualQuantity: intent.desiredQuantity })),
          buyers: order(buyers).map(intent => ({
            intent, residualQuantity: intent.desiredQuantity, remainingBuyerSpend: intent.maxSpend!,
          })),
        }]]),
      };
      const reservation = f.input.fxReservationByLotOrdinal.get(f.fxOrdinal)!;
      return {
        ...f.input, planInput,
        phase8MainIntents: order([shared, ...split]),
        fxReservationByLotOrdinal: new Map(order(quantities.map((_, ordinal) => ordinal)).map(ordinal =>
          [ordinal, { ...reservation, requestId: "fx:req:receipt-order:" + ordinal }])),
      };
    };
    const input = build(false);
    const reversed = build(true);
    const before = structuredClone({ world: f.world, input, reversed });
    const planned = preparePhase7TradePlan(f.world, f.world.simulationConfig, input.planInput);
    expect(planned.actorMatches.lots).toHaveLength(quantities.length);
    const result = executePreparedCrossCurrencyTradePlan(f.world, input);
    const replay = executePreparedCrossCurrencyTradePlan(f.world, reversed);
    expect(result.committedLots).toHaveLength(quantities.length);
    expect(result.unfilledLotOrdinals).toEqual([]);
    expect(result.transactions.filter(tx => tx.type === "FX_INPUT")).toHaveLength(quantities.length);
    expect(result.transactions.filter(tx => tx.type === "FX_OUTPUT")).toHaveLength(quantities.length);
    expect(result.transactions.filter(tx => tx.type === "SHIPMENT_DISPATCH")).toHaveLength(quantities.length);

    // Independent exact integer representation in units of 2^-1074, including
    // any smaller binary64 quantity produced by conservative actual sizing.
    const bits = new DataView(new ArrayBuffer(8));
    const units = (quantity: number): bigint => {
      expect(Number.isFinite(quantity) && quantity >= 0).toBe(true);
      bits.setFloat64(0, quantity);
      const raw = bits.getBigUint64(0);
      const exponent = Number((raw >> 52n) & 0x7ffn);
      const fraction = raw & ((1n << 52n) - 1n);
      return exponent === 0 ? fraction : ((1n << 52n) | fraction) << BigInt(exponent - 1);
    };
    const committed = result.committedLots;
    if (quantities.length > 10) {
      const dispatchIds = committed.map(lot => lot.shipmentId);
      expect(dispatchIds[2]!.endsWith(":2")).toBe(true);
      expect(dispatchIds[10]!.endsWith(":10")).toBe(true);
      expect([...dispatchIds].sort()).not.toEqual(dispatchIds);
      expect([...dispatchIds].sort().indexOf(dispatchIds[10]!))
        .toBeLessThan([...dispatchIds].sort().indexOf(dispatchIds[2]!));
    }
    const total = committed.reduce((sum, lot) => sum + units(lot.dispatchedQuantity), 0n);
    expect(total).toBeLessThanOrEqual(units(1));
    expect(committed.reduce((sum, lot) => sum + lot.dispatchedQuantity, 0)).toBeCloseTo(1, 14);
    for (const [ordinal, lot] of committed.entries()) {
      const counterpart = split[ordinal]!;
      const plannedLot = planned.actorMatches.lots[ordinal]!;
      expect(sharedSide === "SELL" ? lot.sellerIntentId : lot.buyerIntentId).toBe(shared.id);
      expect(sharedSide === "SELL" ? lot.buyerIntentId : lot.sellerIntentId).toBe(counterpart.id);
      expect(lot.dispatchedQuantity).toBeGreaterThan(0);
      expect(lot.dispatchedQuantity).toBeLessThanOrEqual(plannedLot.quantity);
      expect(lot.dispatchedQuantity).toBeLessThanOrEqual(counterpart.desiredQuantity);
      expect(lot.dispatchedQuantity).toBeCloseTo(quantities[ordinal]!, 14);
      expect(result.world.shipments?.get(lot.shipmentId as import("../domain/id").ShipmentId)?.quantity)
        .toBe(lot.dispatchedQuantity);
      const residual = result.phase8MainIntents.find(intent => intent.id === counterpart.id)!;
      expect(units(residual.desiredQuantity) + units(lot.dispatchedQuantity))
        .toBeLessThanOrEqual(units(counterpart.desiredQuantity));
    }
    const residual = result.phase8MainIntents.find(intent => intent.id === shared.id)!;
    expect(units(residual.desiredQuantity) + total).toBeLessThanOrEqual(units(1));
    expect(residual.desiredQuantity).toBeCloseTo(0, 14);

    // Reconstruct the exact and rounded prefixes in the projector's actual
    // persistent shipment-ID order, independently of dispatch order. Record
    // whether the legacy unconditional debit > before guard would refuse.
    const canonical = [...committed].sort((a, b) =>
      a.shipmentId < b.shipmentId ? -1 : a.shipmentId > b.shipmentId ? 1 : 0);
    let rounded = shared.desiredQuantity;
    let exact = units(shared.desiredQuantity);
    const crossings: string[] = [];
    for (const lot of canonical) {
      const q = lot.dispatchedQuantity;
      expect(units(q)).toBeLessThanOrEqual(exact);
      if (q > rounded) crossings.push(lot.shipmentId);
      rounded = Math.max(0, rounded - q);
      exact -= units(q);
    }
    expect(units(residual.desiredQuantity)).toBeLessThanOrEqual(exact);

    // Bind each receipt to its own actual destination-currency journal rows,
    // not merely aggregate row counts or the rounded buyer debit.
    const spending = new Map<string, bigint>();
    for (const lot of committed) {
      const bundleId = lot.shipmentId.replace(/^sh:/, "tb:");
      const rows = result.transactions.filter(tx => tx.bundleId === bundleId &&
        ["FX_INPUT", "TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX"].includes(tx.type));
      expect(rows.map(tx => tx.type)).toEqual([
        "FX_INPUT", "TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX",
      ]);
      expect(rows.map(tx => tx.currencyId)).toEqual(
        Array(4).fill(f.fxRoute.destination.settlementCurrencyId));
      const amounts = rows.map(tx => tx.moneyAmount!);
      expect(lot.buyerDebitAmountsDest).toEqual(amounts);
      expect(lot.buyerTotalDebitDest).toBe(amounts.reduce((sum, amount) => sum + amount, 0));
      spending.set(lot.buyerIntentId, (spending.get(lot.buyerIntentId) ?? 0n) +
        amounts.reduce((sum, amount) => sum + units(amount), 0n));
    }
    for (const buyer of buyers) {
      const carry = result.phase8MainIntents.find(intent => intent.id === buyer.id)!;
      expect(spending.has(buyer.id)).toBe(true);
      expect(spending.get(buyer.id)! + units(carry.maxSpend!))
        .toBeLessThanOrEqual(units(buyer.maxSpend!));
    }

    // Bounded native diagnostic, including the actual realized quantities.
    // Zero crossings is a legitimate result, not proof of general reachability.
    console.info("SLP-1295-03 canonical prefix", JSON.stringify({
      sharedSide, requested: quantities, dispatch: committed.map(lot => lot.dispatchedQuantity),
      canonical: canonical.map(lot => lot.dispatchedQuantity), crossings,
    }));
    if (quantities[0] === 0.25) {
      expect(crossings).toEqual([]);
      expect(committed.map(lot => lot.dispatchedQuantity)).toEqual([...quantities]);
      expect(residual.desiredQuantity).toBe(0);
    }
    expect(result.committedLots).toEqual(replay.committedLots);
    expect(result.transactions).toEqual(replay.transactions);
    expect(result.phase8MainIntents).toEqual(replay.phase8MainIntents);
    expect(result.world.shipments).toEqual(replay.world.shipments);
    expect(result.remainingCargoWeightByLink).toEqual(replay.remainingCargoWeightByLink);
    expect({ world: f.world, input, reversed }).toEqual(before);
  });

  // SLP-1295-03: distinct ranked plans share one BUY. Build two extra
  // directed routes through real genesis, not duplicated link/good candidates
  // or fabricated receipts. All three sources use the original FX pool.
  it.each([
    [0.2, 0.3, 0.5, false],
    [0.25, 0.25, 0.5, false],
    [0.2, 0.3, 0.5, true],
    [0.2, 0.3, 0.5, "named-authorized"],
  ] as const)("reconciles one BUY across three distinct FX plans (%s, %s, %s), quote variant=%s", (q0, q1, q2, variant) => {
    const variedFees = variant === true;
    const namedAuthorized = variant === "named-authorized";
    const original = fixture();
    const source = original.fxRoute.source;
    const destination = original.fxRoute.destination;
    const extraSources = [...original.world.regions.values()].filter(region =>
      region.regionId !== source.regionId &&
      region.settlementCurrencyId === source.settlementCurrencyId &&
      region.controllerStateId === source.controllerStateId &&
      [...original.world.cohorts.values()].some(cohort => cohort.seed.regionKey === region.seed.key) &&
      ![...original.world.transportLinks.values()].some(link =>
        link.fromRegionId === region.regionId && link.toRegionId === destination.regionId),
    ).slice(0, 2);
    expect(extraSources).toHaveLength(2);
    const extraSeeds = extraSources.map((region, index) => ({
      ...original.fxRoute.link.seed,
      key: "link:receipt-order-extra-" + index,
      fromRegionKey: region.seed.key, toRegionKey: destination.seed.key,
      bidirectional: false,
    }));
    const root = buildInitialWorld({
      ...baselineScenario, transportLinks: [...baselineScenario.transportLinks, ...extraSeeds],
    }, baselineDefinitionPack, createDefaultSimulationConfig(), 47);
    const f = fixture(root, [source.seed.key, destination.seed.key]);
    const links = [f.fxRoute.link, ...extraSeeds.map(seed => {
      const link = [...f.world.transportLinks.values()].find(item => item.seed.key === seed.key);
      if (!link) throw new Error("missing generated cross-plan test route");
      return link;
    })];
    const planIds = ["plan:b", "plan:a", "plan:c"];
    const quantities = [q0, q1, q2];
    const buyer: MarketIntent = { ...f.fx.buying, desiredQuantity: 1 };
    const cohorts = new Map(f.world.cohorts);
    const transportLinks = new Map(f.world.transportLinks);
    const sellers = links.map((link, ordinal): MarketIntent => {
      const region = f.world.regions.get(link.fromRegionId)!;
      const owner = [...cohorts.values()].find(cohort => cohort.seed.regionKey === region.seed.key)!;
      cohorts.set(owner.cohortId, {
        ...owner, householdInventory: new Map(owner.householdInventory).set(GOOD, 10),
      });
      transportLinks.set(link.linkId, {
        ...link, feeReceiver: { type: "COHORT", cohortId: f.fxRoute.receiver.cohortId },
      });
      return {
        ...f.fx.selling, actor: { type: "COHORT", cohortId: owner.cohortId },
        regionId: region.regionId, id: createMarketIntentId("mi:7:cross-plan:" + ordinal),
        sourcePlanId: "plan:7:cross-plan:" + ordinal, desiredQuantity: quantities[ordinal]!,
      };
    });
    const world: WorldState = { ...f.world, cohorts, transportLinks };
    const base = f.input.planInput;
    const quote = base.opportunities.find(item => item.planId === FX_ID)!;
    const terms = f.input.termsByTradePlanId.get(FX_ID)!;
    // Arithmetic screening of the baseline FX rate and named debit formula
    // selected these fees in dispatch order b/a/c (canonical a/b/c).
    // Only actual native journal evidence can establish reachability.
    const fees = variedFees ? [0.6, 0.01, 0.5] : [0.5, 0.5, 0.5];
    // SLOPSTER's complementary witness: only plan b's unit tax changes.
    // The tight named-leg total is predicted to fit exactly while the final
    // rounded scalar is above the exact remainder. Handoff/04 §6 governs.
    const taxes = namedAuthorized
      ? [0.2500000000000022, 0.25, 0.25]
      : Array(3).fill(terms.consumptionTaxPerUnitDest);
    const planTerms = fees.map((transportFeePerUnitDest, ordinal) => ({
      ...terms, transportFeePerUnitDest, consumptionTaxPerUnitDest: taxes[ordinal]!,
    }));
    const fxUnit = quoteFx(world, f.fxRoute.pair,
      f.fxRoute.destination.settlementCurrencyId,
      f.fxRoute.source.settlementCurrencyId,
      terms.sourceSellerNetUnitPrice,
    ).requiredInputAmountAtDesiredOutput;
    const grossUnits = planTerms.map(t => fxUnit + t.transportFeePerUnitDest +
      t.tariffPerUnitDest + t.consumptionTaxPerUnitDest);
    const reservation = f.input.fxReservationByLotOrdinal.get(f.fxOrdinal)!;
    const planInput: Phase7PreparedTradePlanInput = {
      ...base,
      opportunities: links.map((link, ordinal) => ({
        ...quote, planId: planIds[ordinal]!, linkId: link.linkId,
        originRegionId: link.fromRegionId, destinationRegionId: link.toRegionId,
        exportableQuantity: quantities[ordinal]!, residualImportDemandQuantity: quantities[ordinal]!,
        fxFeasibleQuantity: quantities[ordinal]!,
        estimatedTransportUnitCostDest: fees[ordinal]!,
        landedGrossUnitCostDest: grossUnits[ordinal]!,
        // Rank b, a, c with distinct profit margins, independent of input order.
        destinationReferenceGrossUnitPrice: grossUnits[ordinal]! + 12 - ordinal * 3,
        destinationReferenceNetUnitPrice: grossUnits[ordinal]! + 12 - ordinal * 3,
      })),
      infrastructureFactors: new Map(links.map(link => [link.linkId, 1])),
      eligibleDirectedLinkIdsAtPhase1: new Set(links.map(link => link.linkId)),
      aggregateBudgets: {
        ...base.aggregateBudgets,
        exportableByOriginGood: new Map(sellers.map(intent =>
          [phase7RegionGoodKey(intent.regionId, GOOD), 2])),
        importDemandByDestinationGood: new Map([[phase7RegionGoodKey(buyer.regionId, GOOD), 2]]),
      },
      actorBudgets: {
        ...base.actorBudgets,
        sellerExportableByEndpoint: new Map(sellers.map(intent =>
          [phase7SellerEndpointKey(intent), 2])),
      },
      actorsByTradePlanId: new Map(planIds.map((id, ordinal) => [id, {
        sellers: [{ intent: sellers[ordinal]!, residualQuantity: quantities[ordinal]! }],
        buyers: [{ intent: buyer, residualQuantity: 1, remainingBuyerSpend: buyer.maxSpend! }],
      }])),
      fxPairIdByTradePlanId: new Map(planIds.map(id => [id, f.fxRoute.pair])),
    };
    const input: Phase7PreparedMixedExecutionInput = {
      ...f.input, planInput, phase8MainIntents: [buyer, ...sellers],
      termsByTradePlanId: new Map(planIds.map((id, ordinal) => [id, planTerms[ordinal]!])),
      remainingCargoWeightByLink: new Map(links.map(link => [link.linkId, 50])),
      fxReservationByLotOrdinal: new Map(planIds.map((_, ordinal) =>
        [ordinal, { ...reservation, requestId: "fx:req:cross-plan:" + ordinal }])),
    };
    const reversed: Phase7PreparedMixedExecutionInput = {
      ...input,
      planInput: {
        ...planInput, opportunities: [...planInput.opportunities].reverse(),
        actorsByTradePlanId: new Map([...planInput.actorsByTradePlanId].reverse()),
      },
      phase8MainIntents: [...input.phase8MainIntents].reverse(),
      fxReservationByLotOrdinal: new Map([...input.fxReservationByLotOrdinal].reverse()),
    };
    const before = structuredClone({ world, input, reversed });
    const planned = preparePhase7TradePlan(world, world.simulationConfig, planInput);
    expect(planned.rankedCandidates.map(candidate => candidate.tradePlanId)).toEqual(planIds);
    expect(planned.actorMatches.lots.map(lot => lot.tradePlanId)).toEqual(planIds);
    const result = executePreparedCrossCurrencyTradePlan(world, input);
    const replay = executePreparedCrossCurrencyTradePlan(world, reversed);
    expect(result.unfilledLotOrdinals).toEqual([]);
    expect(result.committedLots).toHaveLength(3);
    const ids = result.committedLots.map(lot => lot.shipmentId);
    expect(ids).toEqual(planIds.map((id, ordinal) => "sh:m5fx:7:" + id + ":" + ordinal));
    const canonical = [...result.committedLots].sort((a, b) =>
      a.shipmentId < b.shipmentId ? -1 : a.shipmentId > b.shipmentId ? 1 : 0);
    expect(canonical.map(lot => lot.shipmentId)).toEqual([ids[1], ids[0], ids[2]]);

    // Independent integer arithmetic in units of 2^-1074.
    const bits = new DataView(new ArrayBuffer(8));
    const units = (amount: number): bigint => {
      expect(Number.isFinite(amount) && amount >= 0).toBe(true);
      bits.setFloat64(0, amount);
      const raw = bits.getBigUint64(0);
      const exponent = Number((raw >> 52n) & 0x7ffn);
      const fraction = raw & ((1n << 52n) - 1n);
      return exponent === 0 ? fraction : ((1n << 52n) | fraction) << BigInt(exponent - 1);
    };
    for (const [ordinal, lot] of result.committedLots.entries()) {
      const seller = sellers[ordinal]!;
      expect(lot.buyerIntentId).toBe(buyer.id);
      expect(lot.sellerIntentId).toBe(seller.id);
      expect(lot.dispatchedQuantity).toBeGreaterThan(0);
      expect(lot.dispatchedQuantity).toBeLessThanOrEqual(planned.actorMatches.lots[ordinal]!.quantity);
      expect(lot.dispatchedQuantity).toBeLessThanOrEqual(seller.desiredQuantity);
      expect(lot.dispatchedQuantity).toBeCloseTo(quantities[ordinal]!, 14);
      const shipment = result.world.shipments?.get(lot.shipmentId as import("../domain/id").ShipmentId);
      expect(shipment?.quantity).toBe(lot.dispatchedQuantity);
      const residual = result.phase8MainIntents.find(intent => intent.id === seller.id)!;
      expect(units(residual.desiredQuantity) + units(lot.dispatchedQuantity))
        .toBeLessThanOrEqual(units(seller.desiredQuantity));
    }
    let roundedQuantity = buyer.desiredQuantity;
    let exactQuantity = units(roundedQuantity);
    let roundedCash = buyer.maxSpend!;
    let exactCash = units(roundedCash);
    const quantityCrossings: string[] = [];
    const cashCrossings: string[] = [];
    const cashDebits: number[] = [];
    for (const lot of canonical) {
      const rows = result.transactions.filter(tx =>
        tx.bundleId === lot.shipmentId.replace(/^sh:/, "tb:") &&
        ["FX_INPUT", "TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX"].includes(tx.type));
      expect(rows.map(tx => tx.type)).toEqual([
        "FX_INPUT", "TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX",
      ]);
      expect(rows.map(tx => tx.currencyId)).toEqual(Array(4).fill(f.fxRoute.destination.settlementCurrencyId));
      const amounts = rows.map(tx => tx.moneyAmount!);
      const dispatchOrdinal = ids.indexOf(lot.shipmentId);
      expect(dispatchOrdinal).toBeGreaterThanOrEqual(0);
      expect(amounts[1]).toBe(lot.dispatchedQuantity * fees[dispatchOrdinal]!);
      expect(amounts[3]).toBe(lot.dispatchedQuantity * taxes[dispatchOrdinal]!);
      expect(lot.buyerDebitAmountsDest).toEqual(amounts);
      expect(lot.buyerTotalDebitDest).toBe(amounts.reduce((sum, amount) => sum + amount, 0));
      const cash = amounts.reduce((sum, amount) => sum + units(amount), 0n);
      expect(cash).toBeLessThanOrEqual(exactCash);
      expect(units(lot.dispatchedQuantity)).toBeLessThanOrEqual(exactQuantity);
      if (lot.dispatchedQuantity > roundedQuantity) quantityCrossings.push(lot.shipmentId);
      if (lot.buyerTotalDebitDest > roundedCash) cashCrossings.push(lot.shipmentId);
      exactQuantity -= units(lot.dispatchedQuantity);
      exactCash -= cash;
      roundedQuantity = Math.max(0, roundedQuantity - lot.dispatchedQuantity);
      roundedCash = Math.max(0, roundedCash - lot.buyerTotalDebitDest);
      cashDebits.push(lot.buyerTotalDebitDest);
    }
    const carry = result.phase8MainIntents.find(intent => intent.id === buyer.id)!;
    expect(units(carry.desiredQuantity)).toBeLessThanOrEqual(exactQuantity);
    expect(units(carry.maxSpend!)).toBeLessThanOrEqual(exactCash);
    expect(carry.desiredQuantity).toBeCloseTo(0, 14);
    if (q0 === 0.25) {
      expect(result.committedLots.map(lot => lot.dispatchedQuantity)).toEqual(quantities);
      expect(quantityCrossings).toEqual([]);
      expect(carry.desiredQuantity).toBe(0);
    } else {
      expect(result.committedLots.map(lot => lot.dispatchedQuantity)).toEqual(quantities);
      expect(quantityCrossings).toEqual([ids[2]]);
      expect(exactQuantity).toBe(0n);
    }
    console.info("SLP-1295-03 distinct-plan prefixes", JSON.stringify({
      requested: quantities, rank: planIds, planned: planned.actorMatches.lots.map(lot => lot.quantity),
      dispatch: result.committedLots.map(lot => lot.dispatchedQuantity),
      canonical: canonical.map(lot => lot.dispatchedQuantity), quantityCrossings,
      openingCash: buyer.maxSpend, cashDebits, cashCrossings,
    }));
    expect(result.committedLots).toEqual(replay.committedLots);
    expect(result.transactions).toEqual(replay.transactions);
    expect(result.phase8MainIntents).toEqual(replay.phase8MainIntents);
    expect(result.world.shipments).toEqual(replay.world.shipments);
    expect(result.remainingCargoWeightByLink).toEqual(replay.remainingCargoWeightByLink);

    // Derive the tightest representable MAIN cap from the actual journal legs,
    // not the rounded gross. Positive finite binary64 bit patterns are ordered
    // numerically, so binary search gives an independent exact ceiling oracle.
    const committedCash = units(buyer.maxSpend!) - exactCash;
    expect(committedCash).toBeGreaterThan(0n);
    bits.setFloat64(0, buyer.maxSpend!);
    let lo = 0n;
    let hi = bits.getBigUint64(0);
    const fromBits = (raw: bigint): number => {
      bits.setBigUint64(0, raw);
      return bits.getFloat64(0);
    };
    while (lo < hi) {
      const mid = (lo + hi) >> 1n;
      if (units(fromBits(mid)) < committedCash) lo = mid + 1n;
      else hi = mid;
    }
    const tightCap = fromBits(lo);
    const insufficientCap = fromBits(lo - 1n);
    expect(units(tightCap)).toBeGreaterThanOrEqual(committedCash);
    expect(units(insufficientCap)).toBeLessThan(committedCash);
    const withMainCap = (maxSpend: number): Phase7PreparedMixedExecutionInput => ({
      ...input, phase8MainIntents: [{ ...buyer, maxSpend }, ...sellers],
    });
    const tight = withMainCap(tightCap);
    const insufficient = withMainCap(insufficientCap);
    const tightBefore = structuredClone(tight);
    const insufficientBefore = structuredClone(insufficient);
    let roundedTight = tightCap;
    let exactTight = units(tightCap);
    const tightPrefixes = canonical.map(lot => {
      // These receipt amounts were reconciled with named journal rows above.
      const named = lot.buyerDebitAmountsDest!.reduce((sum, amount) => sum + units(amount), 0n);
      expect(named).toBeLessThanOrEqual(exactTight);
      const observation = {
        shipmentId: lot.shipmentId, roundedBefore: roundedTight,
        exactBeforeUnits: exactTight.toString(), namedDebitUnits: named.toString(),
        gross: lot.buyerTotalDebitDest, crossing: lot.buyerTotalDebitDest > roundedTight,
        grossWithinExact: units(lot.buyerTotalDebitDest) <= exactTight,
      };
      exactTight -= named;
      roundedTight = Math.max(0, roundedTight - lot.buyerTotalDebitDest);
      return observation;
    });
    console.info("SLP-1295-03 distinct-plan tight cash prefixes", JSON.stringify({
      requested: quantities, variant, tightCap, insufficientCap, prefixes: tightPrefixes,
    }));
    if (variedFees) {
      // The exact journal-leg sum and the rounded scalar must BOTH fit the
      // exact remaining cap despite the old rounded-prefix guard crossing.
      expect(tightPrefixes.filter(prefix => prefix.crossing).map(prefix => prefix.shipmentId))
        .toEqual([ids[2]]);
      expect(tightPrefixes.every(prefix => prefix.grossWithinExact)).toBe(true);
    }
    if (namedAuthorized) {
      // Handoff/04 §6: authenticated journal debits own the hard bound.
      expect(tightCap).toBe(4.003);
      expect(exactTight).toBe(0n);
      expect(tightPrefixes.filter(prefix => prefix.crossing).map(prefix => prefix.shipmentId))
        .toEqual([ids[2]]);
      expect(tightPrefixes.filter(prefix => !prefix.grossWithinExact).map(prefix => prefix.shipmentId))
        .toEqual([ids[2]]);
      const reversedInsufficient = {
        ...reversed, phase8MainIntents: [...insufficient.phase8MainIntents].reverse(),
      };
      const refusedBefore = structuredClone(reversedInsufficient);
      expect(() => executePreparedCrossCurrencyTradePlan(world, reversedInsufficient))
        .toThrow(/committed residual buyer destination-currency spend exceeds (remaining|exact opening) intent budget/);
      expect(reversedInsufficient).toEqual(refusedBefore);
    }
    const tightlyAuthorized = executePreparedCrossCurrencyTradePlan(world, tight);
    expect(tightlyAuthorized.committedLots).toEqual(result.committedLots);
    expect(tightlyAuthorized.transactions).toEqual(result.transactions);
    expect(tightlyAuthorized.world.shipments).toEqual(result.world.shipments);
    const tightCarry = tightlyAuthorized.phase8MainIntents.find(intent => intent.id === buyer.id)!;
    expect(units(tightCarry.maxSpend!) + committedCash).toBeLessThanOrEqual(units(tightCap));
    if (namedAuthorized) {
      expect(tightCarry.maxSpend).toBe(0);
      expect(tightCarry.desiredQuantity).toBe(0);
      expect(committedCash).toBe(units(tightCap));
    }
    expect(executePreparedCrossCurrencyTradePlan(world, {
      ...reversed, phase8MainIntents: [...tight.phase8MainIntents].reverse(),
    })).toEqual(tightlyAuthorized);
    expect(() => executePreparedCrossCurrencyTradePlan(world, insufficient))
      .toThrow(/committed residual buyer destination-currency spend exceeds (remaining|exact opening) intent budget/);
    expect(tight).toEqual(tightBefore);
    expect(insufficient).toEqual(insufficientBefore);

    if (variedFees) {
      // SLP-1295-03: isolate representability at the MAIN projection boundary.
      // These deliberately oversized MAIN envelopes are diagnostic inputs,
      // not claims that the autonomous planner would allocate such budgets.
      // Prepared matches, live wallets and all actual FX journal legs stay
      // identical to the already executed nonbinding case above.
      const epsilon = world.simulationConfig.numeric.moneyEpsilon!;
      expect(epsilon).toBe(1e-9);
      const tolerance = units(epsilon);
      const abs = (value: bigint) => value < 0n ? -value : value;
      for (const opening of [2 ** 22, 10_000_000]) {
        let rounded = opening;
        for (const lot of canonical) {
          const next = rounded - lot.buyerTotalDebitDest;
          expect(next).toBeLessThan(rounded);
          expect(abs(units(rounded) - units(next) - units(lot.buyerTotalDebitDest)))
            .toBeLessThanOrEqual(tolerance);
          rounded = next;
        }
        const cumulativeError = units(opening) - units(rounded) - committedCash;
        const candidate = withMainCap(opening);
        const reverseCandidate = {
          ...reversed, phase8MainIntents: [...candidate.phase8MainIntents].reverse(),
        };
        const candidatesBefore = structuredClone({ candidate, reverseCandidate });
        if (opening === 10_000_000) {
          // The sequential observation violates the cumulative tolerance,
          // but an admissible final conservative carry exists (Handoff/04 §6).
          expect(abs(cumulativeError)).toBeGreaterThan(tolerance);
        } else {
          expect(abs(cumulativeError)).toBeLessThanOrEqual(tolerance);
        }
        const control = executePreparedCrossCurrencyTradePlan(world, candidate);
        expect(control.committedLots).toEqual(result.committedLots);
        expect(control.transactions).toEqual(result.transactions);
        expect(control.world.shipments).toEqual(result.world.shipments);
        const controlCarry = control.phase8MainIntents.find(intent => intent.id === buyer.id)!;
        const spentAndCarry = committedCash + units(controlCarry.maxSpend!);
        expect(spentAndCarry).toBeLessThanOrEqual(units(opening));
        expect(units(opening) - spentAndCarry).toBeLessThanOrEqual(tolerance);
        if (opening === 10_000_000) {
          // At this magnitude the adjacent higher Number is one 2^-29
          // step away. The exact integer oracle proves the selected floor
          // is maximal and that the original sequential result over-authorizes.
          expect(controlCarry.maxSpend).toBe(9_999_996.124);
          expect(units(rounded) + committedCash).toBeGreaterThan(units(opening));
          expect(units(controlCarry.maxSpend! + 2 ** -29) + committedCash)
            .toBeGreaterThan(units(opening));
        }
        expect(executePreparedCrossCurrencyTradePlan(world, reverseCandidate)).toEqual(control);
        expect({ candidate, reverseCandidate }).toEqual(candidatesBefore);
      }
      expect({ world, input, reversed }).toEqual(before);
    }

    // Same prepared matches and physical wallet; only MAIN cash authority is
    // lowered. Refuse atomically at the residual projector, not at the matcher.
    const denied = {
      ...input, phase8MainIntents: [{ ...buyer, maxSpend: 0 }, ...sellers],
    };
    const deniedBefore = structuredClone(denied);
    expect(() => executePreparedCrossCurrencyTradePlan(world, denied))
      .toThrow(/committed residual buyer destination-currency spend exceeds (remaining|exact opening) intent budget/);
    expect(denied).toEqual(deniedBefore);
    expect({ world, input, reversed }).toEqual(before);
  });

  it.each([
    [0.2, 0.3, 0.5],
    [0.25, 0.25, 0.5],
  ] as const)("reconciles one SELL across three distinct FX plans (%s, %s, %s)", (q0, q1, q2) => {
    const original = fixture();
    const { source, destination } = original.fxRoute;
    const extraDestinations = [...original.world.regions.values()].filter(region =>
      region.regionId !== destination.regionId &&
      region.settlementCurrencyId === destination.settlementCurrencyId &&
      region.controllerStateId === destination.controllerStateId &&
      [...original.world.cohorts.values()].some(cohort => cohort.seed.regionKey === region.seed.key) &&
      ![...original.world.transportLinks.values()].some(link =>
        link.fromRegionId === source.regionId && link.toRegionId === region.regionId),
    ).slice(0, 2);
    expect(extraDestinations).toHaveLength(2);
    const extraSeeds = extraDestinations.map((region, index) => ({
      ...original.fxRoute.link.seed, key: "link:sell-receipt-order-" + index,
      fromRegionKey: source.seed.key, toRegionKey: region.seed.key, bidirectional: false,
    }));
    const root = buildInitialWorld({
      ...baselineScenario, transportLinks: [...baselineScenario.transportLinks, ...extraSeeds],
    }, baselineDefinitionPack, createDefaultSimulationConfig(), 47);
    const f = fixture(root, [source.seed.key, destination.seed.key]);
    const links = [f.fxRoute.link, ...extraSeeds.map(seed => {
      const link = [...f.world.transportLinks.values()].find(item => item.seed.key === seed.key);
      if (!link) throw new Error("missing generated SELL cross-plan route");
      return link;
    })];
    const planIds = ["plan:b", "plan:a", "plan:c"];
    const quantities = [q0, q1, q2];
    const seller: MarketIntent = { ...f.fx.selling, desiredQuantity: 1 };
    const currency = f.fxRoute.destination.settlementCurrencyId;
    const cohorts = new Map(f.world.cohorts);
    const transportLinks = new Map(f.world.transportLinks);
    const buyers = links.map((link, ordinal): MarketIntent => {
      const region = f.world.regions.get(link.toRegionId)!;
      const owner = [...cohorts.values()].find(cohort => cohort.seed.regionKey === region.seed.key)!;
      cohorts.set(owner.cohortId, {
        ...owner, wallet: new Map(owner.wallet).set(currency, Math.max(100, owner.wallet.get(currency) ?? 0)),
      });
      transportLinks.set(link.linkId, {
        ...link, feeReceiver: { type: "COHORT", cohortId: f.fxRoute.receiver.cohortId },
      });
      return {
        ...f.fx.buying, actor: { type: "COHORT", cohortId: owner.cohortId },
        regionId: region.regionId, id: createMarketIntentId("mi:7:cross-plan-sell:" + ordinal),
        sourcePlanId: "plan:7:cross-plan-sell:" + ordinal, desiredQuantity: quantities[ordinal]!,
      };
    });
    const world: WorldState = { ...f.world, cohorts, transportLinks };
    const base = f.input.planInput;
    const quote = base.opportunities.find(item => item.planId === FX_ID)!;
    const terms = f.input.termsByTradePlanId.get(FX_ID)!;
    const reservation = f.input.fxReservationByLotOrdinal.get(f.fxOrdinal)!;
    const planInput: Phase7PreparedTradePlanInput = {
      ...base,
      opportunities: links.map((link, ordinal) => ({
        ...quote, planId: planIds[ordinal]!, linkId: link.linkId,
        originRegionId: link.fromRegionId, destinationRegionId: link.toRegionId,
        exportableQuantity: quantities[ordinal]!, residualImportDemandQuantity: quantities[ordinal]!,
        fxFeasibleQuantity: quantities[ordinal]!,
        destinationReferenceGrossUnitPrice: quote.landedGrossUnitCostDest + 12 - ordinal * 3,
        destinationReferenceNetUnitPrice: quote.landedGrossUnitCostDest + 12 - ordinal * 3,
      })),
      infrastructureFactors: new Map(links.map(link => [link.linkId, 1])),
      eligibleDirectedLinkIdsAtPhase1: new Set(links.map(link => link.linkId)),
      aggregateBudgets: {
        ...base.aggregateBudgets,
        exportableByOriginGood: new Map([[phase7RegionGoodKey(seller.regionId, GOOD), 2]]),
        importDemandByDestinationGood: new Map(buyers.map(intent =>
          [phase7RegionGoodKey(intent.regionId, GOOD), 2])),
        buyerCashByDestinationCurrency: new Map(buyers.map(intent =>
          [phase7RegionCashKey(intent.regionId, currency), 100])),
      },
      actorBudgets: {
        sellerExportableByEndpoint: new Map([[phase7SellerEndpointKey(seller), 2]]),
        buyerCashByActorCurrency: new Map(buyers.map(intent =>
          [phase7BuyerActorCashKey(intent.actor, currency), 100])),
      },
      actorsByTradePlanId: new Map(planIds.map((id, ordinal) => [id, {
        sellers: [{ intent: seller, residualQuantity: 1 }],
        buyers: [{ intent: buyers[ordinal]!, residualQuantity: quantities[ordinal]!,
          remainingBuyerSpend: buyers[ordinal]!.maxSpend! }],
      }])),
      fxPairIdByTradePlanId: new Map(planIds.map(id => [id, f.fxRoute.pair])),
    };
    const input: Phase7PreparedMixedExecutionInput = {
      ...f.input, planInput, phase8MainIntents: [seller, ...buyers],
      termsByTradePlanId: new Map(planIds.map(id => [id, terms])),
      remainingCargoWeightByLink: new Map(links.map(link => [link.linkId, 50])),
      fxReservationByLotOrdinal: new Map(planIds.map((_, ordinal) =>
        [ordinal, { ...reservation, payerKey: actorRefKey(buyers[ordinal]!.actor),
          requestId: "fx:req:cross-plan-sell:" + ordinal }])),
    };
    const reversed: Phase7PreparedMixedExecutionInput = {
      ...input, planInput: {
        ...planInput, opportunities: [...planInput.opportunities].reverse(),
        actorsByTradePlanId: new Map([...planInput.actorsByTradePlanId].reverse()),
      },
      phase8MainIntents: [...input.phase8MainIntents].reverse(),
      fxReservationByLotOrdinal: new Map([...input.fxReservationByLotOrdinal].reverse()),
    };
    const before = structuredClone({ world, input, reversed });
    const planned = preparePhase7TradePlan(world, world.simulationConfig, planInput);
    expect(planned.rankedCandidates.map(candidate => candidate.tradePlanId)).toEqual(planIds);
    expect(planned.actorMatches.lots.map(lot => lot.tradePlanId)).toEqual(planIds);
    const result = executePreparedCrossCurrencyTradePlan(world, input);
    expect(result.unfilledLotOrdinals).toEqual([]);
    expect(result.committedLots).toHaveLength(3);
    const ids = result.committedLots.map(lot => lot.shipmentId);
    expect(ids).toEqual(planIds.map((id, ordinal) => "sh:m5fx:7:" + id + ":" + ordinal));
    const canonical = [...result.committedLots].sort((a, b) =>
      a.shipmentId < b.shipmentId ? -1 : a.shipmentId > b.shipmentId ? 1 : 0);
    expect(canonical.map(lot => lot.shipmentId)).toEqual([ids[1], ids[0], ids[2]]);

    // Independent exact arithmetic over the real receipts, not rounded totals.
    const bits = new DataView(new ArrayBuffer(8));
    const units = (amount: number): bigint => {
      expect(Number.isFinite(amount) && amount >= 0).toBe(true);
      bits.setFloat64(0, amount);
      const raw = bits.getBigUint64(0);
      const exponent = Number((raw >> 52n) & 0x7ffn);
      const fraction = raw & ((1n << 52n) - 1n);
      return exponent === 0 ? fraction : ((1n << 52n) | fraction) << BigInt(exponent - 1);
    };
    for (const [ordinal, lot] of result.committedLots.entries()) {
      const buyer = buyers[ordinal]!;
      expect(lot.sellerIntentId).toBe(seller.id);
      expect(lot.buyerIntentId).toBe(buyer.id);
      expect(lot.dispatchedQuantity).toBeGreaterThan(0);
      expect(lot.dispatchedQuantity).toBeLessThanOrEqual(planned.actorMatches.lots[ordinal]!.quantity);
      expect(lot.dispatchedQuantity).toBeLessThanOrEqual(buyer.desiredQuantity);
      expect(lot.dispatchedQuantity).toBeCloseTo(quantities[ordinal]!, 14);
      const shipment = result.world.shipments?.get(lot.shipmentId as import("../domain/id").ShipmentId);
      expect(shipment?.quantity).toBe(lot.dispatchedQuantity);
      const rows = result.transactions.filter(tx =>
        tx.bundleId === lot.shipmentId.replace(/^sh:/, "tb:") &&
        ["FX_INPUT", "TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX"].includes(tx.type));
      expect(rows.map(tx => tx.type)).toEqual([
        "FX_INPUT", "TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX",
      ]);
      expect(rows.map(tx => tx.currencyId)).toEqual(Array(4).fill(currency));
      const amounts = rows.map(tx => tx.moneyAmount!);
      expect(lot.buyerDebitAmountsDest).toEqual(amounts);
      const carry = result.phase8MainIntents.find(intent => intent.id === buyer.id)!;
      expect(units(carry.desiredQuantity) + units(lot.dispatchedQuantity))
        .toBeLessThanOrEqual(units(buyer.desiredQuantity));
      expect(units(carry.maxSpend!) + amounts.reduce((sum, amount) => sum + units(amount), 0n))
        .toBeLessThanOrEqual(units(buyer.maxSpend!));
    }
    let rounded = seller.desiredQuantity;
    let exact = units(rounded);
    const crossings: string[] = [];
    for (const lot of canonical) {
      expect(units(lot.dispatchedQuantity)).toBeLessThanOrEqual(exact);
      if (lot.dispatchedQuantity > rounded) crossings.push(lot.shipmentId);
      exact -= units(lot.dispatchedQuantity);
      rounded = Math.max(0, rounded - lot.dispatchedQuantity);
    }
    const carry = result.phase8MainIntents.find(intent => intent.id === seller.id)!;
    expect(units(carry.desiredQuantity)).toBeLessThanOrEqual(exact);
    expect(carry.desiredQuantity).toBeCloseTo(0, 14);
    expect(result.committedLots.map(lot => lot.dispatchedQuantity)).toEqual(quantities);
    expect(exact).toBe(0n);
    // Hosted execution measured the legacy rounded-prefix refusal at plan:c
    // for the decimal case. Make this a required regression, not just stdout.
    expect(crossings).toEqual(q0 === 0.25 ? [] : [ids[2]]);
    const initialStock = readMarketActorInventory(world, seller.actor, "GENERAL").get(GOOD)!;
    const finalStock = readMarketActorInventory(result.world, seller.actor, "GENERAL").get(GOOD)!;
    expect(initialStock - finalStock).toBeCloseTo(
      result.committedLots.reduce((sum, lot) => sum + lot.dispatchedQuantity, 0), 8);
    console.info("SLP-1295-03 distinct-plan SELL prefixes", JSON.stringify({
      requested: quantities, rank: planIds, planned: planned.actorMatches.lots.map(lot => lot.quantity),
      dispatch: result.committedLots.map(lot => lot.dispatchedQuantity),
      canonical: canonical.map(lot => lot.dispatchedQuantity), crossings,
      exactRemainingUnits: exact.toString(),
    }));
    expect(executePreparedCrossCurrencyTradePlan(world, reversed)).toEqual(result);
    // Keep matched and physical authority unchanged; narrow only MAIN SELL.
    // The final prepared lot exceeds the exact remaining 0.25 materially,
    // so the pre-dispatch sizing guard refuses before residual projection.
    for (const candidate of [input, reversed]) {
      const denied = {
        ...candidate, phase8MainIntents: candidate.phase8MainIntents.map(intent =>
          intent.id === seller.id ? { ...intent, desiredQuantity: 0.75 } : intent),
      };
      const deniedBefore = structuredClone(denied);
      expect(() => executePreparedCrossCurrencyTradePlan(world, denied))
        .toThrow("Phase-7 prepared lot materially exceeds exact remaining intent quantity");
      expect(denied).toEqual(deniedBefore);
      expect({ world, input, reversed }).toEqual(before);
    }
    expect(executePreparedCrossCurrencyTradePlan(world, input)).toEqual(result);
  });

  it("does not dispatch a second FX shipment against already used link capacity", () => {
    const f = sharedBuyerAndRouteFixture();
    const linkId = f.fxRoute.link.linkId;
    const currency = f.fxRoute.destination.settlementCurrencyId;
    const input: Phase7PreparedMixedExecutionInput = {
      ...f.input,
      remainingCargoWeightByLink: new Map([[linkId, 1]]),
    };
    const buyerCashBefore = readActorWallet(f.world, f.fx.buying.actor).get(currency)!;
    const sellerGoodsBefore = readMarketActorInventory(
      f.world, f.fx.selling.actor, "GENERAL",
    ).get(GOOD)!;
    const result = executePreparedMixedCurrencyTradePlan(f.world, input);
    const replay = executePreparedMixedCurrencyTradePlan(f.world, input);

    expect(result.prepared.actorMatches.lots).toHaveLength(2);
    expect(result.committedLots).toHaveLength(1);
    expect(result.committedLots[0]!.dispatchedQuantity).toBe(1);
    expect(result.unfilledLotOrdinals).toEqual([f.fxLots[1]!.ordinal]);
    expect(result.remainingCargoWeightByLink.get(linkId)).toBe(0);
    expect(result.world.shipments?.size).toBe(1);
    expect(result.transactions.filter(tx => tx.type === "FX_INPUT")).toHaveLength(1);
    expect(result.transactions.filter(tx => tx.type === "SHIPMENT_DISPATCH"))
      .toHaveLength(1);
    const buyerCashAfter = readActorWallet(result.world, f.fx.buying.actor).get(currency)!;
    const sellerGoodsAfter = readMarketActorInventory(
      result.world, f.fx.selling.actor, "GENERAL",
    ).get(GOOD)!;
    expect(buyerCashBefore - buyerCashAfter)
      .toBeCloseTo(result.committedLots[0]!.buyerTotalDebitDest, 8);
    expect(sellerGoodsBefore - sellerGoodsAfter).toBe(1);

    const settledBuyerIntent = result.committedLots[0]!.buyerIntentId;
    const unfilledBuyerIntent = f.fxLots[1]!.lot.buyerIntentId;
    expect(result.phase8MainIntents.find(i => i.id === settledBuyerIntent)?.desiredQuantity)
      .toBe(4);
    expect(result.phase8MainIntents.find(i => i.id === unfilledBuyerIntent)?.desiredQuantity)
      .toBe(5);
    expect(result.phase8MainIntents.find(i => i.id === f.fx.selling.id)?.desiredQuantity)
      .toBe(4);
    expect(result.transactions).toEqual(replay.transactions);
    expect(result.world.shipments).toEqual(replay.world.shipments);
    expect(f.world.shipments?.size).toBe(0);
    expect([...input.remainingCargoWeightByLink]).toEqual([[linkId, 1]]);
    expect(f.input.priorTransactions).toEqual([]);
  });

  it("rechecks the SAME actor wallet across two distinct prepared FX buyer intents", () => {
    const f = sharedBuyerAndRouteFixture();
    const linkId = f.fxRoute.link.linkId;
    const currency = f.fxRoute.destination.settlementCurrencyId;
    const oneLot = executePreparedMixedCurrencyTradePlan(f.world, {
      ...f.input, remainingCargoWeightByLink: new Map([[linkId, 1]]),
    });
    expect(oneLot.committedLots).toHaveLength(1);
    const oneLotDebit = oneLot.committedLots[0]!.buyerTotalDebitDest;
    const cohortId = f.fxRoute.buyer.cohortId;
    const cohort = f.world.cohorts.get(cohortId)!;
    const cohorts = new Map(f.world.cohorts);
    const walletOpening = oneLotDebit * 1.75; // Funds one full and one partial lot.
    cohorts.set(cohortId, {
      ...cohort, wallet: new Map(cohort.wallet).set(currency, walletOpening),
    });
    const tightWorld: WorldState = { ...f.world, cohorts };
    const input: Phase7PreparedMixedExecutionInput = {
      ...f.input, remainingCargoWeightByLink: new Map([[linkId, 50]]),
    };
    const result = executePreparedMixedCurrencyTradePlan(tightWorld, input);
    const replay = executePreparedMixedCurrencyTradePlan(tightWorld, input);
    expect(result.prepared.actorMatches.lots).toHaveLength(2);
    expect(result.committedLots).toHaveLength(2);
    expect(result.committedLots[0]!.dispatchedQuantity).toBe(1);
    const secondQuantity = result.committedLots[1]!.dispatchedQuantity;
    expect(secondQuantity).toBeGreaterThan(0);
    expect(secondQuantity).toBeLessThan(1);
    expect(result.unfilledLotOrdinals).toEqual([]);
    const dispatched = result.committedLots.reduce(
      (total, lot) => total + lot.dispatchedQuantity, 0,
    );
    expect(dispatched).toBeGreaterThan(1);
    expect(dispatched).toBeLessThan(2);
    expect(result.remainingCargoWeightByLink.get(linkId))
      .toBeCloseTo(50 - dispatched, 8);
    expect(result.world.shipments?.size).toBe(2);
    const remaining = readActorWallet(result.world, f.fx.buying.actor).get(currency)!;
    expect(remaining).toBeGreaterThanOrEqual(0);
    const committedDebit = result.committedLots.reduce(
      (total, lot) => total + lot.buyerTotalDebitDest, 0,
    );
    expect(committedDebit).toBeLessThanOrEqual(walletOpening);
    expect(walletOpening - remaining).toBeCloseTo(committedDebit, 8);
    expect(result.phase8MainIntents.find(
      i => i.id === f.fxLots[1]!.lot.buyerIntentId,
    )?.desiredQuantity).toBeCloseTo(5 - secondQuantity, 8);
    expect(result.phase8MainIntents.find(
      i => i.id === f.fx.selling.id,
    )?.desiredQuantity).toBeCloseTo(5 - dispatched, 8);
    expect(result.transactions).toEqual(replay.transactions);
    expect(readActorWallet(tightWorld, f.fx.buying.actor).get(currency))
      .toBe(walletOpening);
    expect(tightWorld.shipments?.size).toBe(0);
    expect([...input.remainingCargoWeightByLink]).toEqual([[linkId, 50]]);
  });
});

describe("M5 #673 committed prepared trade in the canonical 0..15 tick", () => {
  const noWorldTransition = (_phase: number, world: WorldState) => world;
  const phase1AndPhase8: PhaseHandler = (world, context) => {
    if (context.phase === 1) {
      return {
        ...context,
        effectiveJurisdictionByRegion: new Map(
          [...world.regions].map(([id, region]) => [id, region.controllerStateId]),
        ),
      };
    }
    return context;
  };
  const currentTradeInput = (f: ReturnType<typeof fixture>) =>
    (_world: WorldState, context: Parameters<PhaseHandler>[1]) => ({
      ...f.input,
      tick: context.tick,
      priorTransactions: context.transactions,
      effectiveJurisdictionByRegion: context.effectiveJurisdictionByRegion,
    });

  it("publishes both settlement types and Phase-8 committed residuals, then delivers two ticks later without paying again", () => {
    const f = fixture();
    const transportLinks = new Map(f.world.transportLinks);
    for (const linkId of [f.fxRoute.link.linkId, f.domesticRoute.link.linkId]) {
      transportLinks.set(linkId, { ...transportLinks.get(linkId)!, travelTicks: 2 });
    }
    const opening: WorldState = { ...f.world, transportLinks };
    const beforeCashByBuyer = new Map(
      [f.fx.buying.actor, f.dom.buying.actor].map(actor =>
        [actorRefKey(actor), [...readActorWallet(opening, actor)]],
      ),
    );
    const buyers = new Map(
      [f.fx.buying.actor, f.dom.buying.actor].map(actor => [actorRefKey(actor), actor]),
    );
    const phase8Views: { tick: number; residuals: number[] | undefined; dispatches: number }[] = [];
    const observer: PhaseHandler = (world, context, pending) => {
      const next = phase1AndPhase8(world, context, pending);
      if (next.phase === 8) {
        phase8Views.push({
          tick: next.tick,
          residuals: next.phase7MainIntents?.map(intent => intent.desiredQuantity),
          dispatches: next.transactions.filter(tx => tx.type === "SHIPMENT_DISPATCH").length,
        });
      }
      return next;
    };

    const first = executeM5PreparedTradeTick(
      opening, 7, observer, noWorldTransition, currentTradeInput(f),
    );
    const replay = executeM5PreparedTradeTick(
      opening, 7, phase1AndPhase8, noWorldTransition, currentTradeInput(f),
    );
    expect(first.phaseTrace).toEqual([...Array(16).keys()]);
    expect(first.phaseBoundaryError).toBeUndefined();
    expect(first.context.transactions).toEqual(replay.context.transactions);
    expect(first.world.shipments).toEqual(replay.world.shipments);
    expect(first.context.phase7MainIntents).toEqual(replay.context.phase7MainIntents);
    expect(first.context.transactions.filter(tx => tx.type === "FX_INPUT")).toHaveLength(1);
    expect(first.context.transactions.filter(tx => tx.type === "SHIPMENT_DISPATCH")).toHaveLength(2);
    expect(first.context.transactions.some(tx => tx.type === "SHIPMENT_DELIVERY")).toBe(false);
    expect(first.world.shipments?.size).toBe(2);
    expect(first.context.phase7MainIntents?.map(intent => intent.desiredQuantity))
      .toEqual([3, 3, 3, 3]);
    expect(phase8Views[0]).toEqual({ tick: 7, residuals: [3, 3, 3, 3], dispatches: 2 });
    const shippedGoods = new Map<string, number>();
    for (const shipment of first.world.shipments!.values()) {
      const buyer = actorRefKey(shipment.beneficialOwner);
      shippedGoods.set(buyer, (shippedGoods.get(buyer) ?? 0) + shipment.quantity);
      expect(shipment.arrivalTick).toBe(9);
    }
    for (const buyer of buyers.values()) {
      const key = actorRefKey(buyer);
      const before = readMarketActorInventory(opening, buyer, "GENERAL").get(GOOD) ?? 0;
      const dispatched = readMarketActorInventory(first.world, buyer, "GENERAL").get(GOOD) ?? 0;
      expect(dispatched).toBe(before);
      expect([...readActorWallet(opening, buyer)]).toEqual(beforeCashByBuyer.get(key));
    }
    expect(opening.shipments?.size).toBe(0);

    const second = executeM5PreparedTradeTick(
      first.world, 8, phase1AndPhase8, noWorldTransition, () => null,
    );
    expect(second.world.shipments?.size).toBe(2);
    expect(second.context.transactions).toEqual([]);
    expect(second.context.phase7MainIntents).toBeUndefined();
    const third = executeM5PreparedTradeTick(
      second.world, 9, phase1AndPhase8, noWorldTransition, () => null,
    );
    expect(third.world.shipments?.size).toBe(0);
    expect(third.context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY"))
      .toHaveLength(2);
    expect(third.context.transactions.some(tx => tx.type === "FX_INPUT" ||
      tx.type === "IMPORT_TARIFF" || tx.type === "TRANSPORT_FEE")).toBe(false);
    for (const buyer of buyers.values()) {
      const key = actorRefKey(buyer);
      const beforeGoods = readMarketActorInventory(opening, buyer, "GENERAL").get(GOOD) ?? 0;
      const arrivedGoods = readMarketActorInventory(third.world, buyer, "GENERAL").get(GOOD) ?? 0;
      expect(arrivedGoods - beforeGoods).toBeCloseTo(shippedGoods.get(key) ?? 0, 8);
      expect([...readActorWallet(third.world, buyer)])
        .toEqual([...readActorWallet(first.world, buyer)]);
    }
  });

  it("delivers zero-travel committed shipments before Phase-8 reads the reduced plan", () => {
    const f = fixture();
    const transportLinks = new Map(f.world.transportLinks);
    for (const linkId of [f.fxRoute.link.linkId, f.domesticRoute.link.linkId]) {
      transportLinks.set(linkId, { ...transportLinks.get(linkId)!, travelTicks: 0 });
    }
    let observedPhase8 = false;
    const handler: PhaseHandler = (world, context, pending) => {
      const next = phase1AndPhase8(world, context, pending);
      if (next.phase === 8) {
        observedPhase8 = true;
        expect(world.shipments?.size).toBe(0);
        expect(next.phase7MainIntents?.every(intent => intent.desiredQuantity === 3))
          .toBe(true);
        expect(next.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY"))
          .toHaveLength(2);
      }
      return next;
    };
    const result = executeM5PreparedTradeTick(
      { ...f.world, transportLinks }, 7, handler,
      noWorldTransition, currentTradeInput(f),
    );
    expect(observedPhase8).toBe(true);
    expect(result.world.shipments?.size).toBe(0);
    expect(result.context.transactions.filter(tx => tx.type === "SHIPMENT_DISPATCH"))
      .toHaveLength(2);
    expect(f.world.shipments?.size).toBe(0);
  });

  it("captures law only at Phase 1 and binds it to real same-tick FX and domestic dispatch", () => {
    const f = fixture();
    let lastPhase = -1;
    let phase7Calls = 0;
    const observedLawPhases: number[] = [];
    const handler: PhaseHandler = (world, context, pending) => {
      lastPhase = context.phase;
      return phase1AndPhase8(world, context, pending);
    };
    const decide: Phase7Phase1TradeLawProvider = query => {
      observedLawPhases.push(lastPhase);
      return query.goodId === GOOD &&
        (query.linkId === f.fxRoute.link.linkId ||
         query.linkId === f.domesticRoute.link.linkId)
        ? null : undefined;
    };
    const build: Phase7LiveTradeInputBuilder = (world, context, frozen) => {
      phase7Calls++;
      expect(lastPhase).toBe(7);
      expect(frozen?.tick).toBe(context.tick);
      expect(frozen?.permittedGoodsByDirectedLink.get(f.fxRoute.link.linkId)?.get(GOOD))
        .toBeNull();
      expect(frozen?.permittedGoodsByDirectedLink.get(f.domesticRoute.link.linkId)?.get(GOOD))
        .toBeNull();
      return currentTradeInput(f)(world, context);
    };
    const first = executeM5PreparedTradeTick(
      f.world, 7, handler, noWorldTransition, build, undefined, decide,
    );
    const replay = executeM5PreparedTradeTick(
      f.world, 7, handler, noWorldTransition, build, undefined, decide,
    );
    expect(first.phaseTrace).toEqual([...Array(16).keys()]);
    expect(first.reconciliationErrors).toBeNull();
    expect(first.phaseBoundaryError).toBeUndefined();
    expect(first.context.transactions).toEqual(replay.context.transactions);
    expect(first.world.shipments).toEqual(replay.world.shipments);
    expect(first.context.transactions.filter(tx => tx.type === "SHIPMENT_DISPATCH"))
      .toHaveLength(2);
    expect(first.world.shipments?.size).toBe(2);
    expect(phase7Calls).toBe(2);
    expect(observedLawPhases.length).toBeGreaterThan(0);
    expect(new Set(observedLawPhases)).toEqual(new Set([1]));
    expect(f.world.shipments?.size).toBe(0);
  });

  it("refuses denied routes and altered statutory caps before any mixed trade dispatch", () => {
    const f = fixture();
    const onlyFx: Phase7Phase1TradeLawProvider = query =>
      query.linkId === f.fxRoute.link.linkId && query.goodId === GOOD
        ? null : undefined;
    const forged: Phase7LiveTradeInputBuilder = (world, context, frozen) => {
      // Even a malicious/mistaken builder modifying its supplied Map must not
      // rewrite the law snapshot retained by the tick coordinator.
      const editable = frozen!.permittedGoodsByDirectedLink as
        Map<TransportLinkId, Map<GoodId, number | null>>;
      editable.set(f.domesticRoute.link.linkId, new Map([[GOOD, null]]));
      return currentTradeInput(f)(world, context);
    };
    expect(() => executeM5PreparedTradeTick(
      f.world, 7, phase1AndPhase8, noWorldTransition, forged, undefined, onlyFx,
    )).toThrow(/eligible link lacks frozen Phase-1 permission/);

    const capped: Phase7Phase1TradeLawProvider = query =>
      query.goodId === GOOD &&
      (query.linkId === f.fxRoute.link.linkId ||
       query.linkId === f.domesticRoute.link.linkId) ? 1 : undefined;
    expect(() => executeM5PreparedTradeTick(
      f.world, 7, phase1AndPhase8, noWorldTransition,
      currentTradeInput(f), undefined, capped,
    )).toThrow(/frozen Phase-1 legal quantity cap/);
    expect(f.world.shipments?.size).toBe(0);
    expect(f.input.priorTransactions).toEqual([]);
  });

  it("refuses missing Phase-1 jurisdiction before querying law or opening Phase-7 builder", () => {
    const f = fixture();
    let lawQueries = 0;
    let planned = 0;
    expect(() => executeM5PreparedTradeTick(
      f.world, 7, (_world, context) => context, noWorldTransition,
      () => { planned++; return null; }, undefined,
      () => { lawQueries++; return null; },
    )).toThrow(/incomplete jurisdiction/);
    expect(lawQueries).toBe(0);
    expect(planned).toBe(0);
    expect(f.world.shipments?.size).toBe(0);
  });

  it("rejects a stale tick, stale journal or fabricated Phase-1 jurisdiction before settlement", () => {
    const f = fixture();
    const opening = f.world;
    const builder = currentTradeInput(f);
    expect(() => executeM5PreparedTradeTick(
      opening, 7, phase1AndPhase8, noWorldTransition,
      (world, context) => ({ ...builder(world, context), tick: 6 }),
    )).toThrow(/current canonical tick/);
    expect(() => executeM5PreparedTradeTick(
      opening, 7, phase1AndPhase8, noWorldTransition,
      (world, context) => ({
        ...builder(world, context),
        priorTransactions: [{ tick: 7, phase: 5, type: "FORGED",
          transactionId: createTransactionId("tx:forged:old"), amount: 0 }],
      }),
    )).toThrow(/live committed tick journal/);
    expect(() => executeM5PreparedTradeTick(
      opening, 7, phase1AndPhase8, noWorldTransition,
      (world, context) => ({
        ...builder(world, context), effectiveJurisdictionByRegion: new Map(),
      }),
    )).toThrow(/current Phase-1 jurisdiction/);
    expect(opening.shipments?.size).toBe(0);
    expect(f.input.priorTransactions).toEqual([]);
  });
});


/**
 * #673 / M5 conservation golden: source goods -> IN_TRANSIT -> destination
 * and all named cash holders, including the finite FX pool, form ONE
 * physically conserved world across several canonical ticks. Dispatch-only
 * journal checks cannot prove this invariant after deferred delivery.
 */
function m5WorldStockTotals(world: WorldState): {
  money: Map<string, number>;
  goods: Map<string, number>;
} {
  type Running = { sum: number; correction: number };
  const money = new Map<string, Running>();
  const goods = new Map<string, Running>();
  const add = (totals: Map<string, Running>, key: string, value: number): void => {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error("M5 golden encountered invalid live stock " + key);
    }
    const prev = totals.get(key) ?? { sum: 0, correction: 0 };
    const sum = prev.sum + value;
    const correction = prev.correction + (Math.abs(prev.sum) >= Math.abs(value)
      ? (prev.sum - sum) + value
      : (value - sum) + prev.sum);
    totals.set(key, { sum, correction });
  };
  const wallet = (w: ReadonlyMap<string, number>) => {
    for (const [currency, amount] of w) add(money, currency, amount);
  };
  const inventory = (i: ReadonlyMap<string, number>) => {
    for (const [good, quantity] of i) add(goods, good, quantity);
  };
  for (const state of world.states.values()) {
    wallet(state.treasury);
    inventory(state.publicInventory);
  }
  for (const clan of world.clans.values()) wallet(clan.treasury);
  for (const cohort of world.cohorts.values()) {
    wallet(cohort.wallet);
    inventory(cohort.householdInventory);
  }
  for (const unit of world.productionUnits.values()) {
    wallet(unit.wallet);
    inventory(unit.inputInventory);
    inventory(unit.outputInventory);
    inventory(unit.investmentInventory);
  }
  // FX pool reserves are independent physical owners, NOT authority wallets.
  for (const authority of world.monetaryAuthorities.values()) {
    for (const pool of authority.fxPools.values()) wallet(pool.cash);
  }
  for (const shipment of world.shipments?.values() ?? []) {
    add(goods, shipment.goodId, shipment.quantity);
  }
  const canonical = (totals: Map<string, Running>) => new Map(
    [...totals].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, running]) => [key, running.sum + running.correction] as const),
  );
  return { money: canonical(money), goods: canonical(goods) };
}

function expectM5WorldConserved(
  opening: ReturnType<typeof m5WorldStockTotals>,
  current: WorldState,
  destroyedGoods: number,
): void {
  const actual = m5WorldStockTotals(current);
  const { moneyEpsilon, quantityEpsilon } = current.simulationConfig.numeric;
  if (moneyEpsilon === undefined || quantityEpsilon === undefined) {
    throw new Error("M5 conservation golden needs canonical numeric tolerances");
  }
  expect([...actual.money.keys()]).toEqual([...opening.money.keys()]);
  expect([...actual.goods.keys()]).toEqual([...opening.goods.keys()]);
  for (const [currency, initial] of opening.money) {
    expect(Math.abs(actual.money.get(currency)! - initial),
      "currency " + currency + " must conserve across FX/pool/fees")
      .toBeLessThanOrEqual(moneyEpsilon);
  }
  for (const [good, initial] of opening.goods) {
    const destroyed = good === GOOD ? destroyedGoods : 0;
    expect(Math.abs(actual.goods.get(good)! - (initial - destroyed)),
      "good " + good + " must count in-transit and explicitly destroyed stock")
      .toBeLessThanOrEqual(quantityEpsilon);
  }
}

describe("M5 #673 multicycle world-level trade conservation golden", () => {
  const passPhase1: PhaseHandler = (world, context) =>
    context.phase === 1
      ? { ...context, effectiveJurisdictionByRegion: new Map(
        [...world.regions].map(([id, region]) => [id, region.controllerStateId]),
      ) }
      : context;
  const unchanged = (_phase: number, world: WorldState) => world;

  it.each([0, 0.125])(
    "conserves both currencies and goods at dispatch, in transit and arrival (loss rate %s)",
    (routineLossRate) => {
      const f = fixture();
      const links = new Map(f.world.transportLinks);
      for (const id of [f.fxRoute.link.linkId, f.domesticRoute.link.linkId]) {
        const link = links.get(id)!;
        links.set(id, { ...link, travelTicks: 2, seed: {
          ...link.seed, routinePhysicalLossRate: routineLossRate,
        } });
      }
      const opening: WorldState = { ...f.world, transportLinks: links };
      const initial = m5WorldStockTotals(opening);
      const build = (_world: WorldState, context: Parameters<PhaseHandler>[1]) => ({
        ...f.input,
        tick: context.tick,
        priorTransactions: context.transactions,
        effectiveJurisdictionByRegion: context.effectiveJurisdictionByRegion,
      });
      const dispatched = executeM5PreparedTradeTick(
        opening, 7, passPhase1, unchanged, build,
      );
      const replay = executeM5PreparedTradeTick(
        opening, 7, passPhase1, unchanged, build,
      );
      expect(dispatched.reconciliationErrors).toBeNull();
      expect(dispatched.phaseBoundaryError).toBeUndefined();
      expect(dispatched.context.transactions).toEqual(replay.context.transactions);
      expect(dispatched.world.shipments).toEqual(replay.world.shipments);
      expect(dispatched.world.shipments?.size).toBe(2);
      expect(dispatched.context.transactions.filter(tx => tx.type === "FX_INPUT"))
        .toHaveLength(1);
      expect(dispatched.context.transactions.filter(tx => tx.type === "FX_OUTPUT"))
        .toHaveLength(1);
      expect(dispatched.context.transactions.filter(tx => tx.type === "TRADE_GOODS_SALE"))
        .toHaveLength(2);
      expect(dispatched.context.transactions.filter(tx => tx.type === "SHIPMENT_DISPATCH"))
        .toHaveLength(2);

      const losses = dispatched.context.transactions.filter(
        tx => tx.type === "GOODS_TRANSPORT_LOSS",
      );
      expect(losses).toHaveLength(routineLossRate === 0 ? 0 : 2);
      const destroyed = losses.reduce((sum, tx) => sum + (tx.quantity ?? 0), 0);
      expect(destroyed).toBeCloseTo(4 * routineLossRate, 8);
      expectM5WorldConserved(initial, dispatched.world, destroyed);

      const inTransit = executeM5PreparedTradeTick(
        dispatched.world, 8, passPhase1, unchanged, () => null,
      );
      expect(inTransit.context.transactions).toEqual([]);
      expect(inTransit.world.shipments?.size).toBe(2);
      expectM5WorldConserved(initial, inTransit.world, destroyed);

      const arrived = executeM5PreparedTradeTick(
        inTransit.world, 9, passPhase1, unchanged, () => null,
      );
      expect(arrived.world.shipments?.size).toBe(0);
      expect(arrived.context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY"))
        .toHaveLength(2);
      expect(arrived.context.transactions.some(tx =>
        tx.type === "FX_INPUT" || tx.type === "FX_OUTPUT" ||
        tx.type === "TRADE_GOODS_SALE" || tx.type === "TRANSPORT_FEE" ||
        tx.type === "GOODS_TRANSPORT_LOSS")).toBe(false);
      expectM5WorldConserved(initial, arrived.world, destroyed);

      for (const buyer of [f.fx.buying.actor, f.dom.buying.actor]) {
        const before = readMarketActorInventory(opening, buyer, "GENERAL").get(GOOD) ?? 0;
        const after = readMarketActorInventory(arrived.world, buyer, "GENERAL").get(GOOD) ?? 0;
        const delivered = [...dispatched.world.shipments!.values()]
          .filter(shipment => actorRefKey(shipment.beneficialOwner) === actorRefKey(buyer))
          .reduce((sum, shipment) => sum + shipment.quantity, 0);
        expect(after - before).toBeCloseTo(delivered, 8);
        expect([...readActorWallet(arrived.world, buyer)])
          .toEqual([...readActorWallet(dispatched.world, buyer)]);
      }
      expect(opening.shipments?.size).toBe(0);
    },
  );

  it("fails atomically if arrival would credit an unrepresentable quantity", () => {
    const f = fixture();
    const links = new Map(f.world.transportLinks);
    for (const id of [f.fxRoute.link.linkId, f.domesticRoute.link.linkId]) {
      const link = links.get(id)!;
      links.set(id, { ...link, travelTicks: 2, seed: {
        ...link.seed, routinePhysicalLossRate: 0.125,
      } });
    }
    const opening: WorldState = { ...f.world, transportLinks: links };
    const dispatched = executeM5PreparedTradeTick(
      opening, 7, passPhase1, unchanged, (_world, context) => ({
        ...f.input, tick: context.tick, priorTransactions: context.transactions,
        effectiveJurisdictionByRegion: context.effectiveJurisdictionByRegion,
      }),
    );
    const buyerId = f.fxRoute.buyer.cohortId;
    const cohort = dispatched.world.cohorts.get(buyerId)!;
    const unstable: WorldState = { ...dispatched.world, cohorts:
      new Map(dispatched.world.cohorts).set(buyerId, {
        ...cohort,
        householdInventory: new Map(cohort.householdInventory).set(GOOD, 1e16),
      }),
    };
    const snapshot = m5WorldStockTotals(unstable);
    expect(() => executeM5PreparedTradeTick(
      unstable, 9, passPhase1, unchanged, () => null,
    )).toThrow(/destination goods credit loses quantity precision/);
    expect(m5WorldStockTotals(unstable)).toEqual(snapshot);
    expect(unstable.shipments?.size).toBe(2);
  });
});


describe("#1294 committed FX spend refusal atomicity", () => {
  it.each(["FX-only", "mixed"] as const)(
    "preserves opening owners on late MAIN spend refusal in %s execution",
    (mode) => {
      // The FX-only fixture has two distinct buyer intents and two real
      // one-unit FX lots. The mixed fixture has one FX and one domestic lot.
      const f = mode === "FX-only" ? sharedBuyerAndRouteFixture() : fixture();
      const execute = mode === "FX-only"
        ? executePreparedCrossCurrencyTradePlan
        : executePreparedMixedCurrencyTradePlan;
      const liveStocks = () => ({
        regions: f.world.regions, states: f.world.states,
        monetaryAuthorities: f.world.monetaryAuthorities, clans: f.world.clans,
        cohorts: f.world.cohorts, productionUnits: f.world.productionUnits,
        markets: f.world.markets, transportLinks: f.world.transportLinks,
        shipments: f.world.shipments, pendingTransitions: f.world.pendingTransitions,
      });
      const opening = structuredClone(liveStocks());
      const legalInput = structuredClone(f.input);
      const legal = execute(f.world, f.input);
      expect(legal.committedLots).toHaveLength(2);
      expect(legal.unfilledLotOrdinals).toEqual([]);
      expect(legal.world.shipments?.size).toBe(2);
      expect(legal.transactions.filter(tx => tx.type === "SHIPMENT_DISPATCH"))
        .toHaveLength(2);
      const fxLegCount = mode === "FX-only" ? 2 : 1;
      expect(legal.transactions.filter(tx => tx.type === "FX_INPUT"))
        .toHaveLength(fxLegCount);
      expect(legal.transactions.filter(tx => tx.type === "FX_OUTPUT"))
        .toHaveLength(fxLegCount);
      // Select a real FX receipt (the second in the FX-only fixture).
      const fxReceipts = legal.committedLots.filter(
        lot => lot.shipmentId.startsWith("sh:m5fx:"),
      );
      expect(fxReceipts).toHaveLength(fxLegCount);
      const receipt = fxReceipts[fxReceipts.length - 1]!;
      const debit = receipt.buyerTotalDebitDest;
      expect(Number.isFinite(debit)).toBe(true);
      expect(debit).toBeGreaterThan(0);
      const authorized = f.input.phase8MainIntents.find(
        intent => intent.id === receipt.buyerIntentId,
      )!;
      expect(authorized.side).toBe("BUY");
      expect(authorized.maxSpend!).toBeGreaterThan(debit);
      expect(legal.phase8MainIntents.find(i => i.id === authorized.id)?.maxSpend)
        .toBeCloseTo(authorized.maxSpend! - debit, 8);
      expect(liveStocks()).toEqual(opening);
      expect(f.input).toEqual(legalInput);

      for (const reverse of [false, true]) {
        // Keep the prepared plan, quotes, reservations, and physical wallet
        // legal; only narrow the distinct Phase-8 MAIN spend authorization.
        const intents = f.input.phase8MainIntents.map(intent =>
          intent.id === authorized.id ? { ...intent, maxSpend: debit / 2 } : intent,
        );
        if (reverse) intents.reverse();
        const refusedInput = { ...f.input, phase8MainIntents: intents };
        const before = structuredClone(refusedInput);
        expect(() => execute(f.world, refusedInput)).toThrow(
          /Phase-7 committed residual buyer destination-currency spend exceeds remaining intent budget/,
        );
        expect(liveStocks()).toEqual(opening);
        expect(refusedInput).toEqual(before);
        expect(f.input).toEqual(legalInput);
        expect(execute(f.world, f.input)).toEqual(legal);
      }
    },
  );
});
