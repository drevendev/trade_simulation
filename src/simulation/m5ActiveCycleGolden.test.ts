/**
 * #676 / REQ-ACCEPTANCE-006: active production/consumption/trade replay.
 * Unlike the passive 600-tick fixture, these scenarios opt in to the
 * canonical M4 labor, physical production and household realization owners.
 * No synthetic orders, stock replenishment or wage forecasts during the run.
 */
import { describe, expect, it, vi } from "vitest";
import * as actualQuotation from "./phase7ActualLotQuote";
import * as aggregateReplay from "./phase7AggregateReservation";
import { createM5PreviewScenario, M5_PREVIEW_TICK } from "../diagnostics/m5PreviewScenario";
import type { NeedCategoryDefinition } from "../config/definitionPack";
import type { CurrencyId, GoodId, TransportLinkId } from "../domain/id";
import { executeM5AutonomousRegionalTradeTick } from "./m5AutonomousRegionalTradeTick";
import type { EconomicTransaction, PhaseHandler, TickContext } from "./tickOrchestrator";
import type { PhaseWorldTransitionObserver } from "./statefulTickOrchestrator";
import type { TradeShipmentState } from "./tradeShipmentState";
import { reconcileDelayedDispatch } from "./m5DelayedDispatchOracle";
import { captureMainEnvelopes, reconcileMainEnvelopes, assertMainAllocations } from "./m5MainEnvelopeOracle";
import { rejectOverdrawOnSharedSeller } from "./m5MainOverlapOracle";
import { rejectOverdrawOnSharedBuyer } from "./m5MainBuyerOverlapOracle";
import { reconcileGrossRouteCapacity, rejectCapacityHiddenByLoss } from "./m5GrossRouteCapacityOracle";
import { actorRefKey, type ActorRef } from "../domain/genesisLedger";
import { buildInitialWorld, type WorldState } from "./worldState";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { createDefaultSimulationConfig } from "../config/simulationConfig";

const IRON = "good:iron" as GoodId;
const WOOD = "good:wood" as GoodId;
const SHORT_WINDOW = 12;
const LONG_WINDOW = 600;
const phase1: PhaseHandler = (world, context) => context.phase === 1 ? {
  ...context,
  effectiveJurisdictionByRegion: new Map([...world.regions].map(
    ([id, region]) => [id, region.controllerStateId] as const,
  )),
} : context;

function add<K>(totals: Map<K, number>, key: K, delta: number): void {
  expect(Number.isFinite(delta)).toBe(true);
  totals.set(key, (totals.get(key) ?? 0) + delta);
}

function readStocks<K>(stocks: Iterable<ReadonlyMap<K, number>>): Map<K, number> {
  const totals = new Map<K, number>();
  for (const stock of stocks) for (const [key, quantity] of stock) {
    expect(quantity, "nonnegative stock " + String(key)).toBeGreaterThanOrEqual(0);
    add(totals, key, quantity);
  }
  return totals;
}

function goods(world: WorldState): Map<GoodId, number> {
  const totals = readStocks([
    ...[...world.productionUnits.values()].flatMap(unit =>
      [unit.inputInventory, unit.outputInventory, unit.investmentInventory]),
    ...[...world.states.values()].map(state => state.publicInventory),
    ...[...world.cohorts.values()].map(cohort => cohort.householdInventory),
  ]);
  for (const cargo of world.shipments?.values() ?? []) {
    expect(cargo.quantity).toBeGreaterThanOrEqual(0);
    add(totals, cargo.goodId, cargo.quantity);
  }
  return totals;
}

function cash(world: WorldState): Map<CurrencyId, number> {
  return readStocks([
    ...[...world.productionUnits.values()].map(unit => unit.wallet),
    ...[...world.states.values()].map(state => state.treasury),
    ...[...world.clans.values()].map(clan => clan.treasury),
    ...[...world.cohorts.values()].map(cohort => cohort.wallet),
    ...[...world.monetaryAuthorities.values()].flatMap(authority =>
      [...authority.fxPools.values()].map(pool => pool.cash)),
  ]);
}

function reconcile<K>(expected: ReadonlyMap<K, number>, actual: ReadonlyMap<K, number>,
  label: string): void {
  for (const key of new Set([...expected.keys(), ...actual.keys()])) {
    expect(actual.get(key) ?? 0, label + " " + String(key))
      .toBeCloseTo(expected.get(key) ?? 0, 6);
  }
}

/** Reverse both registries and nested economic stores without changing values. */
function reversedRegistries(world: WorldState): WorldState {
  const rev = <K, V>(map: ReadonlyMap<K, V>): Map<K, V> => new Map([...map].reverse());
  return {
    ...world,
    regions: new Map([...world.regions].reverse().map(([id, region]) =>
      [id, { ...region, resourceDeposits: rev(region.resourceDeposits) }] as const)),
    states: new Map([...world.states].reverse().map(([id, state]) =>
      [id, { ...state, treasury: rev(state.treasury),
        publicInventory: rev(state.publicInventory) }] as const)),
    currencies: rev(world.currencies),
    monetaryAuthorities: new Map([...world.monetaryAuthorities].reverse().map(([id, authority]) =>
      [id, { ...authority, fxPools: new Map([...authority.fxPools].reverse().map(([poolId, pool]) =>
        [poolId, { ...pool, cash: rev(pool.cash) }] as const)) }] as const)),
    clans: new Map([...world.clans].reverse().map(([id, clan]) =>
      [id, { ...clan, treasury: rev(clan.treasury) }] as const)),
    cohorts: new Map([...world.cohorts].reverse().map(([id, cohort]) =>
      [id, { ...cohort, wallet: rev(cohort.wallet),
        householdInventory: rev(cohort.householdInventory) }] as const)),
    productionUnits: new Map([...world.productionUnits].reverse().map(([id, unit]) =>
      [id, { ...unit, wallet: rev(unit.wallet),
        inputInventory: rev(unit.inputInventory),
        outputInventory: rev(unit.outputInventory),
        investmentInventory: rev(unit.investmentInventory) }] as const)),
    markets: new Map([...world.markets].reverse().map(([id, market]) =>
      [id, { ...market, priceByGood: rev(market.priceByGood),
        expectationsByGood: rev(market.expectationsByGood) }] as const)),
    transportLinks: rev(world.transportLinks),
    ...(world.shipments ? { shipments: rev(world.shipments) } : {}),
    ...(world.outgoingTransportLinkIdsByRegion
      ? { outgoingTransportLinkIdsByRegion: rev(world.outgoingTransportLinkIdsByRegion) } : {}),
  };
}

/** Individual Phase-7 cash accounts, not just total currency stock. */
function cashByOwner(world: WorldState): Map<string, number> {
  const balances = new Map<string, number>();
  const record = (owner: string, wallet: ReadonlyMap<CurrencyId, number>) => {
    for (const [currency, amount] of wallet) {
      add(balances, JSON.stringify([owner, currency]), amount);
    }
  };
  for (const [id, unit] of world.productionUnits) record("PU:" + id, unit.wallet);
  for (const [id, cohort] of world.cohorts) record("COHORT:" + id, cohort.wallet);
  for (const [id, state] of world.states) record("STATE:" + id, state.treasury);
  for (const [id, clan] of world.clans) record("CLAN:" + id, clan.treasury);
  for (const [id, authority] of world.monetaryAuthorities) {
    for (const [pair, pool] of authority.fxPools) record("POOL:" + id + ":" + pair, pool.cash);
  }
  return balances;
}

/** Match every paid cargo to its own receipts and independently post the
 * monetary legs against actual Phase-7 opening/closing owner balances.
 * The FX sale is a nonposting invoice; counting it again is incorrect. */
function reconcilePaidBundles(
  before: WorldState, after: WorldState, cargos: readonly TradeShipmentState[],
  journal: readonly EconomicTransaction[], lossRate: number,
  jurisdiction: TickContext["effectiveJurisdictionByRegion"],
): void {
  const phase7 = journal.filter(tx => tx.phase === 7);
  const expected = cashByOwner(before);
  const move = (source: string, destination: string, currency: CurrencyId, amount: number) => {
    expect(amount).toBeGreaterThan(0);
    add(expected, JSON.stringify([source, currency]), -amount);
    add(expected, JSON.stringify([destination, currency]), amount);
  };
  const used = new Set<string>();
  const settlementIds = new Set<string>();
  const actor = (value: ActorRef | undefined) => {
    expect(value).toBeDefined();
    return actorRefKey(value!);
  };
  const count = (kind: string) => phase7.filter(tx => tx.type === kind).length;
  for (const kind of ["SHIPMENT_DISPATCH", "TRADE_GOODS_SALE", "FX_INPUT", "FX_OUTPUT"]) {
    expect(count(kind), kind).toBe(cargos.length);
  }
  for (const cargo of cargos) {
    const bundle = "tb:" + cargo.id.slice(3);
    expect(used.has(bundle)).toBe(false);
    used.add(bundle);
    expect(cargo.fxSettlementId).toBeDefined();
    expect(settlementIds.has(cargo.fxSettlementId!)).toBe(false);
    settlementIds.add(cargo.fxSettlementId!);
    const receipts = phase7.filter(tx => tx.bundleId === bundle);
    const one = (kind: string) => {
      const matches = receipts.filter(tx => tx.type === kind);
      expect(matches, bundle + " " + kind).toHaveLength(1);
      return matches[0]!;
    };
    const sale = one("TRADE_GOODS_SALE");
    const dispatch = one("SHIPMENT_DISPATCH");
    const input = one("FX_INPUT");
    const output = one("FX_OUTPUT");
    expect(cargo.beneficialOwner).toEqual(cargo.buyer);
    expect(sale.source).toEqual(cargo.buyer);
    expect(sale.destination).toEqual(cargo.seller);
    expect(dispatch.source).toEqual(cargo.seller);
    expect(dispatch.destination).toEqual(cargo.beneficialOwner);
    for (const receipt of [sale, dispatch]) {
      expect(receipt.goodId).toBe(cargo.goodId);
      expect(receipt.sourceRegionId).toBe(cargo.originRegionId);
      expect(receipt.destinationRegionId).toBe(cargo.destinationRegionId);
    }
    expect(sale.quantity).toBeGreaterThan(0);
    expect(dispatch.quantity).toBe(cargo.quantity);
    expect(cargo.quantity).toBeCloseTo(sale.quantity! * (1 - lossRate), 8);
    if (lossRate > 0) {
      const loss = one("GOODS_TRANSPORT_LOSS");
      expect(loss.source).toEqual(cargo.beneficialOwner);
      expect(loss.goodId).toBe(cargo.goodId);
      expect(loss.quantity).toBeCloseTo(sale.quantity! * lossRate, 8);
    } else {
      expect(receipts.filter(tx => tx.type === "GOODS_TRANSPORT_LOSS")).toHaveLength(0);
    }
    for (const leg of [sale, input, output]) {
      expect(leg.fxSettlementId).toBe(cargo.fxSettlementId);
    }
    expect(input.source).toEqual(cargo.buyer);
    expect(output.destination).toEqual(cargo.seller);
    expect(input.currencyId).toBe(cargo.buyerPaymentCurrencyId);
    expect(output.currencyId).toBe(cargo.invoiceCurrencyId);
    expect(sale.currencyId).toBe(cargo.invoiceCurrencyId);
    expect(input.moneyAmount).toBeCloseTo(cargo.buyerGoodsPaymentAmount, 8);
    expect(output.moneyAmount).toBeCloseTo(sale.moneyAmount!, 8);
    expect(sale.moneyAmount).toBeCloseTo(cargo.sellerNetUnitPrice * sale.quantity!, 8);

    const pools = [...before.monetaryAuthorities].flatMap(([id, authority]) =>
      [...authority.fxPools].filter(([, pool]) =>
        (pool.baseCurrencyId === cargo.invoiceCurrencyId &&
          pool.quoteCurrencyId === cargo.buyerPaymentCurrencyId) ||
        (pool.quoteCurrencyId === cargo.invoiceCurrencyId &&
          pool.baseCurrencyId === cargo.buyerPaymentCurrencyId),
      ).map(([pair]) => "POOL:" + id + ":" + pair));
    expect(pools).toHaveLength(1);
    move(actor(cargo.buyer), pools[0]!, cargo.buyerPaymentCurrencyId, input.moneyAmount!);
    move(pools[0]!, actor(cargo.seller), cargo.invoiceCurrencyId, output.moneyAmount!);
    for (const [kind, amount] of [
      ["TRANSPORT_FEE", cargo.transportFeeAmount],
      ["IMPORT_TARIFF", cargo.tariffAmount],
      ["CONSUMPTION_TAX", cargo.consumptionTaxAmount],
    ] as const) {
      if (amount === 0) {
        expect(receipts.filter(tx => tx.type === kind)).toHaveLength(0);
      } else {
        const fee = one(kind);
        expect(fee.source).toEqual(cargo.buyer);
        expect(fee.currencyId).toBe(cargo.buyerPaymentCurrencyId);
        expect(fee.moneyAmount).toBeCloseTo(amount, 8);
        // Entitlement comes from the directed link or the activated jurisdiction,
        // never from the receipt whose correctness is being tested.
        const link = before.transportLinks.get(cargo.transportLinkId);
        expect(link).toBeDefined();
        const destination = before.regions.get(cargo.destinationRegionId);
        expect(destination).toBeDefined();
        const controller = jurisdiction?.get(cargo.destinationRegionId);
        expect(controller).toBe(destination!.controllerStateId);
        const recipient: ActorRef | null | undefined = kind === "TRANSPORT_FEE"
          ? link!.feeReceiver
          : controller == null ? null : { type: "STATE", stateId: controller };
        expect(recipient, kind + " policy recipient").toBeTruthy();
        expect(fee.destination, kind + " policy recipient").toEqual(recipient);
        move(actor(cargo.buyer), actor(recipient!), cargo.buyerPaymentCurrencyId, amount);
      }
    }
  }
  // No orphan monetary or physical-loss receipts may hide outside paid bundles.
  for (const tx of phase7) {
    if (tx.moneyAmount !== undefined || tx.type === "GOODS_TRANSPORT_LOSS") {
      expect(used.has(tx.bundleId ?? ""), tx.type).toBe(true);
    }
  }
  expect(count("GOODS_TRANSPORT_LOSS")).toBe(lossRate > 0 ? cargos.length : 0);
  reconcile(expected, cashByOwner(after), "phase-7 owner cash");
}

/** Project physical inventory by owner and bucket, excluding in-transit stock. */
function goodsByOwnerBucket(world: WorldState): Map<string, number> {
  const totals = new Map<string, number>();
  const record = (owner: ActorRef, bucket: string, stock: ReadonlyMap<GoodId, number>) => {
    for (const [good, quantity] of stock) {
      expect(quantity).toBeGreaterThanOrEqual(0);
      add(totals, JSON.stringify([actorRefKey(owner), bucket, good]), quantity);
    }
  };
  for (const [id, unit] of world.productionUnits) {
    const owner: ActorRef = { type: "PRODUCTION_UNIT", productionUnitId: id };
    record(owner, "INPUT", unit.inputInventory);
    record(owner, "OUTPUT", unit.outputInventory);
    record(owner, "INVESTMENT", unit.investmentInventory);
  }
  for (const [id, cohort] of world.cohorts) {
    record({ type: "COHORT", cohortId: id }, "GENERAL", cohort.householdInventory);
  }
  for (const [id, state] of world.states) {
    record({ type: "STATE", stateId: id }, "GENERAL", state.publicInventory);
  }
  return totals;
}

/** The opening cargo, not the delivery receipt, owns the expected recipient,
 * stock bucket, quantity and due tick. This fixture has no other Phase-1
 * stock or cash effects. Future cargo must survive unchanged. */
function reconcileArrivals(
  before: WorldState, after: WorldState, context: TickContext,
): readonly TradeShipmentState[] {
  const expected = goodsByOwnerBucket(before);
  const carried = new Map(before.shipments ?? []);
  const due = [...carried.values()].filter(cargo => cargo.arrivalTick === context.tick);
  const receipts = context.transactions.filter(tx =>
    tx.phase === 1 && tx.type === "SHIPMENT_DELIVERY");
  expect(receipts).toHaveLength(due.length);
  for (const cargo of due) {
    const matches = receipts.filter(tx => tx.bundleId === "tb:delivery:" + cargo.id);
    expect(matches).toHaveLength(1);
    const receipt = matches[0]!;
    expect(receipt.tick).toBe(context.tick);
    expect(receipt.destination, "frozen delivery recipient").toEqual(cargo.beneficialOwner);
    expect(receipt.goodId).toBe(cargo.goodId);
    expect(receipt.quantity).toBe(cargo.quantity);
    expect(receipt.sourceRegionId).toBe(cargo.originRegionId);
    expect(receipt.destinationRegionId).toBe(cargo.destinationRegionId);
    expect(receipt.moneyAmount).toBeUndefined();
    expect(receipt.currencyId).toBeUndefined();
    const key = JSON.stringify([
      actorRefKey(cargo.beneficialOwner), cargo.destinationInventoryBucket, cargo.goodId,
    ]);
    add(expected, key, cargo.quantity);
    carried.delete(cargo.id);
  }
  expect(after.shipments ?? new Map()).toEqual(carried);
  reconcile(expected, goodsByOwnerBucket(after), "phase-1 owner bucket");
  reconcile(cashByOwner(before), cashByOwner(after), "phase-1 owner cash");
  return due;
}

/** Add a disjoint real GAM/DEL route and exactly one issuer-owned pool.
 * The two corridors share the same tick and orchestrator, but no currency,
 * seller, buyer or reserve account. All fixture stock is set before the run. */
function independentPairFixture() {
  const { opening: base, options } = createM5PreviewScenario();
  const full = buildInitialWorld(
    baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 42,
  );
  const source = [...full.regions.values()].find(r => r.seed.key === "region:c4-trade")!;
  const target = [...full.regions.values()].find(r => r.seed.key === "region:d1-capital")!;
  expect(source).toBeDefined();
  expect(target).toBeDefined();
  const link = [...full.transportLinks.values()].find(l =>
    l.fromRegionId === source.regionId && l.toRegionId === target.regionId)!;
  expect(link).toBeDefined();
  const issuer = [...full.monetaryAuthorities.values()].find(a => a.seed.key === "authority:gamma")!;
  expect(issuer).toBeDefined();
  const pool = [...issuer.fxPools.entries()].find(([, p]) =>
    p.baseCurrencyId === source.settlementCurrencyId &&
    p.quoteCurrencyId === target.settlementCurrencyId)!;
  expect(pool).toBeDefined();
  const authorities = new Map(base.monetaryAuthorities);
  const previous = authorities.get(issuer.authorityId)!;
  expect(previous.fxPools.size).toBe(0);
  authorities.set(issuer.authorityId, { ...previous, fxPools: new Map([pool]) });

  const regions = new Map(base.regions);
  const markets = new Map(base.markets);
  const units = new Map(base.productionUnits);
  // Neither border region has native baseline production units. Reuse explicit
  // unused tools-craft templates from the same respective currency regions,
  // as the ALP/BET preview does, and relocate their region binding.
  for (const [region, templateRegionKey, iron, price] of [
    [source, "region:c2-craft", 500, 1],
    [target, "region:d5-industry", 2, 100],
  ] as const) {
    expect(regions.has(region.regionId)).toBe(false);
    regions.set(region.regionId, region);
    const market = [...full.markets.values()].find(m => m.seed.regionKey === region.seed.key)!;
    expect(market).toBeDefined();
    markets.set(market.marketId, { ...market, priceByGood: new Map(market.priceByGood).set(IRON, price) });
    for (const [index, status] of ["ACTIVE", "CLOSING"].entries()) {
      const templateKey = `unit:${templateRegionKey}-recipe:tools-craft-${index}`;
      const matches = [...full.productionUnits.values()].filter(u => u.seed.key === templateKey);
      expect(matches, templateKey).toHaveLength(1);
      const template = matches[0]!;
      expect(template.seed.regionKey).toBe(templateRegionKey);
      expect(template.seed.recipeId).toBe("recipe:tools-craft");
      expect(template.wallet.has(region.settlementCurrencyId)).toBe(true);
      expect(units.has(template.productionUnitId)).toBe(false);
      units.set(template.productionUnitId, {
        ...template, seed: { ...template.seed, regionKey: region.seed.key },
        status: status === "ACTIVE" ? "ACTIVE" : "CLOSING",
        installedCapital: status === "ACTIVE" ? 5 : 0,
        wallet: new Map([[region.settlementCurrencyId, status === "ACTIVE" ? 1_000_000 : 5]]),
        inputInventory: status === "ACTIVE" ? new Map() : new Map([[IRON, iron]]),
        outputInventory: new Map(), investmentInventory: new Map(),
      });
    }
  }
  const links = new Map(base.transportLinks).set(link.linkId, link);
  const outgoing = new Map([...links.values()].map(l => [l.fromRegionId, [l.linkId]] as const));
  return {
    opening: { ...base, regions, markets, productionUnits: units, monetaryAuthorities: authorities,
      transportLinks: links, outgoingTransportLinkIdsByRegion: outgoing },
    options: { ...options,
      infrastructureFactors: new Map([...links.keys()].map(id => [id, 1] as const)),
      phase1TradeLawProvider: ((query) =>
        links.has(query.linkId) && query.goodId === IRON ? null : undefined
      ) as typeof options.phase1TradeLawProvider,
    },
  };
}

function activeFixture(lossRate: number, competingRoutes = false, independentPairs = false) {
  const { opening: base, options } = independentPairs
    ? independentPairFixture() : createM5PreviewScenario();
  const recipe = base.definitionRegistry.recipes["recipe:tools-craft"]!;
  const workers = [...base.regions.values()].map(region => {
    const worker = [...base.cohorts.values()].find(cohort =>
      cohort.seed.regionKey === region.seed.key && cohort.seed.ageBand === "WORKING")!;
    expect(worker).toBeDefined();
    return {
      ...worker,
      seed: { ...worker.seed, laborCategory: recipe.laborCategory,
        population: 1000, healthIndex: 1, employmentRateEma: 1 },
      wallet: new Map([[region.settlementCurrencyId, 0]]),
      householdInventory: new Map<GoodId, number>(),
    };
  });
  const need = (id: string, goodId: GoodId, priority: number, target: number):
    NeedCategoryDefinition => ({
      id, perCapitaTarget: target, priority,
      substitutionGoods: [{ goodId, basePreference: 1, qualityFactor: 1 }],
      priceSensitivity: 1, inventoryCarryoverTicks: 0,
    });
  let opening: WorldState = {
    ...base,
    transportLinks: new Map([...base.transportLinks].map(([id, link]) => [
      id, {
        ...link,
        seed: { ...link.seed, routinePhysicalLossRate: lossRate },
        // Use a distinct configured transport owner so a destination-treasury
        // fallback cannot accidentally pass the transport entitlement check.
        feeReceiver: { type: "STATE" as const,
          stateId: base.regions.get(link.fromRegionId)!.controllerStateId! },
      },
    ] as const)),
    productionUnits: new Map([...base.productionUnits].map(([id, unit]) => [
      id, unit.status === "ACTIVE" ? {
        ...unit, inputInventory: new Map(unit.inputInventory).set(WOOD, 1000),
      } : unit,
    ] as const)),
    cohorts: new Map(workers.map(worker => [worker.cohortId, worker] as const)),
    simulationConfig: { ...base.simulationConfig,
      population: { ...base.simulationConfig.population,
        minHouseholdCashPerCapita: 0, liquidityFloorShare: 0 } },
    definitionRegistry: { ...base.definitionRegistry, needCategories: {
      ESSENTIAL_FOOD: need("ESSENTIAL_FOOD", "good:grain" as GoodId, 4, 0),
      BASIC_GOODS: need("BASIC_GOODS", IRON, 3, 0.01),
      SERVICES: need("SERVICES", "good:tools" as GoodId, 2, 0),
      COMFORT: need("COMFORT", "good:cloth" as GoodId, 1, 0),
    } },
  };
  let tradeOptions = options;
  if (competingRoutes) {
    // Two explicitly configured parallel direct links share the same residual
    // sellers, buyers and FX pool. The cheap link alone cannot fill demand.
    const primary = [...opening.transportLinks.values()][0]!;
    const alternateId = "tl:999" as TransportLinkId; // isolated fixture identity
    expect(opening.transportLinks.has(alternateId)).toBe(false);
    const alternate = {
      ...primary, linkId: alternateId,
      seed: { ...primary.seed, key: primary.seed.key + ":alternate",
        baseTransportCost: primary.seed.baseTransportCost * 1.05 },
    };
    const links = new Map([
      [primary.linkId, { ...primary, seed: { ...primary.seed, baseCapacity: 1 } }],
      [alternateId, alternate],
    ]);
    opening = {
      ...opening, transportLinks: links,
      outgoingTransportLinkIdsByRegion: new Map([
        [primary.fromRegionId, [...links.keys()].sort()],
      ]),
    };
    tradeOptions = {
      ...options,
      infrastructureFactors: new Map([...links.keys()].map(id => [id, 1] as const)),
      phase1TradeLawProvider: query =>
        links.has(query.linkId) && query.goodId === IRON ? null : undefined,
    };
  }
  const { closeFxAtPhase11: _closePolicy, ...withoutClose } = tradeOptions;
  const tick = (world: WorldState, number: number, observer?: PhaseWorldTransitionObserver,
    captureFx = true) =>
    executeM5AutonomousRegionalTradeTick(world, number, phase1, (_phase, current) => current, {
      ...(captureFx ? tradeOptions : withoutClose),
      planHouseholdNeedsInPhase2: true,
      settleLaborAndProductionInPhase5: true,
      settleMainMarketInPhase8: true,
      realizeHouseholdConsumptionInPhase9: true,
    }, observer);
  return { opening, tick };
}

describe("M5 #676 active-cycle physical golden", () => {
  it("replays actual quotation retries in desired FX capture without changing settlement", () => {
    const { opening, tick } = activeFixture(0.25, true);
    const quote = vi.spyOn(actualQuotation, "quotePhase7ActualMatchedLots");
    const replay = vi.spyOn(aggregateReplay, "reservePhase7AggregateTradesWithAttempts");
    try {
      let world = opening;
      let witnessed = false;
      for (let offset = 0; offset < SHORT_WINDOW; offset++) {
        const number = M5_PREVIEW_TICK + offset;
        quote.mockClear();
        replay.mockClear();
        const withCapture = tick(world, number);
        const finite = quote.mock.results.find(r =>
          r.type === "return" && r.value.concreteQuantityCeilings.size > 0);
        if (finite !== undefined) {
          const evidence: ReturnType<typeof actualQuotation.quotePhase7ActualMatchedLots> = finite.value;
          for (const [id, cap] of evidence.concreteQuantityCeilings) {
            const original = evidence.preparedPlan.rankedCandidates.find(c => c.tradePlanId === id)!;
            expect(cap).toBeLessThan(original.maximumOwnQuantity);
          }
          const traced = replay.mock.results.find(r => r.type === "return");
          expect(traced).toBeDefined();
          const actualIds = new Set(evidence.preparedPlan.rankedCandidates.map(c => c.tradePlanId));
          expect(traced!.value.actualPlanOrder).toEqual(
            evidence.preparedPlan.aggregate.reservations.map(r => r.tradePlanId));
          expect(traced!.value.aggregate.reservations.filter(r => actualIds.has(r.tradePlanId)))
            .toEqual(evidence.preparedPlan.aggregate.reservations);

          const withoutCapture = tick(world, number, undefined, false);
          expect(withCapture.context.phase7CommittedLots).toEqual(withoutCapture.context.phase7CommittedLots);
          expect(withCapture.context.transactions.filter(tx => tx.phase === 7))
            .toEqual(withoutCapture.context.transactions.filter(tx => tx.phase === 7));
          expect(withCapture.world.shipments).toEqual(withoutCapture.world.shipments);

          // Corrupt only the replay evidence, not the actual quote or any cap
          // used by settlement. The exact regional comparison must refuse.
          const realQuote = evidence;
          quote.mockReturnValueOnce({ ...realQuote, concreteQuantityCeilings: new Map() });
          expect(() => tick(world, number)).toThrow(/Phase-7 actual attempt reservation mismatch/);
          witnessed = true;
          break;
        }
        world = withCapture.world;
      }
      expect(witnessed, "the native competing-route fixture must actually resize a quote").toBe(true);
    } finally {
      quote.mockRestore();
      replay.mockRestore();
    }
  });

  it.each([
    { lossRate: 0, competingRoutes: false, independentPairs: false, window: SHORT_WINDOW },
    { lossRate: 0.25, competingRoutes: false, independentPairs: false, window: SHORT_WINDOW },
    { lossRate: 0.25, competingRoutes: true, independentPairs: false, window: SHORT_WINDOW },
    { lossRate: 0.25, competingRoutes: false, independentPairs: true, window: SHORT_WINDOW },
    { lossRate: 0.25, competingRoutes: false, independentPairs: true, window: LONG_WINDOW },
  ])("reconciles active replay (loss=$lossRate, competing=$competingRoutes, independent=$independentPairs, ticks=$window)", ({ lossRate, competingRoutes, independentPairs, window }) => {
    const fixture = activeFixture(lossRate, competingRoutes, independentPairs);
    const { tick } = fixture;
    let opening = fixture.opening;
    if (window === LONG_WINDOW) {
      // Reproduce the original finite-stock fixture through the first late
      // tick. Record actual physical constraints, not a guessed root cause.
      let diagnosticWorld = opening;
      let lastActiveTick: number | null = null;
      for (let offset = 0; offset <= SHORT_WINDOW; offset++) {
        const number = M5_PREVIEW_TICK + offset;
        const result = tick(diagnosticWorld, number);
        const executions = result.context.productionExecutions!;
        const consumed = result.context.householdConsumptionExecutions!.reduce(
          (sum, item) => sum + (item.consumedByGood[IRON] ?? 0), 0);
        const sales = result.context.transactions.filter(tx =>
          tx.phase === 7 && tx.type === "TRADE_GOODS_SALE");
        if (executions.some(item => item.outputProducedQuantity > 0) ||
            consumed > 0 || sales.length > 0) lastActiveTick = number;
        if (offset === SHORT_WINDOW) {
          console.info("M5 original fixture boundary", JSON.stringify({
            tick: number, lastActiveTick, consumed, paidSales: sales.length,
            production: executions.map(item => ({
              unit: item.unitId, planned: item.plannedBatches,
              input: item.inputBoundBatches, labor: item.laborBoundBatches,
              capital: item.capitalBoundBatches, realized: item.realizedBatches,
              openingInputs: [...diagnosticWorld.productionUnits.get(item.unitId)!.inputInventory],
            })),
            pools: [...diagnosticWorld.monetaryAuthorities.values()].flatMap(authority =>
              [...authority.fxPools.values()].map(pool => ({
                pair: pool.pairId, cash: [...pool.cash],
              }))),
          }));
        }
        diagnosticWorld = result.world;
      }

      // Long-window stock endowment: one existing upstream workshop holds
      // inputs for the nominal capital throughput over the test horizon.
      // Other actors, both liquidation offers, routes, wallets and FX pools
      // remain untouched. This is an opening stock, never an in-run refill.
      const source = [...opening.productionUnits.values()].filter(unit =>
        unit.status === "ACTIVE" && unit.seed.regionKey === "region:a4-border");
      expect(source).toHaveLength(1);
      const unit = source[0]!;
      const recipe = opening.definitionRegistry.recipes[unit.seed.recipeId]!;
      const nominalBatches = window * unit.installedCapital * recipe.batchesPerCapitalUnit;
      const inputs = new Map(unit.inputInventory);
      for (const [id, coefficient] of Object.entries(recipe.inputsPerBatch)) {
        const good = id as GoodId;
        inputs.set(good, Math.max(inputs.get(good) ?? 0, nominalBatches * coefficient));
      }
      opening = { ...opening, productionUnits: new Map(opening.productionUnits)
        .set(unit.productionUnitId, { ...unit, inputInventory: inputs }) };
    }
    let world = opening;
    let replay = opening;
    let reordered = reversedRegistries(opening);
    expect(opening.cohorts.size).toBeGreaterThan(1);
    expect([...reordered.cohorts.keys()]).toEqual([...opening.cohorts.keys()].reverse());
    expect([...reordered.cohorts.keys()]).not.toEqual([...opening.cohorts.keys()]);
    const market = [...opening.markets.values()].find(item => item.priceByGood.size > 1)!;
    expect(market).toBeDefined();
    expect([...reordered.markets.get(market.marketId)!.priceByGood.keys()])
      .toEqual([...market.priceByGood.keys()].reverse());
    const issuer = [...opening.monetaryAuthorities.entries()].find(([, authority]) =>
      [...authority.fxPools.values()].some(pool => pool.cash.size > 1))!;
    expect(issuer).toBeDefined();
    const [poolId, pool] = [...issuer[1].fxPools.entries()].find(([, p]) => p.cash.size > 1)!;
    expect([...reordered.monetaryAuthorities.get(issuer[0])!.fxPools.get(poolId)!.cash.keys()])
      .toEqual([...pool.cash.keys()].reverse());
    const expectedCash = cash(opening);
    const expectedGoods = goods(opening);
    let productiveTicks = 0;
    let consumptionTicks = 0;
    let activityBeyondShortWindow = 0;
    let lastActivityTick: number | null = null;
    let completedTicks = 0;
    let dispatchTicks = 0;
    let deliveryTicks = 0;
    let omittedOutputRejected = false;
    let omittedConsumptionRejected = false;
    let lossTicks = 0;
    let omittedLossRejected = false;
    let wrongPayeeRejected = false;
    let paidBundleTicks = 0;
    let arrivalObserverTicks = 0;
    let wrongArrivalRejected = false;
    let wrongArrivalStockRejected = false;
    let simultaneousRouteTicks = 0;
    let simultaneousPairTicks = 0;
    let narrowRouteSaturated = false;
    let lossHiddenOverdrawRejected = false;
    const seenDispatchIds = new Set<string>();
    let compensatedStockRejected = false;
    let restoredDemandRejected = false;
    const chargeKinds = ["TRANSPORT_FEE", "IMPORT_TARIFF", "CONSUMPTION_TAX"] as const;
    const misroutingRejected = new Set<string>();

    for (let offset = 0; offset < window; offset += 1) {
      const number = M5_PREVIEW_TICK + offset;
      let openingMain: ReturnType<typeof captureMainEnvelopes> | undefined;
      let residualMain: ReturnType<typeof reconcileMainEnvelopes> | undefined;
      const a = tick(world, number, (phase, before, after, context) => {
        if (phase === 6) openingMain = captureMainEnvelopes(after, context);
        if (phase === 8) {
          expect(residualMain).toBeDefined();
          assertMainAllocations(before, residualMain!, context);
        }
        if (phase === 1) {
          const due = reconcileArrivals(before, after, context);
          if (due.length > 0) arrivalObserverTicks++;
          if (due.length > 0 && !wrongArrivalRejected) {
            const cargo = due[0]!;
            const forged = { ...context, transactions: context.transactions.map(tx =>
              tx.bundleId === "tb:delivery:" + cargo.id
                ? { ...tx, destination: cargo.seller } : tx) };
            expect(() => reconcileArrivals(before, after, forged))
              .toThrow("frozen delivery recipient");
            wrongArrivalRejected = true;
          }
          // A wrong physical bucket can conserve all per-good totals and
          // leave every delivery receipt correct. Move a real arrival into
          // another bucket of the very same production unit.
          const unitCargo = due.find(cargo => cargo.beneficialOwner.type === "PRODUCTION_UNIT");
          if (unitCargo && !wrongArrivalStockRejected) {
            const owner = unitCargo.beneficialOwner;
            if (owner.type !== "PRODUCTION_UNIT") throw new Error("expected unit");
            const unit = after.productionUnits.get(owner.productionUnitId)!;
            const field = unitCargo.destinationInventoryBucket === "INPUT" ? "inputInventory"
              : unitCargo.destinationInventoryBucket === "OUTPUT" ? "outputInventory" : "investmentInventory";
            const other = field === "inputInventory" ? "outputInventory" : "inputInventory";
            const good = unitCargo.goodId;
            const source = new Map(unit[field]);
            const target = new Map(unit[other]);
            source.set(good, source.get(good)! - unitCargo.quantity);
            target.set(good, (target.get(good) ?? 0) + unitCargo.quantity);
            const forgedWorld = { ...after, productionUnits: new Map(after.productionUnits)
              .set(owner.productionUnitId, { ...unit, [field]: source, [other]: target }) };
            reconcile(goods(after), goods(forgedWorld), "wrong bucket preserves goods");
            expect(() => reconcileArrivals(before, forgedWorld, context))
              .toThrow("phase-1 owner bucket");
            wrongArrivalStockRejected = true;
          }
        }
        if (phase !== 7) return;
        const cargos = context.phase7DispatchedShipments;
        expect(Array.isArray(cargos)).toBe(true);
        const jurisdiction = context.effectiveJurisdictionByRegion;
        reconcilePaidBundles(before, after, cargos!, context.transactions, lossRate, jurisdiction);
        reconcileDelayedDispatch(before, after, cargos!, context, goodsByOwnerBucket);
        expect(openingMain).toBeDefined();
        residualMain = reconcileMainEnvelopes(before, openingMain!, context);
        const paidLot = context.phase7CommittedLots?.[0];
        if (paidLot && !restoredDemandRejected) {
          const forged = { ...context, phase7MainIntents: context.phase7MainIntents!.map(intent =>
            intent.id === paidLot.buyerIntentId
              ? { ...intent, desiredQuantity: intent.desiredQuantity + paidLot.dispatchedQuantity }
              : intent) };
          expect(() => reconcileMainEnvelopes(before, openingMain!, forged))
            .toThrow("residual quantity");
          restoredDemandRejected = true;
        }
        for (const cargo of cargos!) {
          expect(seenDispatchIds.has(cargo.id), "cross-tick dispatch ID reuse").toBe(false);
          seenDispatchIds.add(cargo.id);
          if (!compensatedStockRejected) {
            const seller = cargo.seller;
            if (seller.type !== "PRODUCTION_UNIT") throw new Error("expected workshop seller");
            const unit = after.productionUnits.get(seller.productionUnitId)!;
            const quantity = cargo.quantity / 2;
            const restored = new Map(unit.inputInventory).set(cargo.goodId,
              (unit.inputInventory.get(cargo.goodId) ?? 0) + quantity);
            const forged: WorldState = {
              ...after,
              productionUnits: new Map(after.productionUnits).set(seller.productionUnitId,
                { ...unit, inputInventory: restored }),
              shipments: new Map(after.shipments ?? []).set(cargo.id,
                { ...cargo, quantity: cargo.quantity - quantity }),
            };
            reconcile(goods(after), goods(forged), "compensated dispatch preserves goods");
            expect(() => reconcileDelayedDispatch(before, forged, cargos!, context, goodsByOwnerBucket))
              .toThrow("phase-7 owner bucket");
            compensatedStockRejected = true;
          }
        }
        const usedCapacity = reconcileGrossRouteCapacity(before, cargos!, context);
        for (const [id, use] of usedCapacity) {
          const link = before.transportLinks.get(id)!;
          const cap = link.seed.baseCapacity * link.seed.condition;
          if (competingRoutes && link.seed.baseCapacity === 1 &&
              Math.abs(use.gross - cap) <= before.simulationConfig.numeric.quantityEpsilon!) {
            narrowRouteSaturated = true;
            if (!lossHiddenOverdrawRejected) {
              lossHiddenOverdrawRejected = rejectCapacityHiddenByLoss(
                before, cargos!, context, id, use,
              );
            }
          }
        }
        if (usedCapacity.size > 1) simultaneousRouteTicks++;
        const paidPairs = new Set(cargos!.map(cargo =>
          JSON.stringify([cargo.invoiceCurrencyId, cargo.buyerPaymentCurrencyId].sort())));
        if (paidPairs.size > 1) {
          expect(paidPairs.size).toBe(2);
          const currencies = new Set(cargos!.flatMap(cargo =>
            [cargo.invoiceCurrencyId, cargo.buyerPaymentCurrencyId]));
          expect(currencies.size, "independent paid currency pairs").toBe(4);
          simultaneousPairTicks++;
        }
        // Corrupt both the journal and the closing wallets consistently. A
        // receipt-driven owner-balance oracle alone would accept this transfer.
        for (const kind of chargeKinds) {
          if (misroutingRejected.has(kind)) continue;
          const fee = context.transactions.find(tx => tx.phase === 7 && tx.type === kind);
          if (!fee) continue;
          expect(fee.destination?.type).toBe("STATE");
          if (fee.destination?.type !== "STATE") throw new Error("expected State charge");
          const actualId = fee.destination.stateId;
          const otherId = [...before.regions.values()].map(region => region.controllerStateId)
            .find(id => id !== null && id !== actualId);
          expect(otherId).toBeDefined();
          if (otherId == null) throw new Error("missing alternate State");
          const currency = fee.currencyId!;
          const amount = fee.moneyAmount!;
          expect(amount).toBeGreaterThan(0);
          const states = new Map(after.states);
          for (const [id, delta] of [[actualId, -amount], [otherId, amount]] as const) {
            const state = states.get(id)!;
            const treasury = new Map(state.treasury);
            treasury.set(currency, (treasury.get(currency) ?? 0) + delta);
            states.set(id, { ...state, treasury });
          }
          const forgedWorld = { ...after, states };
          const forgedJournal = context.transactions.map(tx => tx === fee
            ? { ...tx, destination: { type: "STATE" as const, stateId: otherId } } : tx);
          reconcile(cash(after), cash(forgedWorld), "misrouting preserves currency totals");
          expect(() => reconcilePaidBundles(
            before, forgedWorld, cargos!, forgedJournal, lossRate, jurisdiction,
          )).toThrow(kind + " policy recipient");
          misroutingRejected.add(kind);
        }
        if (cargos!.length > 0) {
          paidBundleTicks++;
          if (!wrongPayeeRejected) {
            const cargo = cargos![0]!;
            const forged = context.transactions.map(tx =>
              tx.type === "FX_OUTPUT" && tx.fxSettlementId === cargo.fxSettlementId
                ? { ...tx, destination: cargo.buyer } : tx);
            // Same amount, same currency and same bundle, but the wrong recipient.
            expect(() => reconcilePaidBundles(before, after, cargos!, forged, lossRate, jurisdiction)).toThrow();
            wrongPayeeRejected = true;
          }
        }
      });
      const b = tick(replay, number);
      // Reorder the carried state too, including shipments created after genesis.
      const c = tick(reordered, number);
      for (const result of [a, b, c]) {
        expect(result.phaseTrace).toEqual([...Array(16).keys()]);
        expect(result.phaseBoundaryError).toBeUndefined();
        expect(result.reconciliationErrors).toBeNull();
      }
      expect(b.context.transactions).toEqual(a.context.transactions);
      expect(b.world).toEqual(a.world);
      expect(c.context.transactions, "reordered journal at tick " + number)
        .toEqual(a.context.transactions);
      expect(c.world, "reordered world at tick " + number).toEqual(a.world);

      // Use realized physical flows, not stock differences or the engine's
      // own reconciliation result, to carry the expected per-good balance.
      const production = a.context.productionExecutions!;
      const consumption = a.context.householdConsumptionExecutions!;
      expect(Array.isArray(production)).toBe(true);
      expect(Array.isArray(consumption)).toBe(true);
      for (const item of production) {
        for (const [goodId, quantity] of Object.entries(item.inputConsumedByGood)) {
          add(expectedGoods, goodId as GoodId, -quantity);
        }
        add(expectedGoods, item.outputGoodId, item.outputProducedQuantity);
      }
      for (const item of consumption) {
        for (const flows of [item.consumedByGood, item.spoiledByGood]) {
          for (const [goodId, quantity] of Object.entries(flows)) {
            add(expectedGoods, goodId as GoodId, -quantity);
          }
        }
      }
      // This fixture trades only iron over one or two direct links. The gross
      // paid invoice is independent of the physical loss receipt.
      const invoices = a.context.transactions.filter(tx =>
        tx.phase === 7 && tx.type === "TRADE_GOODS_SALE");
      const losses = a.context.transactions.filter(tx => tx.type === "GOODS_TRANSPORT_LOSS");
      let gross = 0;
      for (const invoice of invoices) {
        expect(invoice.goodId).toBe(IRON);
        expect(invoice.quantity).toBeGreaterThan(0);
        gross += invoice.quantity!;
      }
      let destroyed = 0;
      for (const tx of losses) {
        expect(tx.phase).toBe(7);
        expect(tx.goodId).toBe(IRON);
        expect(tx.quantity).toBeGreaterThan(0);
        expect(tx.moneyAmount).toBeUndefined();
        expect(tx.currencyId).toBeUndefined();
        destroyed += tx.quantity!;
        add(expectedGoods, tx.goodId!, -tx.quantity!);
      }
      const departing = [...(a.world.shipments?.values() ?? [])].filter(
        cargo => cargo.departureTick === number);
      const surviving = departing.reduce((sum, cargo) => sum + cargo.quantity, 0);
      expect(destroyed).toBeCloseTo(gross * lossRate, 8);
      expect(surviving).toBeCloseTo(gross * (1 - lossRate), 8);
      const actual = goods(a.world);
      if (destroyed > 0) {
        lossTicks++;
        if (!omittedLossRejected) {
          const forged = new Map(expectedGoods);
          add(forged, IRON, destroyed);
          expect(() => reconcile(forged, actual, "omitted real transport loss")).toThrow();
          omittedLossRejected = true;
        }
      }
      reconcile(expectedGoods, actual, "physical tick " + number);
      reconcile(expectedGoods, goods(b.world), "replay physical tick " + number);
      reconcile(expectedCash, cash(a.world), "currency tick " + number);
      reconcile(expectedCash, cash(b.world), "replay currency tick " + number);
      reconcile(expectedGoods, goods(c.world), "reordered physical tick " + number);
      reconcile(expectedCash, cash(c.world), "reordered currency tick " + number);

      const output = production.find(item => item.outputProducedQuantity > 0);
      if (output) {
        productiveTicks++;
        if (!omittedOutputRejected) {
          const forged = new Map(expectedGoods);
          add(forged, output.outputGoodId, -output.outputProducedQuantity);
          expect(() => reconcile(forged, actual, "omitted real output")).toThrow();
          omittedOutputRejected = true;
        }
      }
      const consumed = consumption.reduce((sum, item) =>
        sum + (item.consumedByGood[IRON] ?? 0), 0);
      if (consumed > 0) {
        consumptionTicks++;
        if (!omittedConsumptionRejected) {
          const forged = new Map(expectedGoods);
          add(forged, IRON, consumed);
          expect(() => reconcile(forged, actual, "omitted real consumption")).toThrow();
          omittedConsumptionRejected = true;
        }
      }
      const journal = a.context.transactions;
      if (journal.some(tx => tx.phase === 7 && tx.type === "SHIPMENT_DISPATCH")) {
        expect(journal.some(tx => tx.phase === 7 && tx.type === "FX_OUTPUT")).toBe(true);
        dispatchTicks++;
      }
      if (journal.some(tx => tx.phase === 1 && tx.type === "SHIPMENT_DELIVERY")) {
        deliveryTicks++;
      }
      if (output || consumed > 0 || invoices.length > 0) {
        lastActivityTick = number;
        if (offset >= SHORT_WINDOW) activityBeyondShortWindow++;
      }
      world = a.world;
      replay = b.world;
      reordered = reversedRegistries(c.world);
      completedTicks++;
    }
    expect(completedTicks).toBe(window);
    if (window === LONG_WINDOW) {
      // A longer replay of an already dormant fixture is not evidence of
      // additional realized economic activity. Finite stocks may eventually
      // exhaust; do not refill them or require continuous dispatch.
      console.info("M5 endowed fixture activity", JSON.stringify({
        lastActivityTick, activityBeyondShortWindow, completedTicks,
      }));
      expect(activityBeyondShortWindow, "realized activity after the short horizon; last active tick " + lastActivityTick)
        .toBeGreaterThan(0);
    }
    // A dormant fixture cannot pass simply by replaying a static balance.
    expect(productiveTicks).toBeGreaterThanOrEqual(3);
    expect(consumptionTicks).toBeGreaterThanOrEqual(3);
    expect(dispatchTicks).toBeGreaterThanOrEqual(2);
    expect(paidBundleTicks).toBe(dispatchTicks);
    expect(compensatedStockRejected).toBe(true);
    expect(restoredDemandRejected).toBe(true);
    expect(seenDispatchIds.size).toBeGreaterThanOrEqual(dispatchTicks);
    if (competingRoutes) {
      expect(simultaneousRouteTicks, "both routes must actually dispatch in the same tick")
        .toBeGreaterThan(0);
      expect(narrowRouteSaturated, "cheap route must exercise its physical bottleneck").toBe(true);
      expect(lossHiddenOverdrawRejected, "gross overdraw hidden by actual transit loss").toBe(true);
    } else if (independentPairs) {
      expect(simultaneousRouteTicks).toBeGreaterThan(0);
    } else {
      expect(simultaneousRouteTicks).toBe(0);
    }
    if (independentPairs) {
      expect(simultaneousPairTicks, "both independent pools must actually settle in the same tick").toBeGreaterThan(0);
    } else {
      expect(simultaneousPairTicks).toBe(0);
    }
    expect(wrongPayeeRejected).toBe(true);
    expect([...misroutingRejected].sort()).toEqual([...chargeKinds].sort());
    expect(deliveryTicks).toBeGreaterThan(0);
    expect(arrivalObserverTicks).toBe(deliveryTicks);
    expect(wrongArrivalRejected).toBe(true);
    expect(wrongArrivalStockRejected).toBe(true);
    expect(omittedOutputRejected).toBe(true);
    expect(omittedConsumptionRejected).toBe(true);
    if (lossRate > 0) {
      expect(lossTicks).toBeGreaterThanOrEqual(2);
      expect(omittedLossRejected).toBe(true);
    } else {
      expect(lossTicks).toBe(0);
    }
  }, 120_000);

  it("requires actual shared seller intent across paid dispatch and MAIN clearing", () => {
    const fixture = activeFixture(0.25);
    const link = [...fixture.opening.transportLinks.values()][0]!;
    expect(fixture.opening.transportLinks.size).toBe(1);
    // Keep the real corridor and all actors; limit only opening capacity so
    // an international purchase can leave stock for the local household.
    const opening: WorldState = { ...fixture.opening,
      transportLinks: new Map(fixture.opening.transportLinks).set(link.linkId, {
        ...link, seed: { ...link.seed, baseCapacity: 1 },
      }),
    };
    let world = opening;
    let replay = opening;
    let shuffled = reversedRegistries(opening);
    let overlapTicks = 0;
    for (let offset = 0; offset < SHORT_WINDOW; offset++) {
      const number = M5_PREVIEW_TICK + offset;
      let initial: ReturnType<typeof captureMainEnvelopes> | undefined;
      let residual: ReturnType<typeof reconcileMainEnvelopes> | undefined;
      const actual = fixture.tick(world, number, (phase, before, after, context) => {
        if (phase === 6) initial = captureMainEnvelopes(after, context);
        if (phase === 7) {
          expect(initial).toBeDefined();
          residual = reconcileMainEnvelopes(before, initial!, context);
        }
        if (phase === 8) {
          expect(initial).toBeDefined();
          expect(residual).toBeDefined();
          if (rejectOverdrawOnSharedSeller(before, initial!, residual!, context)) {
            overlapTicks++;
          }
        }
      });
      const same = fixture.tick(replay, number);
      const reversed = fixture.tick(shuffled, number);
      for (const result of [actual, same, reversed]) {
        expect(result.phaseTrace).toEqual([...Array(16).keys()]);
        expect(result.phaseBoundaryError).toBeUndefined();
        expect(result.reconciliationErrors).toBeNull();
        expect(result.context.transactions).toEqual(actual.context.transactions);
        expect(result.world).toEqual(actual.world);
      }
      world = actual.world;
      replay = same.world;
      shuffled = reversedRegistries(reversed.world);
    }
    expect(overlapTicks, "actual paid Phase-7 seller also fills MAIN in the same tick")
      .toBeGreaterThan(0);
  }, 120_000);

  it("requires actual shared buyer intent and independently rejects quantity and cash overdraw", () => {
    const fixture = activeFixture(0.25);
    const link = [...fixture.opening.transportLinks.values()][0]!;
    expect(fixture.opening.transportLinks.size).toBe(1);
    const localSellers = [...fixture.opening.productionUnits.values()].filter(unit =>
      unit.status === "CLOSING" && unit.seed.regionKey ===
        fixture.opening.regions.get(link.toRegionId)!.seed.key);
    expect(localSellers).toHaveLength(1);
    const seller = localSellers[0]!;
    // Opening stock only: ensure local stock can compete for residual demand
    // without replenishing it or fabricating intents during the run.
    const opening: WorldState = {
      ...fixture.opening,
      transportLinks: new Map(fixture.opening.transportLinks).set(link.linkId, {
        ...link, seed: { ...link.seed, baseCapacity: 1 },
      }),
      productionUnits: new Map(fixture.opening.productionUnits).set(seller.productionUnitId, {
        ...seller, inputInventory: new Map(seller.inputInventory).set(IRON, 500),
      }),
    };
    let world = opening;
    let replay = opening;
    let shuffled = reversedRegistries(opening);
    let quantityRejected = false;
    let cashRejected = false;
    for (let offset = 0; offset < SHORT_WINDOW; offset++) {
      const number = M5_PREVIEW_TICK + offset;
      let initial: ReturnType<typeof captureMainEnvelopes> | undefined;
      let residual: ReturnType<typeof reconcileMainEnvelopes> | undefined;
      const actual = fixture.tick(world, number, (phase, before, after, context) => {
        if (phase === 6) initial = captureMainEnvelopes(after, context);
        if (phase === 7) {
          expect(initial).toBeDefined();
          residual = reconcileMainEnvelopes(before, initial!, context);
        }
        if (phase === 8) {
          expect(initial).toBeDefined();
          expect(residual).toBeDefined();
          const rejected = rejectOverdrawOnSharedBuyer(before, initial!, residual!, context);
          quantityRejected ||= rejected.quantity;
          cashRejected ||= rejected.cash;
        }
      });
      const same = fixture.tick(replay, number);
      const reversed = fixture.tick(shuffled, number);
      for (const result of [actual, same, reversed]) {
        expect(result.phaseTrace).toEqual([...Array(16).keys()]);
        expect(result.phaseBoundaryError).toBeUndefined();
        expect(result.reconciliationErrors).toBeNull();
        expect(result.context.transactions).toEqual(actual.context.transactions);
        expect(result.world).toEqual(actual.world);
      }
      world = actual.world;
      replay = same.world;
      shuffled = reversedRegistries(reversed.world);
    }
    expect(quantityRejected, "actual shared buyer with a load-bearing quantity control").toBe(true);
    expect(cashRejected, "actual shared buyer with a load-bearing cash control").toBe(true);
  }, 120_000);

  it("isolates a corridor with zero usable FX payout reserve while other markets operate", () => {
    const { opening, tick } = activeFixture(0.25, false, true);
    const source = [...opening.regions.values()].find(r => r.seed.key === "region:a4-border")!;
    const destination = [...opening.regions.values()].find(r => r.seed.key === "region:b4-chokepoint")!;
    const blockedLink = [...opening.transportLinks.values()].find(link =>
      link.fromRegionId === source.regionId && link.toRegionId === destination.regionId)!;
    expect(blockedLink).toBeDefined();
    const issuer = [...opening.monetaryAuthorities.values()].find(a => a.seed.key === "authority:alpha")!;
    const [pair, pool] = [...issuer.fxPools.entries()].find(([, p]) =>
      p.baseCurrencyId === source.settlementCurrencyId &&
      p.quoteCurrencyId === destination.settlementCurrencyId)!;
    const payoutFloor = pool.minOperationalReserveBase;
    expect(payoutFloor).toBeGreaterThan(0);
    expect(pool.cash.get(source.settlementCurrencyId)).toBeGreaterThan(payoutFloor);
    expect(pool.cash.get(destination.settlementCurrencyId)).toBeGreaterThan(pool.minOperationalReserveQuote);
    // Zero spendable headroom, not an invalid balance below the operational floor.
    // The other currency remains available; no reserves are changed in flight.
    const scarcePoolCash = new Map(pool.cash).set(source.settlementCurrencyId, payoutFloor);
    expect(scarcePoolCash.get(source.settlementCurrencyId)! - payoutFloor).toBe(0);
    const authorities = new Map(opening.monetaryAuthorities).set(issuer.authorityId, {
      ...issuer, fxPools: new Map(issuer.fxPools).set(pair, {
        ...pool, cash: scarcePoolCash,
      }),
    });
    const scarce: WorldState = { ...opening, monetaryAuthorities: authorities };
    const openingCash = cash(scarce);
    const expectedGoods = goods(scarce);
    let control = opening;
    let world = scarce;
    let shuffled = reversedRegistries(scarce);
    let controlBlockedDispatches = 0;
    let healthyDispatches = 0;
    let healthyDeliveries = 0;
    let localPaidTicks = 0;
    const localActors = new Set([
      ...[...scarce.productionUnits.values()].filter(u => u.seed.regionKey === source.seed.key)
        .map(u => actorRefKey({ type: "PRODUCTION_UNIT", productionUnitId: u.productionUnitId })),
      ...[...scarce.cohorts.values()].filter(c => c.seed.regionKey === source.seed.key)
        .map(c => actorRefKey({ type: "COHORT", cohortId: c.cohortId })),
    ]);
    for (let offset = 0; offset < SHORT_WINDOW; offset++) {
      const number = M5_PREVIEW_TICK + offset;
      const funded = tick(control, number);
      expect(funded.phaseBoundaryError).toBeUndefined();
      expect(funded.reconciliationErrors).toBeNull();
      controlBlockedDispatches += [...(funded.world.shipments?.values() ?? [])].filter(cargo =>
        cargo.departureTick === number && cargo.transportLinkId === blockedLink.linkId).length;
      control = funded.world;
      const actual = tick(world, number, (phase, before, after, context) => {
        if (phase === 1) healthyDeliveries += reconcileArrivals(before, after, context).length;
        if (phase !== 7) return;
        const cargos = context.phase7DispatchedShipments!;
        expect(Array.isArray(cargos)).toBe(true);
        for (const cargo of cargos) {
          expect(cargo.transportLinkId).not.toBe(blockedLink.linkId);
          expect([cargo.invoiceCurrencyId, cargo.buyerPaymentCurrencyId])
            .not.toContain(source.settlementCurrencyId);
          expect([cargo.invoiceCurrencyId, cargo.buyerPaymentCurrencyId])
            .not.toContain(destination.settlementCurrencyId);
        }
        healthyDispatches += cargos.length;
        reconcilePaidBundles(before, after, cargos, context.transactions, 0.25,
          context.effectiveJurisdictionByRegion);
        expect(after.monetaryAuthorities.get(issuer.authorityId)!.fxPools.get(pair)!.cash)
          .toEqual(before.monetaryAuthorities.get(issuer.authorityId)!.fxPools.get(pair)!.cash);
      });
      const replay = tick(shuffled, number);
      for (const result of [actual, replay]) {
        expect(result.phaseTrace).toEqual([...Array(16).keys()]);
        expect(result.phaseBoundaryError).toBeUndefined();
        expect(result.reconciliationErrors).toBeNull();
      }
      expect(replay.context.transactions).toEqual(actual.context.transactions);
      expect(replay.world).toEqual(actual.world);
      expect(actual.world.monetaryAuthorities.get(issuer.authorityId)!.fxPools.get(pair)!.cash
        .get(source.settlementCurrencyId)).toBe(payoutFloor);
      for (const item of actual.context.productionExecutions!) {
        for (const [id, quantity] of Object.entries(item.inputConsumedByGood)) {
          add(expectedGoods, id as GoodId, -quantity);
        }
        add(expectedGoods, item.outputGoodId, item.outputProducedQuantity);
      }
      for (const item of actual.context.householdConsumptionExecutions!) {
        for (const flows of [item.consumedByGood, item.spoiledByGood]) {
          for (const [id, quantity] of Object.entries(flows)) {
            add(expectedGoods, id as GoodId, -quantity);
          }
        }
      }
      for (const tx of actual.context.transactions) {
        if (tx.type === "GOODS_TRANSPORT_LOSS") add(expectedGoods, tx.goodId!, -tx.quantity!);
      }
      if (actual.context.transactions.some(tx => tx.phase === 8 && tx.goodId === IRON &&
          (tx.moneyAmount ?? 0) > 0 && tx.source && tx.destination &&
          localActors.has(actorRefKey(tx.source)) && localActors.has(actorRefKey(tx.destination)))) {
        localPaidTicks++;
      }
      reconcile(openingCash, cash(actual.world), "scarce FX currency tick " + number);
      reconcile(expectedGoods, goods(actual.world), "scarce FX goods tick " + number);
      world = actual.world;
      shuffled = reversedRegistries(replay.world);
    }
    // The funded counterfactual makes a vacuous no-trade fixture fail.
    expect(controlBlockedDispatches, "funded corridor actually dispatches").toBeGreaterThan(0);
    expect(healthyDispatches, "independent funded corridor dispatches").toBeGreaterThan(0);
    expect(healthyDeliveries, "independent funded cargo arrives").toBeGreaterThan(0);
    expect(localPaidTicks, "local paid iron trade in the blocked source region").toBeGreaterThan(0);
  }, 120_000);

  it("shrinks a paid shipment against positive insufficient FX before debiting stock", () => {
    const { opening, tick } = activeFixture(0.25);
    const source = [...opening.regions.values()].find(r => r.seed.key === "region:a4-border")!;
    const destination = [...opening.regions.values()].find(r => r.seed.key === "region:b4-chokepoint")!;
    const issuer = [...opening.monetaryAuthorities.values()].find(a => a.seed.key === "authority:alpha")!;
    const [pair, pool] = [...issuer.fxPools.entries()].find(([, p]) =>
      p.baseCurrencyId === source.settlementCurrencyId &&
      p.quoteCurrencyId === destination.settlementCurrencyId)!;
    const currency = source.settlementCurrencyId;
    const floor = pool.minOperationalReserveBase;
    const epsilon = opening.simulationConfig.numeric.quantityEpsilon!;
    const originalHeadroom = pool.cash.get(currency)! - floor;

    function run(world: WorldState) {
      let gross = 0;
      let payout = 0;
      let surviving = 0;
      let observed = false;
      const result = tick(world, M5_PREVIEW_TICK, (phase, before, after, context) => {
        if (phase !== 7) return;
        observed = true;
        const cargos = context.phase7DispatchedShipments!;
        expect(cargos.length).toBeGreaterThan(0);
        reconcilePaidBundles(before, after, cargos, context.transactions, 0.25,
          context.effectiveJurisdictionByRegion);
        const expected = goodsByOwnerBucket(before);
        for (const cargo of cargos) {
          expect(cargo.originRegionId).toBe(source.regionId);
          expect(cargo.destinationRegionId).toBe(destination.regionId);
          expect(cargo.invoiceCurrencyId).toBe(currency);
          expect(cargo.goodId).toBe(IRON);
          const sale = context.transactions.find(tx => tx.phase === 7 &&
            tx.type === "TRADE_GOODS_SALE" && tx.bundleId === "tb:" + cargo.id.slice(3))!;
          expect(sale).toBeDefined();
          expect(sale.quantity).toBeGreaterThan(0);
          // The fixture offers iron from the closing workshop's INPUT stock.
          // Compare actual Phase-7 owner/bucket balances, not end-of-tick
          // inventory (which Phase 8 can legitimately sell again).
          const seller = cargo.seller;
          if (seller.type !== "PRODUCTION_UNIT") throw new Error("expected workshop seller");
          expect(before.productionUnits.get(seller.productionUnitId)!.status).toBe("CLOSING");
          const key = JSON.stringify([actorRefKey(seller), "INPUT", cargo.goodId]);
          expect(expected.get(key)).toBeGreaterThanOrEqual(sale.quantity!);
          add(expected, key, -sale.quantity!);
          gross += sale.quantity!;
          payout += sale.moneyAmount!;
          surviving += cargo.quantity;
        }
        reconcile(expected, goodsByOwnerBucket(after), "FX-limited phase-7 physical debit");
        expect(surviving).toBeCloseTo(gross * 0.75, 8);
        const beforeReserve = before.monetaryAuthorities.get(issuer.authorityId)!
          .fxPools.get(pair)!.cash.get(currency)!;
        const afterReserve = after.monetaryAuthorities.get(issuer.authorityId)!
          .fxPools.get(pair)!.cash.get(currency)!;
        expect(afterReserve).toBeGreaterThanOrEqual(floor - epsilon);
        expect(beforeReserve - afterReserve).toBeCloseTo(payout, 6);
      });
      expect(observed).toBe(true);
      expect(result.phaseTrace).toEqual([...Array(16).keys()]);
      expect(result.phaseBoundaryError).toBeUndefined();
      expect(result.reconciliationErrors).toBeNull();
      expect(gross).toBeGreaterThan(epsilon);
      expect(payout).toBeGreaterThan(0);
      reconcile(cash(world), cash(result.world), "partial FX total currency");
      return { result, gross, payout, surviving };
    }

    const funded = run(opening);
    // Size the stress from the realized funded payout rather than guessing
    // a nominal price. Only opening payout cash changes between the runs.
    const headroom = funded.payout / 2;
    expect(headroom).toBeGreaterThan(0);
    expect(originalHeadroom).toBeGreaterThan(headroom);
    const constrainedCash = new Map(pool.cash).set(currency, floor + headroom);
    const constrained: WorldState = { ...opening, monetaryAuthorities:
      new Map(opening.monetaryAuthorities).set(issuer.authorityId, {
        ...issuer, fxPools: new Map(issuer.fxPools).set(pair, { ...pool, cash: constrainedCash }),
      }),
    };
    const scarce = run(constrained);
    expect(scarce.gross).toBeLessThan(funded.gross);
    expect(scarce.payout).toBeLessThan(funded.payout);
    expect(scarce.payout).toBeLessThanOrEqual(headroom + epsilon);
    expect(scarce.surviving).toBeLessThan(funded.surviving);
    const replay = run(reversedRegistries(constrained));
    expect(replay.result.context.transactions).toEqual(scarce.result.context.transactions);
    expect(replay.result.world).toEqual(scarce.result.world);
  }, 120_000);
});
