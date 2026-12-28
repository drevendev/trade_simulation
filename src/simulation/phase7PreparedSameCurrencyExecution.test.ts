import { describe, expect, it, vi } from "vitest";
import * as sameCurrencyDispatch from "./phase7SameCurrencyDispatch";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { GoodId, ShipmentId, TransportLinkId } from "../domain/id";
import type { ActorRef } from "../domain/genesisLedger";
import { createMarketIntentId, type MarketIntent } from "./marketIntent";
import {
  phase7RegionCashKey, phase7RegionGoodKey,
} from "./phase7AggregateReservation";
import {
  phase7BuyerActorCashKey, phase7SellerEndpointKey,
} from "./phase7IntentMatching";
import {
  executePreparedSameCurrencyTradePlan,
  type Phase7SameCurrencyExecutionInput,
} from "./phase7PreparedSameCurrencyExecution";
import { readActorWallet, readMarketActorInventory } from "./marketSettlementTransition";
import { buildInitialWorld, type WorldState } from "./worldState";

const GOOD = "good:food" as GoodId;
const config = createDefaultSimulationConfig();

function fixture() {
  const root = buildInitialWorld(baselineScenario, baselineDefinitionPack, config, 87);
  const cohorts = [...root.cohorts.values()];
  const link = [...root.transportLinks.values()].find((candidate) => {
    const from = root.regions.get(candidate.fromRegionId);
    const to = root.regions.get(candidate.toRegionId);
    return from && to && candidate.travelTicks !== undefined &&
      from.settlementCurrencyId === to.settlementCurrencyId &&
      to.controllerStateId !== null &&
      cohorts.some((c) => c.seed.regionKey === from.seed.key) &&
      cohorts.some((c) => c.seed.regionKey === to.seed.key);
  });
  if (!link || link.travelTicks === undefined) throw new Error("same-currency route fixture missing");
  const origin = root.regions.get(link.fromRegionId)!;
  const dest = root.regions.get(link.toRegionId)!;
  const sellerCohort = cohorts.find((c) => c.seed.regionKey === origin.seed.key)!;
  const buyerCohort = cohorts.find((c) => c.seed.regionKey === dest.seed.key)!;
  const receiver = cohorts.find((c) =>
    c.cohortId !== buyerCohort.cohortId && c.cohortId !== sellerCohort.cohortId)!;
  const seller: ActorRef = { type: "COHORT", cohortId: sellerCohort.cohortId };
  const buyer: ActorRef = { type: "COHORT", cohortId: buyerCohort.cohortId };
  const currency = dest.settlementCurrencyId;
  const cohortsNext = new Map(root.cohorts);
  cohortsNext.set(sellerCohort.cohortId, {
    ...sellerCohort,
    householdInventory: new Map(sellerCohort.householdInventory).set(GOOD, 10),
    wallet: new Map(sellerCohort.wallet).set(currency, 5),
  });
  cohortsNext.set(buyerCohort.cohortId, {
    ...buyerCohort,
    wallet: new Map(buyerCohort.wallet).set(currency, 100),
  });
  cohortsNext.set(receiver.cohortId, {
    ...receiver,
    wallet: new Map(receiver.wallet).set(currency, 1),
  });
  // This test deliberately exercises a same-currency *international*
  // route. A shared settlement currency does not imply a shared State.
  const foreignStateId = [...root.states.keys()]
    .find(id => id !== dest.controllerStateId);
  if (!foreignStateId) throw new Error("another State is required for the customs fixture");
  const world: WorldState = {
    ...root,
    regions: new Map(root.regions).set(origin.regionId, {
      ...origin, controllerStateId: foreignStateId,
    }),
    cohorts: cohortsNext,
    transportLinks: new Map(root.transportLinks).set(link.linkId, {
      ...link, feeReceiver: { type: "COHORT", cohortId: receiver.cohortId },
    }),
  };
  const sellerIntent: MarketIntent = {
    id: createMarketIntentId("mi:87:sell"),
    actor: seller, regionId: origin.regionId, goodId: GOOD,
    side: "SELL", purpose: "INVENTORY_REBALANCE",
    desiredQuantity: 5, minimumReserveQuantity: 0,
    sourcePlanId: "plan:87:sell",
  };
  const buyerIntent: MarketIntent = {
    id: createMarketIntentId("mi:87:buy"),
    actor: buyer, regionId: dest.regionId, goodId: GOOD,
    side: "BUY", purpose: "CONSUMPTION",
    desiredQuantity: 5, maxSpend: 20, sourcePlanId: "plan:87:buy",
  };
  const planId = "plan:87:trade";
  const input: Phase7SameCurrencyExecutionInput = {
    tick: 87,
    planInput: {
      opportunities: [{
        planId, linkId: link.linkId, originRegionId: origin.regionId,
        destinationRegionId: dest.regionId, goodId: GOOD,
        authorizedAtPhase1: true,
        exportableQuantity: 2, residualImportDemandQuantity: 2,
        buyerRemainingBudgetDest: 20, cargoWeightPerUnit: 1,
        destinationReferenceGrossUnitPrice: 12,
        landedGrossUnitCostDest: 4,
        sourceSellerNetUnitPrice: 3, destinationReferenceNetUnitPrice: 12,
        estimatedTransportUnitCostDest: 0.5, estimatedTariffRate: 0.1,
        estimatedFxInputPerSourceCurrency: 1, shortageRateDestination: 0.2,
      }],
      scorePolicy: {
        tradeProfitWeight: 1, shortageWeight: 1,
        minimumTradeScore: 0.05, maximumShortagePremiumShare: 0.25,
      },
      infrastructureFactors: new Map([[link.linkId, 1]]),
      eligibleDirectedLinkIdsAtPhase1: new Set<TransportLinkId>([link.linkId]),
      aggregateBudgets: {
        exportableByOriginGood: new Map([
          [phase7RegionGoodKey(origin.regionId, GOOD), 2],
        ]),
        importDemandByDestinationGood: new Map([
          [phase7RegionGoodKey(dest.regionId, GOOD), 2],
        ]),
        buyerCashByDestinationCurrency: new Map([
          [phase7RegionCashKey(dest.regionId, currency), 20],
        ]),
        fxOutputByPairCurrency: new Map(),
      },
      actorBudgets: {
        sellerExportableByEndpoint: new Map([[phase7SellerEndpointKey(sellerIntent), 2]]),
        buyerCashByActorCurrency: new Map([
          [phase7BuyerActorCashKey(buyer, currency), 100],
        ]),
      },
      actorsByTradePlanId: new Map([[planId, {
        sellers: [{ intent: sellerIntent, residualQuantity: 5 }],
        buyers: [{ intent: buyerIntent, residualQuantity: 5, remainingBuyerSpend: 20 }],
      }]]),
    },
    termsByTradePlanId: new Map([[planId, {
      sellerNetUnitPrice: 3, transportFeePerUnitDest: 0.5,
      tariffPerUnitDest: 0.25, consumptionTaxPerUnitDest: 0.25,
    }]]),
    effectiveJurisdictionByRegion: new Map(
      [...world.regions].map(([id, region]) => [id, region.controllerStateId]),
    ),
    remainingCargoWeightByLink: new Map([[link.linkId, 50]]),
    priorTransactions: [],
    phase8MainIntents: [sellerIntent, buyerIntent],
  };
  return { world, input, link, origin, dest, seller, buyer, sellerIntent, buyerIntent };
}

describe("M5 / #673 prepared actor lots -> real same-currency settlements", () => {
  it("re-preflights live owners, commits one shipment and projects ONLY paid Phase-8 residuals", () => {
    const f = fixture();
    const result = executePreparedSameCurrencyTradePlan(f.world, f.input);
    const shipment = result.world.shipments?.get(result.committedLots[0]!.shipmentId as ShipmentId);
    expect(result.prepared.actorMatches.lots).toHaveLength(1);
    expect(result.committedLots).toHaveLength(1);
    expect(result.committedLots[0]).toMatchObject({
      sellerIntentId: f.sellerIntent.id, buyerIntentId: f.buyerIntent.id,
      dispatchedQuantity: 2, buyerTotalDebitDest: 8,
    });
    expect(shipment?.quantity).toBe(2);
    expect(shipment?.buyerGoodsPaymentAmount).toBe(6);
    expect(result.transactions.map(tx => tx.type)).toEqual([
      "TRADE_GOODS_SALE", "TRANSPORT_FEE", "IMPORT_TARIFF",
      "CONSUMPTION_TAX", "SHIPMENT_DISPATCH",
    ]);
    expect(readMarketActorInventory(result.world, f.seller, "GENERAL").get(GOOD)).toBe(8);
    expect(readActorWallet(result.world, f.buyer).get(f.dest.settlementCurrencyId)).toBe(92);
    expect(result.remainingCargoWeightByLink.get(f.link.linkId)).toBe(48);
    expect(result.phase8MainIntents).toEqual([
      { ...f.buyerIntent, desiredQuantity: 3, maxSpend: 12 },
      { ...f.sellerIntent, desiredQuantity: 3 },
    ].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    expect(f.world.shipments?.size).toBe(0);
    expect(readMarketActorInventory(f.world, f.seller, "GENERAL").get(GOOD)).toBe(10);
    expect(f.input.priorTransactions).toEqual([]);
    expect(f.input.remainingCargoWeightByLink.get(f.link.linkId)).toBe(50);
  });

  it("replays with stable shipment/bundle IDs, independently of opening state mutation", () => {
    const f = fixture();
    const first = executePreparedSameCurrencyTradePlan(f.world, f.input);
    const replay = executePreparedSameCurrencyTradePlan(f.world, f.input);
    expect([...first.world.shipments!]).toEqual([...replay.world.shipments!]);
    expect(first.transactions).toEqual(replay.transactions);
    expect(first.phase8MainIntents).toEqual(replay.phase8MainIntents);
    expect(() => executePreparedSameCurrencyTradePlan(first.world, f.input))
      .toThrow(/duplicate shipment identity/);
  });

  it("refuses a quote that differs from the reserved buyer gross amount", () => {
    const f = fixture();
    const bad = {
      ...f.input,
      termsByTradePlanId: new Map([["plan:87:trade", {
        sellerNetUnitPrice: 3, transportFeePerUnitDest: 0.5,
        tariffPerUnitDest: 0.25, consumptionTaxPerUnitDest: 0,
      }]]),
    };
    expect(() => executePreparedSameCurrencyTradePlan(f.world, bad))
      .toThrow(/gross quote/);
    expect(f.world.shipments?.size).toBe(0);
    expect(readActorWallet(f.world, f.buyer).get(f.dest.settlementCurrencyId)).toBe(100);
  });

  it("rejects live cash/cargo deficits rather than trusting prepared reservations", () => {
    const f = fixture();
    const buyerCohort = f.buyer.type === "COHORT" ? f.world.cohorts.get(f.buyer.cohortId)! : null;
    if (!buyerCohort || f.buyer.type !== "COHORT") throw new Error("invalid fixture");
    const broke: WorldState = {
      ...f.world,
      cohorts: new Map(f.world.cohorts).set(buyerCohort.cohortId, {
        ...buyerCohort,
        wallet: new Map(buyerCohort.wallet).set(f.dest.settlementCurrencyId, 7),
      }),
    };
    expect(() => executePreparedSameCurrencyTradePlan(broke, f.input))
      .toThrow();
    expect(() => executePreparedSameCurrencyTradePlan(f.world, {
      ...f.input, remainingCargoWeightByLink: new Map([[f.link.linkId, 1]]),
    })).toThrow(/insufficient transport capacity/);
    expect(broke.shipments?.size).toBe(0);
    expect(f.world.shipments?.size).toBe(0);
  });

  it("rejects same-region MAIN buyer actor substitution with an unchanged intent ID", () => {
    const f = fixture();
    const originalBuyerId = f.buyer.type === "COHORT" ? f.buyer.cohortId : null;
    const alternate = [...f.world.cohorts.values()].find((c) =>
      c.seed.regionKey === f.dest.seed.key && c.cohortId !== originalBuyerId);
    if (!alternate) throw new Error("alternate destination cohort missing");
    const forgedMainBuyer: MarketIntent = {
      ...f.buyerIntent,
      actor: { type: "COHORT", cohortId: alternate.cohortId },
    };
    expect(() => executePreparedSameCurrencyTradePlan(f.world, {
      ...f.input,
      phase8MainIntents: [f.sellerIntent, forgedMainBuyer],
    })).toThrow(/stale Phase-8 MAIN intent actor\/owner/);
    expect(f.world.shipments?.size).toBe(0);
    expect(readActorWallet(f.world, f.buyer).get(f.dest.settlementCurrencyId)).toBe(100);
    expect(f.input.remainingCargoWeightByLink.get(f.link.linkId)).toBe(50);
  });

  it("rejects same-region MAIN seller actor substitution with an unchanged intent ID", () => {
    const f = fixture();
    const originalSellerId = f.seller.type === "COHORT" ? f.seller.cohortId : null;
    const alternate = [...f.world.cohorts.values()].find((c) =>
      c.seed.regionKey === f.origin.seed.key && c.cohortId !== originalSellerId);
    if (!alternate) throw new Error("alternate origin cohort missing");
    const forgedMainSeller: MarketIntent = {
      ...f.sellerIntent,
      actor: { type: "COHORT", cohortId: alternate.cohortId },
    };
    expect(() => executePreparedSameCurrencyTradePlan(f.world, {
      ...f.input,
      phase8MainIntents: [forgedMainSeller, f.buyerIntent],
    })).toThrow(/stale Phase-8 MAIN intent actor\/owner/);
    expect(f.world.shipments?.size).toBe(0);
    expect(readMarketActorInventory(f.world, f.seller, "GENERAL").get(GOOD)).toBe(10);
    expect(f.input.priorTransactions).toEqual([]);
  });

  it("does not return a partial world if Phase-8 receipt/intent authentication fails", () => {
    const f = fixture();
    expect(() => executePreparedSameCurrencyTradePlan(f.world, {
      ...f.input, phase8MainIntents: [f.sellerIntent],
    })).toThrow(/stale Phase-8 MAIN intent/);
    expect(readMarketActorInventory(f.world, f.seller, "GENERAL").get(GOOD)).toBe(10);
    expect(f.world.shipments?.size).toBe(0);
  });

  // #1294: planning and post-Phase-4 MAIN authorization are distinct inputs.
  // Leave the prepared lot and live wallets/cargo legal, then change only a
  // MAIN envelope. The specific projector error establishes a late refusal,
  // rather than an early quote, actor-authentication or settlement refusal.
  it.each([
    { target: "seller quantity", sellerQuantity: 1, buyerQuantity: 5, maxSpend: 20 },
    { target: "buyer quantity", sellerQuantity: 5, buyerQuantity: 1, maxSpend: 20 },
    { target: "buyer destination-currency spend", sellerQuantity: 5, buyerQuantity: 5, maxSpend: 7 },
  ])("keeps all live owners and evidence unchanged on late $target refusal", ({
    target, sellerQuantity, buyerQuantity, maxSpend,
  }) => {
    const f = fixture();
    const liveStocks = () => ({
      regions: f.world.regions, states: f.world.states,
      monetaryAuthorities: f.world.monetaryAuthorities, clans: f.world.clans,
      cohorts: f.world.cohorts, productionUnits: f.world.productionUnits,
      markets: f.world.markets, transportLinks: f.world.transportLinks,
      shipments: f.world.shipments, pendingTransitions: f.world.pendingTransitions,
    });
    const opening = structuredClone(liveStocks());
    const legalInput = structuredClone(f.input);
    const legal = executePreparedSameCurrencyTradePlan(f.world, f.input);
    expect(legal.committedLots).toHaveLength(1);
    expect(legal.committedLots[0]).toMatchObject({
      dispatchedQuantity: 2, buyerTotalDebitDest: 8,
    });
    expect(legal.transactions).toHaveLength(5);
    expect(legal.remainingCargoWeightByLink.get(f.link.linkId)).toBe(48);
    expect(legal.world.shipments?.size).toBe(1);
    expect(legal.phase8MainIntents).toContainEqual({
      ...f.buyerIntent, desiredQuantity: 3, maxSpend: 12,
    });
    expect(legal.phase8MainIntents).toContainEqual({
      ...f.sellerIntent, desiredQuantity: 3,
    });
    expect(liveStocks()).toEqual(opening);
    expect(f.input).toEqual(legalInput);

    for (const reverse of [false, true]) {
      const phase8MainIntents: MarketIntent[] = [
        { ...f.sellerIntent, desiredQuantity: sellerQuantity },
        { ...f.buyerIntent, desiredQuantity: buyerQuantity, maxSpend },
      ];
      if (reverse) phase8MainIntents.reverse();
      const refusedInput = { ...f.input, phase8MainIntents };
      const refusedBefore = structuredClone(refusedInput);
      expect(() => executePreparedSameCurrencyTradePlan(f.world, refusedInput))
        .toThrow(new RegExp("Phase-7 committed residual " + target +
          " exceeds remaining intent budget"));
      expect(liveStocks()).toEqual(opening);
      expect(refusedInput).toEqual(refusedBefore);
      expect(f.input).toEqual(legalInput);
      expect(executePreparedSameCurrencyTradePlan(f.world, f.input)).toEqual(legal);
    }
  });

  it("preserves actual named debits for exact standalone MAIN cash authorization", () => {
    const f = fixture();
    const taxPerUnit = 0.2500000000000001;
    const terms = new Map(f.input.termsByTradePlanId);
    terms.set("plan:87:trade", {
      ...terms.get("plan:87:trade")!,
      consumptionTaxPerUnitDest: taxPerUnit,
    });
    const named = [6, 1, 0.5, 2 * taxPerUnit];
    // These binary64 amounts are exact multiples of 2^-52. An independent
    // integer oracle distinguishes their exact sum from the rounded gross.
    const units = (amount: number) => BigInt(amount * 2 ** 52);
    const exactPaid = named.reduce((sum, amount) => sum + units(amount), 0n);
    const rounded = named.reduce((sum, amount) => sum + amount, 0);
    expect(rounded).toBe(8);
    expect(exactPaid - units(rounded)).toBe(1n);

    const fundedCap = 8 + 2 ** -49;
    const makeInput = (maxSpend: number, reverse: boolean): Phase7SameCurrencyExecutionInput => {
      const main = [f.sellerIntent, { ...f.buyerIntent, maxSpend }];
      return {
        ...f.input, termsByTradePlanId: terms,
        phase8MainIntents: reverse ? main.reverse() : main,
      };
    };
    const openingWorld = structuredClone(f.world);
    const openingInput = structuredClone(f.input);
    const funded = makeInput(fundedCap, false);
    const fundedBefore = structuredClone(funded);
    const result = executePreparedSameCurrencyTradePlan(f.world, funded);
    expect(result.world.shipments?.size).toBe(1);
    expect(result.committedLots).toHaveLength(1);
    expect(result.committedLots[0]).toMatchObject({
      dispatchedQuantity: 2, buyerTotalDebitDest: 8,
      buyerDebitAmountsDest: named,
    });
    const actualDebits = result.transactions.filter(tx =>
      ["TRADE_GOODS_SALE", "TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX"]
        .includes(tx.type),
    ).map(tx => tx.moneyAmount);
    expect(actualDebits).toEqual(named);
    expect(readActorWallet(result.world, f.buyer).get(f.dest.settlementCurrencyId)).toBe(92);
    expect(readMarketActorInventory(result.world, f.seller, "GENERAL").get(GOOD)).toBe(8);
    expect(result.remainingCargoWeightByLink.get(f.link.linkId)).toBe(48);
    const exactRemaining = units(fundedCap) - exactPaid;
    expect(exactRemaining).toBe(7n);
    expect(result.phase8MainIntents).toContainEqual({
      ...f.buyerIntent, desiredQuantity: 3, maxSpend: Number(exactRemaining) * 2 ** -52,
    });
    expect(result.phase8MainIntents).toContainEqual({ ...f.sellerIntent, desiredQuantity: 3 });
    expect(executePreparedSameCurrencyTradePlan(f.world, makeInput(fundedCap, true)))
      .toEqual(result);
    expect(funded).toEqual(fundedBefore);

    // MAIN is narrower than the plan budget, but the live wallet and cargo
    // remain funded. A rounded-only projector would wrongly authorize this
    // exact one-unit excess in 2^-52 units after the staged dispatch.
    for (const reverse of [false, true]) {
      const refused = makeInput(rounded, reverse);
      const refusedBefore = structuredClone(refused);
      expect(() => executePreparedSameCurrencyTradePlan(f.world, refused))
        .toThrow(/buyer destination-currency spend exceeds exact opening intent budget/);
      expect(refused).toEqual(refusedBefore);
      expect(f.world).toEqual(openingWorld);
      expect(f.input).toEqual(openingInput);
    }
    expect(executePreparedSameCurrencyTradePlan(f.world, funded)).toEqual(result);
    expect(f.world).toEqual(openingWorld);
    expect(f.input).toEqual(openingInput);
  });

  it("refuses misattributed named payment rows even when their gross is unchanged", () => {
    const f = fixture();
    const before = structuredClone({ world: f.world, input: f.input });
    const realDispatch = sameCurrencyDispatch.settleSameCurrencyTradeDispatch;
    type Rows = ReturnType<typeof realDispatch>["newTransactions"];
    type Row = Rows[number];
    const debitTotal = (rows: Rows) => rows.filter(tx =>
      ["TRADE_GOODS_SALE", "TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX"]
        .includes(tx.type),
    ).reduce((sum, tx) => sum + (tx.moneyAmount ?? NaN), 0);
    const alterFee = (rows: Rows, patch: Partial<Row>): Rows => rows.map(tx =>
      tx.type === "TRANSPORT_FEE" ? { ...tx, ...patch } : tx);
    const otherCurrency = [...f.world.currencies.keys()].find(id =>
      id !== f.dest.settlementCurrencyId);
    if (!otherCurrency) throw new Error("second currency required");
    const control = executePreparedSameCurrencyTradePlan(f.world, f.input);
    expect(control.committedLots[0]?.buyerDebitAmountsDest).toEqual([6, 1, 0.5, 0.5]);
    expect(debitTotal(control.transactions)).toBe(8);
    const cases: ReadonlyArray<readonly [string, (rows: Rows) => Rows]> = [
      ["swapped positive fee/tariff amounts", rows => rows.map(tx =>
        tx.type === "TRANSPORT_FEE" ? { ...tx, amount: 0.5, moneyAmount: 0.5 } :
        tx.type === "IMPORT_TARIFF" ? { ...tx, amount: 1, moneyAmount: 1 } : tx)],
      ["split duplicate fee", rows => rows.flatMap(tx => tx.type === "TRANSPORT_FEE"
        ? [{ ...tx, amount: 0.5, moneyAmount: 0.5 },
          { ...tx, amount: 0.5, moneyAmount: 0.5 }] : [tx])],
      ["wrong payer", rows => alterFee(rows, { source: f.seller })],
      ["wrong beneficiary", rows => alterFee(rows, { destination: f.buyer })],
      ["wrong currency", rows => alterFee(rows, { currencyId: otherCurrency })],
      ["wrong phase", rows => alterFee(rows, { phase: 6 })],
      ["wrong tick", rows => alterFee(rows, { tick: f.input.tick - 1 })],
      ["wrong payment source region", rows => alterFee(rows, {
        sourceRegionId: f.buyerIntent.regionId,
      })],
      ["wrong payment destination region", rows => alterFee(rows, {
        destinationRegionId: f.sellerIntent.regionId,
      })],
      ["duplicate payment identity", rows => alterFee(rows, {
        transactionId: rows.find(row => row.type === "TRADE_GOODS_SALE")!.transactionId,
      })],
      ["wrong sale unit price", rows => rows.map(row => row.type === "TRADE_GOODS_SALE"
        ? { ...row, unitPrice: 4 } : row)],
      ["inconsistent amount observation", rows => alterFee(rows, { amount: 2 })],
      ["same-currency fee claims FX", rows => alterFee(rows, {
        fxSettlementId: "fxs:forged" as NonNullable<Row["fxSettlementId"]>,
      })],
      ["fee claims physical good", rows => alterFee(rows, { goodId: GOOD })],
      ["fee claims physical quantity", rows => alterFee(rows, { quantity: 2 })],
      ["fee claims unit price", rows => alterFee(rows, { unitPrice: 3 })],
      ["sale claims gross withholding", rows => rows.map(row => row.type === "TRADE_GOODS_SALE"
        ? { ...row, grossMoneyAmount: 7 } : row)],
      ["tariff claims assessed tax", rows => rows.map(row => row.type === "IMPORT_TARIFF"
        ? { ...row, assessedTaxAmount: 1 } : row)],
      ["tax claims second tax amount", rows => rows.map(row => row.type === "CONSUMPTION_TAX"
        ? { ...row, taxAmount: 1 } : row)],
    ];
    for (const [label, corrupt] of cases) {
      const spy = vi.spyOn(sameCurrencyDispatch, "settleSameCurrencyTradeDispatch")
        .mockImplementation((world, request) => {
          const actual = realDispatch(world, request);
          const newTransactions = corrupt(actual.newTransactions);
          expect(debitTotal(newTransactions), label).toBe(8);
          expect(newTransactions, label).not.toEqual(actual.newTransactions);
          return {
            ...actual, newTransactions,
            transactions: [...request.priorTransactions, ...newTransactions],
          };
        });
      try {
        expect(() => executePreparedSameCurrencyTradePlan(f.world, f.input), label)
          .toThrow(/committed named buyer debit does not match frozen payment leg/);
        expect(spy, label).toHaveBeenCalledTimes(1);
        expect({ world: f.world, input: f.input }, label).toEqual(before);
      } finally {
        spy.mockRestore();
      }
      expect(executePreparedSameCurrencyTradePlan(f.world, f.input), label).toEqual(control);
    }
    expect({ world: f.world, input: f.input }).toEqual(before);
  });

  it("authenticates dispatch provenance independently of unchanged payment totals", () => {
    const f = fixture();
    const before = structuredClone({ world: f.world, input: f.input });
    const realDispatch = sameCurrencyDispatch.settleSameCurrencyTradeDispatch;
    type Rows = ReturnType<typeof realDispatch>["newTransactions"];
    type Row = Rows[number];
    const control = executePreparedSameCurrencyTradePlan(f.world, f.input);
    expect(control.committedLots[0]?.buyerDebitAmountsDest).toEqual([6, 1, 0.5, 0.5]);
    const dispatch = control.transactions.find(row => row.type === "SHIPMENT_DISPATCH")!;
    expect(dispatch).toMatchObject({
      tick: f.input.tick, phase: 7, goodId: GOOD, quantity: 2, amount: 2,
      sourceRegionId: f.sellerIntent.regionId, destinationRegionId: f.buyerIntent.regionId,
    });
    expect(dispatch.transactionId).toBe(`tx:${dispatch.bundleId}:dispatch`);
    const sale = control.transactions.find(row => row.type === "TRADE_GOODS_SALE")!;
    expect(sale.transactionId).not.toBe(dispatch.transactionId);
    const cases: ReadonlyArray<readonly [string, Partial<Row>]> = [
      ["duplicate dispatch identity", { transactionId: sale.transactionId }],
      ["wrong unique dispatch identity", {
        transactionId: "tx:forged-dispatch" as Row["transactionId"],
      }],
      ["wrong amount", { amount: 3 }],
      ["wrong tick", { tick: f.input.tick - 1 }],
      ["wrong phase", { phase: 6 }],
      ["wrong good", { goodId: "good:forged" as typeof GOOD }],
      ["wrong source region", { sourceRegionId: dispatch.destinationRegionId! }],
      ["wrong destination region", { destinationRegionId: dispatch.sourceRegionId! }],
      ["dispatch claims currency", { currencyId: f.dest.settlementCurrencyId }],
      ["dispatch claims money", { moneyAmount: 2 }],
      ["dispatch claims gross money", { grossMoneyAmount: 2 }],
      ["dispatch claims assessed tax", { assessedTaxAmount: 2 }],
      ["dispatch claims tax", { taxAmount: 2 }],
      ["dispatch claims unit price", { unitPrice: 3 }],
      ["dispatch claims FX", {
        fxSettlementId: "fxs:forged" as NonNullable<Row["fxSettlementId"]>,
      }],
    ];
    for (const [label, patch] of cases) {
      const spy = vi.spyOn(sameCurrencyDispatch, "settleSameCurrencyTradeDispatch")
        .mockImplementation((world, request) => {
          const actual = realDispatch(world, request);
          const newTransactions = actual.newTransactions.map(row =>
            row.type === "SHIPMENT_DISPATCH" ? { ...row, ...patch } : row);
          expect(newTransactions, label).not.toEqual(actual.newTransactions);
          expect(newTransactions.filter(row => row.type !== "SHIPMENT_DISPATCH"), label)
            .toEqual(actual.newTransactions.filter(row => row.type !== "SHIPMENT_DISPATCH"));
          return {
            ...actual, newTransactions,
            transactions: [...request.priorTransactions, ...newTransactions],
          };
        });
      try {
        expect(() => executePreparedSameCurrencyTradePlan(f.world, f.input), label)
          .toThrow(/atomic dispatch did not commit matching goods, shipment and journal/);
        expect(spy, label).toHaveBeenCalledTimes(1);
        expect({ world: f.world, input: f.input }, label).toEqual(before);
      } finally {
        spy.mockRestore();
      }
      expect(executePreparedSameCurrencyTradePlan(f.world, f.input), label).toEqual(control);
    }
  });

  it("authenticates the optional physical loss and refuses extra journal rows", () => {
    const f = fixture();
    const link = f.world.transportLinks.get(f.link.linkId)!;
    const world: WorldState = {
      ...f.world,
      transportLinks: new Map(f.world.transportLinks).set(f.link.linkId, {
        ...link, seed: { ...link.seed, routinePhysicalLossRate: 0.25 },
      }),
    };
    const before = structuredClone({ world, input: f.input });
    const realDispatch = sameCurrencyDispatch.settleSameCurrencyTradeDispatch;
    type Rows = ReturnType<typeof realDispatch>["newTransactions"];
    type Row = Rows[number];
    const control = executePreparedSameCurrencyTradePlan(world, f.input);
    const shipment = control.world.shipments?.get(control.committedLots[0]!.shipmentId as ShipmentId);
    expect(shipment?.quantity).toBe(1.5);
    expect(control.committedLots[0]?.buyerDebitAmountsDest).toEqual([6, 1, 0.5, 0.5]);
    const loss = control.transactions.find(row => row.type === "GOODS_TRANSPORT_LOSS")!;
    expect(loss).toMatchObject({ quantity: 0.5, amount: 0.5, source: f.buyer });
    expect(loss.transactionId).toBe(`tx:${loss.bundleId}:loss`);
    expect(control.transactions).toHaveLength(6);
    const cases: ReadonlyArray<readonly [string, (rows: Rows) => Rows]> = [
      ["missing loss", rows => rows.filter(row => row.type !== "GOODS_TRANSPORT_LOSS")],
      ["duplicate loss", rows => [...rows, loss]],
      ["forged loss quantity", rows => rows.map(row => row.type === "GOODS_TRANSPORT_LOSS"
        ? { ...row, amount: 0.25, quantity: 0.25 } : row)],
      ["forged loss identity", rows => rows.map(row => row.type === "GOODS_TRANSPORT_LOSS"
        ? { ...row, transactionId: "tx:forged-loss" as Row["transactionId"] } : row)],
      ["loss claims gross money", rows => rows.map(row => row.type === "GOODS_TRANSPORT_LOSS"
        ? { ...row, grossMoneyAmount: 2 } : row)],
      ["loss claims assessed tax", rows => rows.map(row => row.type === "GOODS_TRANSPORT_LOSS"
        ? { ...row, assessedTaxAmount: 2 } : row)],
      ["loss claims tax", rows => rows.map(row => row.type === "GOODS_TRANSPORT_LOSS"
        ? { ...row, taxAmount: 2 } : row)],
      ["loss claims unit price", rows => rows.map(row => row.type === "GOODS_TRANSPORT_LOSS"
        ? { ...row, unitPrice: 3 } : row)],
      ["loss claims FX", rows => rows.map(row => row.type === "GOODS_TRANSPORT_LOSS"
        ? { ...row, fxSettlementId: "fxs:forged" as NonNullable<Row["fxSettlementId"]> } : row)],
      ["unrelated journal row", rows => [...rows, { ...loss, type: "SHIPMENT_DISPATCH",
        bundleId: "tb:unrelated" as NonNullable<Row["bundleId"]>,
        transactionId: "tx:unrelated" as Row["transactionId"] }]],
    ];
    for (const [label, corrupt] of cases) {
      const spy = vi.spyOn(sameCurrencyDispatch, "settleSameCurrencyTradeDispatch")
        .mockImplementation((opening, request) => {
          const actual = realDispatch(opening, request);
          const newTransactions = corrupt(actual.newTransactions);
          expect(newTransactions, label).not.toEqual(actual.newTransactions);
          return { ...actual, newTransactions,
            transactions: [...request.priorTransactions, ...newTransactions] };
        });
      try {
        expect(() => executePreparedSameCurrencyTradePlan(world, f.input), label)
          .toThrow(/committed physical loss does not match frozen dispatch bundle/);
        expect(spy, label).toHaveBeenCalledTimes(1);
        expect({ world, input: f.input }, label).toEqual(before);
      } finally {
        spy.mockRestore();
      }
      expect(executePreparedSameCurrencyTradePlan(world, f.input), label).toEqual(control);
    }
    const noLoss = executePreparedSameCurrencyTradePlan(f.world, f.input);
    expect(noLoss.transactions.some(row => row.type === "GOODS_TRANSPORT_LOSS")).toBe(false);
    const beforeNoLoss = structuredClone({ world: f.world, input: f.input });
    const spy = vi.spyOn(sameCurrencyDispatch, "settleSameCurrencyTradeDispatch")
      .mockImplementation((opening, request) => {
        const actual = realDispatch(opening, request);
        const newTransactions = [...actual.newTransactions, loss];
        return { ...actual, newTransactions,
          transactions: [...request.priorTransactions, ...newTransactions] };
      });
    try {
      expect(() => executePreparedSameCurrencyTradePlan(f.world, f.input))
        .toThrow(/committed physical loss does not match frozen dispatch bundle/);
      expect(spy).toHaveBeenCalledTimes(1);
      expect({ world: f.world, input: f.input }).toEqual(beforeNoLoss);
    } finally {
      spy.mockRestore();
    }
    expect(executePreparedSameCurrencyTradePlan(f.world, f.input)).toEqual(noLoss);
  });

  it("authenticates dispatched cargo capacity independently of surviving cargo and journal", () => {
    const f = fixture();
    const link = f.world.transportLinks.get(f.link.linkId)!;
    const other = [...f.world.transportLinks.keys()].find(id => id !== f.link.linkId);
    if (!other) throw new Error("another link is required for capacity receipt control");
    const world: WorldState = {
      ...f.world,
      transportLinks: new Map(f.world.transportLinks).set(f.link.linkId, {
        ...link, seed: { ...link.seed, routinePhysicalLossRate: 0.25 },
      }),
    };
    const input: Phase7SameCurrencyExecutionInput = {
      ...f.input,
      remainingCargoWeightByLink: new Map([[f.link.linkId, 50], [other, 17]]),
    };
    const before = structuredClone({ world, input });
    const control = executePreparedSameCurrencyTradePlan(world, input);
    expect(control.world.shipments?.get(control.committedLots[0]!.shipmentId as ShipmentId)
      ?.quantity).toBe(1.5);
    expect(control.committedLots[0]?.dispatchedQuantity).toBe(2);
    expect(control.remainingCargoWeightByLink).toEqual(
      new Map([[f.link.linkId, 48], [other, 17]]));
    const realDispatch = sameCurrencyDispatch.settleSameCurrencyTradeDispatch;
    type Capacity = Map<TransportLinkId, number>;
    const cases: ReadonlyArray<readonly [string, (map: Capacity) => void]> = [
      ["restored target capacity", map => { map.set(f.link.linkId, 50); }],
      ["charged only surviving quantity", map => { map.set(f.link.linkId, 48.5); }],
      ["excess target debit", map => { map.set(f.link.linkId, 47); }],
      ["missing target", map => { map.delete(f.link.linkId); }],
      ["nonfinite target", map => { map.set(f.link.linkId, NaN); }],
      ["changed unrelated link", map => { map.set(other, 18); }],
      ["missing unrelated link", map => { map.delete(other); }],
      ["extra link", map => { map.set("tl:forged-capacity" as TransportLinkId, 1); }],
    ];
    for (const [label, corrupt] of cases) {
      const spy = vi.spyOn(sameCurrencyDispatch, "settleSameCurrencyTradeDispatch")
        .mockImplementation((opening, request) => {
          const actual = realDispatch(opening, request);
          expect(actual.newTransactions, label).toEqual(control.transactions);
          expect(actual.remainingCargoWeightByLink, label)
            .toEqual(control.remainingCargoWeightByLink);
          const remainingCargoWeightByLink = new Map(actual.remainingCargoWeightByLink);
          corrupt(remainingCargoWeightByLink);
          expect(remainingCargoWeightByLink, label).not.toEqual(actual.remainingCargoWeightByLink);
          return { ...actual, remainingCargoWeightByLink };
        });
      try {
        expect(() => executePreparedSameCurrencyTradePlan(world, input), label)
          .toThrow(/committed cargo capacity does not match frozen dispatch/);
        expect(spy, label).toHaveBeenCalledTimes(1);
        expect({ world, input }, label).toEqual(before);
      } finally {
        spy.mockRestore();
      }
      expect(executePreparedSameCurrencyTradePlan(world, input), label).toEqual(control);
    }
  });

  it("charges two same-link lots at canonical non-unit weight and refuses a forged late capacity receipt atomically", () => {
    const f = fixture();
    const other = [...f.world.transportLinks.keys()].find(id => id !== f.link.linkId);
    if (!other) throw new Error("another link is required for weighted capacity control");
    const link = f.world.transportLinks.get(f.link.linkId)!;
    const good = f.world.definitionRegistry.goods[GOOD]!;
    const weight = 2.5;
    const world: WorldState = {
      ...f.world,
      definitionRegistry: {
        ...f.world.definitionRegistry,
        goods: { ...f.world.definitionRegistry.goods, [GOOD]: { ...good, cargoWeightPerUnit: weight } },
      },
      transportLinks: new Map(f.world.transportLinks).set(f.link.linkId, {
        ...link, seed: { ...link.seed, routinePhysicalLossRate: 0.25 },
      }),
    };
    const planId = "plan:87:trade";
    const actors = f.input.planInput.actorsByTradePlanId.get(planId)!;
    const firstBuyer = { ...f.buyerIntent, desiredQuantity: 1 };
    const secondBuyer: MarketIntent = {
      ...firstBuyer, id: createMarketIntentId("mi:87:buy-second"),
      sourcePlanId: "plan:87:buy-second",
    };
    const input: Phase7SameCurrencyExecutionInput = {
      ...f.input,
      planInput: {
        ...f.input.planInput,
        opportunities: f.input.planInput.opportunities.map(quote => ({
          ...quote, cargoWeightPerUnit: weight,
        })),
        actorsByTradePlanId: new Map([[planId, {
          ...actors,
          buyers: [firstBuyer, secondBuyer].map(intent => ({
            intent, residualQuantity: 1, remainingBuyerSpend: 20,
          })),
        }]]),
      },
      phase8MainIntents: [f.sellerIntent, firstBuyer, secondBuyer],
      remainingCargoWeightByLink: new Map([[f.link.linkId, 5], [other, 17]]),
    };
    const before = structuredClone({ world, input });
    const control = executePreparedSameCurrencyTradePlan(world, input);
    expect(control.prepared.actorMatches.lots.map(lot => lot.quantity)).toEqual([1, 1]);
    expect(control.committedLots.map(lot => lot.dispatchedQuantity)).toEqual([1, 1]);
    expect(control.world.shipments?.size).toBe(2);
    expect([...control.world.shipments!.values()].map(shipment => shipment.quantity))
      .toEqual([0.75, 0.75]);
    expect(control.remainingCargoWeightByLink).toEqual(new Map([[f.link.linkId, 0], [other, 17]]));
    expect(readActorWallet(control.world, f.buyer).get(f.dest.settlementCurrencyId)).toBe(92);
    expect(readMarketActorInventory(control.world, f.seller, "GENERAL").get(GOOD)).toBe(8);
    expect({ world, input }).toEqual(before);

    const realDispatch = sameCurrencyDispatch.settleSameCurrencyTradeDispatch;
    for (const [label, forged] of [
      ["restore opening capacity", 5],
      ["forget first lot", 2.5],
      ["charge second lot by surviving cargo", 0.625],
    ] as const) {
      let calls = 0;
      const spy = vi.spyOn(sameCurrencyDispatch, "settleSameCurrencyTradeDispatch")
        .mockImplementation((opening, request) => {
          calls++;
          expect(request.remainingCargoWeightByLink.get(f.link.linkId), label)
            .toBe(calls === 1 ? 5 : 2.5);
          const actual = realDispatch(opening, request);
          expect(actual.remainingCargoWeightByLink.get(f.link.linkId), label)
            .toBe(calls === 1 ? 2.5 : 0);
          if (calls === 1) return actual;
          expect(opening.shipments?.size, label).toBe(1);
          expect(actual.world.shipments?.size, label).toBe(2);
          expect(actual.transactions, label).toEqual(control.transactions);
          return {
            ...actual, remainingCargoWeightByLink:
              new Map(actual.remainingCargoWeightByLink).set(f.link.linkId, forged),
          };
        });
      try {
        expect(() => executePreparedSameCurrencyTradePlan(world, input), label)
          .toThrow(/committed cargo capacity does not match frozen dispatch/);
        expect(spy, label).toHaveBeenCalledTimes(2);
        expect({ world, input }, label).toEqual(before);
      } finally {
        spy.mockRestore();
      }
      expect(executePreparedSameCurrencyTradePlan(world, input), label).toEqual(control);
    }
  });

  it("authenticates persistent paid shipment metadata even with the original journal", () => {
    const f = fixture();
    const before = structuredClone({ world: f.world, input: f.input });
    const realDispatch = sameCurrencyDispatch.settleSameCurrencyTradeDispatch;
    type Shipment = import("./tradeShipmentState").TradeShipmentState;
    const control = executePreparedSameCurrencyTradePlan(f.world, f.input);
    const id = control.committedLots[0]!.shipmentId as ShipmentId;
    const paid = control.world.shipments!.get(id)!;
    expect(paid).toMatchObject({
      id, goodId: GOOD, quantity: 2, status: "IN_TRANSIT",
      originRegionId: f.sellerIntent.regionId,
      destinationRegionId: f.buyerIntent.regionId,
      transportLinkId: f.link.linkId, routeLinkIds: [f.link.linkId],
      departureTick: f.input.tick, arrivalTick: f.input.tick + f.link.travelTicks!,
      travelTicksAtDispatch: f.link.travelTicks,
      invoiceCurrencyId: f.dest.settlementCurrencyId,
      buyerPaymentCurrencyId: f.dest.settlementCurrencyId,
      sellerNetUnitPrice: 3, buyerGoodsPaymentAmount: 6,
      transportFeeAmount: 1, tariffAmount: 0.5, consumptionTaxAmount: 0.5,
    });
    expect(paid.fxSettlementId).toBeUndefined();
    const otherCurrency = [...f.world.currencies.keys()].find(currency =>
      currency !== paid.invoiceCurrencyId);
    if (!otherCurrency) throw new Error("second currency required");
    const cases: ReadonlyArray<readonly [string, Partial<Shipment>]> = [
      ["registry identity", { id: "sh:forged" as ShipmentId }],
      ["different good", { goodId: "good:forged" as GoodId }],
      ["origin", { originRegionId: paid.destinationRegionId }],
      ["destination", { destinationRegionId: paid.originRegionId }],
      ["directed link", { transportLinkId: "link:forged" as TransportLinkId }],
      ["route", { routeLinkIds: [] }],
      ["departure", { departureTick: paid.departureTick + 1 }],
      ["arrival", { arrivalTick: paid.arrivalTick + 1 }],
      ["consistent but forged duration", {
        arrivalTick: paid.arrivalTick + 1,
        travelTicksAtDispatch: paid.travelTicksAtDispatch! + 1,
      }],
      ["invoice currency", { invoiceCurrencyId: otherCurrency }],
      ["payment currency", { buyerPaymentCurrencyId: otherCurrency }],
      ["unit price", { sellerNetUnitPrice: 4 }],
      ["goods payment", { buyerGoodsPaymentAmount: 7 }],
      ["transport fee", { transportFeeAmount: 2 }],
      ["tariff", { tariffAmount: 1 }],
      ["consumption tax", { consumptionTaxAmount: 1 }],
      ["unexpected FX", { fxSettlementId: "fxs:forged" }],
    ];
    for (const [label, patch] of cases) {
      const spy = vi.spyOn(sameCurrencyDispatch, "settleSameCurrencyTradeDispatch")
        .mockImplementation((world, request) => {
          const actual = realDispatch(world, request);
          const original = actual.world.shipments!.get(id)!;
          const forged = { ...original, ...patch };
          expect(forged, label).not.toEqual(original);
          expect(actual.transactions, label).toEqual(control.transactions);
          return {
            ...actual,
            world: { ...actual.world, shipments: new Map(actual.world.shipments).set(id, forged) },
          };
        });
      try {
        expect(() => executePreparedSameCurrencyTradePlan(f.world, f.input), label)
          .toThrow(/persistent paid shipment does not match frozen dispatch/);
        expect(spy, label).toHaveBeenCalledTimes(1);
        expect({ world: f.world, input: f.input }, label).toEqual(before);
      } finally {
        spy.mockRestore();
      }
      expect(executePreparedSameCurrencyTradePlan(f.world, f.input), label).toEqual(control);
    }
  });

  it("refuses a published journal inconsistent with the authenticated dispatch rows", () => {
    const f = fixture();
    const before = structuredClone({ world: f.world, input: f.input });
    const realDispatch = sameCurrencyDispatch.settleSameCurrencyTradeDispatch;
    type Rows = ReturnType<typeof realDispatch>["transactions"];
    const control = executePreparedSameCurrencyTradePlan(f.world, f.input);
    expect(control.transactions).toHaveLength(5);
    expect(control.committedLots[0]?.buyerDebitAmountsDest).toEqual([6, 1, 0.5, 0.5]);
    const cases: ReadonlyArray<readonly [string, (rows: Rows) => Rows]> = [
      ["changed published fee", rows => rows.map(row => row.type === "TRANSPORT_FEE"
        ? { ...row, amount: 2, moneyAmount: 2 } : row)],
      ["missing published fee", rows => rows.filter(row => row.type !== "TRANSPORT_FEE")],
      ["duplicate published fee", rows => rows.flatMap(row => row.type === "TRANSPORT_FEE"
        ? [row, row] : [row])],
      ["reordered published rows", rows => [...rows].reverse()],
    ];
    for (const [label, corrupt] of cases) {
      const spy = vi.spyOn(sameCurrencyDispatch, "settleSameCurrencyTradeDispatch")
        .mockImplementation((world, request) => {
          const actual = realDispatch(world, request);
          expect(actual.newTransactions, label).toEqual(control.transactions);
          const transactions = corrupt(actual.transactions);
          expect(transactions, label).not.toEqual(actual.transactions);
          return { ...actual, transactions };
        });
      try {
        expect(() => executePreparedSameCurrencyTradePlan(f.world, f.input), label)
          .toThrow(/committed journal is not the exact prior prefix plus new dispatch rows/);
        expect(spy, label).toHaveBeenCalledTimes(1);
        expect({ world: f.world, input: f.input }, label).toEqual(before);
      } finally {
        spy.mockRestore();
      }
      expect(executePreparedSameCurrencyTradePlan(f.world, f.input), label).toEqual(control);
    }
  });

  it("preserves nonempty committed journal prefix across a second dispatch", () => {
    const f = fixture();
    const previousPlan = "plan:87:previous-trade";
    const originalPlan = "plan:87:trade";
    const previous = executePreparedSameCurrencyTradePlan(f.world, {
      ...f.input,
      planInput: {
        ...f.input.planInput,
        opportunities: f.input.planInput.opportunities.map(quote => ({
          ...quote, planId: previousPlan,
        })),
        actorsByTradePlanId: new Map([[previousPlan,
          f.input.planInput.actorsByTradePlanId.get(originalPlan)!]]),
      },
      termsByTradePlanId: new Map([[previousPlan,
        f.input.termsByTradePlanId.get(originalPlan)!]]),
    });
    const input: Phase7SameCurrencyExecutionInput = {
      ...f.input,
      planInput: {
        ...f.input.planInput,
        actorBudgets: {
          ...f.input.planInput.actorBudgets,
          buyerCashByActorCurrency: new Map([
            [phase7BuyerActorCashKey(f.buyer, f.dest.settlementCurrencyId), 92],
          ]),
        },
      },
      priorTransactions: previous.transactions,
      remainingCargoWeightByLink: previous.remainingCargoWeightByLink,
      phase8MainIntents: previous.phase8MainIntents,
    };
    const world = previous.world;
    const before = structuredClone({ world, input });
    const prefix = input.priorTransactions;
    const n = prefix.length;
    expect(n).toBe(5);
    const control = executePreparedSameCurrencyTradePlan(world, input);
    expect(control.world.shipments?.size).toBe(2);
    expect(control.committedLots).toHaveLength(1);
    expect(control.transactions).toHaveLength(n + 5);
    expect(control.committedLots[0]?.buyerDebitAmountsDest).toEqual([6, 1, 0.5, 0.5]);
    expect(control.remainingCargoWeightByLink.get(f.link.linkId)).toBe(46);
    expect(control.phase8MainIntents).toContainEqual({
      ...f.buyerIntent, desiredQuantity: 1, maxSpend: 4,
    });
    prefix.forEach((row, i) => expect(control.transactions[i]).toBe(row));

    const realDispatch = sameCurrencyDispatch.settleSameCurrencyTradeDispatch;
    type Rows = ReturnType<typeof realDispatch>["transactions"];
    const cases: ReadonlyArray<readonly [string, (rows: Rows) => Rows]> = [
      ["changed prior fee", rows => rows.map((row, i) =>
        i < n && row.type === "TRANSPORT_FEE"
          ? { ...row, amount: 2, moneyAmount: 2 } : row)],
      ["cloned prior row", rows => rows.map((row, i) => i === 0 ? { ...row } : row)],
      ["reordered prior rows", rows => [rows[1]!, rows[0]!, ...rows.slice(2)]],
      ["duplicated prior row", rows => [rows[0]!, rows[0]!, ...rows.slice(2)]],
    ];
    for (const [label, corrupt] of cases) {
      const spy = vi.spyOn(sameCurrencyDispatch, "settleSameCurrencyTradeDispatch")
        .mockImplementation((opening, request) => {
          const actual = realDispatch(opening, request);
          const transactions = corrupt(actual.transactions);
          expect(transactions, label).toHaveLength(actual.transactions.length);
          expect(transactions.slice(n), label).toEqual(actual.newTransactions);
          actual.newTransactions.forEach((row, i) =>
            expect(transactions[n + i], label).toBe(row));
          return { ...actual, transactions };
        });
      try {
        expect(() => executePreparedSameCurrencyTradePlan(world, input), label)
          .toThrow(/committed journal is not the exact prior prefix plus new dispatch rows/);
        expect(spy, label).toHaveBeenCalledTimes(1);
        expect({ world, input }, label).toEqual(before);
      } finally {
        spy.mockRestore();
      }
      expect(executePreparedSameCurrencyTradePlan(world, input), label).toEqual(control);
    }
    expect({ world, input }).toEqual(before);
  });

  it("accepts omitted zero optional payments without inventing named debits", () => {
    const f = fixture();
    const input: Phase7SameCurrencyExecutionInput = {
      ...f.input,
      planInput: {
        ...f.input.planInput,
        opportunities: f.input.planInput.opportunities.map(quote => ({
          ...quote, landedGrossUnitCostDest: 3.25, estimatedTransportUnitCostDest: 0,
        })),
      },
      termsByTradePlanId: new Map([["plan:87:trade", {
        sellerNetUnitPrice: 3, transportFeePerUnitDest: 0,
        tariffPerUnitDest: 0.25, consumptionTaxPerUnitDest: 0,
      }]]),
    };
    const before = structuredClone({ world: f.world, input });
    const result = executePreparedSameCurrencyTradePlan(f.world, input);
    expect(result.committedLots[0]).toMatchObject({
      dispatchedQuantity: 2, buyerTotalDebitDest: 6.5,
      buyerDebitAmountsDest: [6, 0.5],
    });
    expect(result.transactions.map(tx => tx.type)).toEqual([
      "TRADE_GOODS_SALE", "IMPORT_TARIFF", "SHIPMENT_DISPATCH",
    ]);
    expect(result.phase8MainIntents).toContainEqual({
      ...f.buyerIntent, desiredQuantity: 3, maxSpend: 13.5,
    });
    expect({ world: f.world, input }).toEqual(before);
    expect(executePreparedSameCurrencyTradePlan(f.world, input)).toEqual(result);
  });

  it("does not spend or consume MAIN intents when no eligible candidate is selected", () => {
    const f = fixture();
    const empty = executePreparedSameCurrencyTradePlan(f.world, {
      ...f.input,
      planInput: { ...f.input.planInput, opportunities: [] },
    });
    expect(empty.committedLots).toEqual([]);
    expect(empty.transactions).toEqual([]);
    expect(empty.world).toBe(f.world);
    expect(empty.phase8MainIntents).toEqual(
      [f.sellerIntent, f.buyerIntent].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  });
});
