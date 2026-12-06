/** M5 #1296: independently exercise each cumulative regional budget owner. */
import { describe, expect, it } from "vitest";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { GoodId, RegionId, TransportLinkId } from "../domain/id";
import { EXACT_ZERO, exactAdd, exactCompare, exactFromNumber } from "../domain/exactStockAmount";
import {
  phase7FxOutputKey, phase7RegionCashKey, phase7RegionGoodKey,
  reservePhase7AggregateTrades, type Phase7AggregateReservationRequest,
} from "./phase7AggregateReservation";
import { buildInitialWorld, type TransportLinkState } from "./worldState";

const config = createDefaultSimulationConfig();
const baseline = buildInitialWorld(baselineScenario, baselineDefinitionPack, config, 77);
const targets = ["export stock", "import demand", "buyer cash", "cargo weight", "FX pool output"] as const;
type Target = typeof targets[number];
const opening = 1e16;
const firstDebit = opening - 10_000_000;

function fixture(target: Target, tail: number, initial = opening, debits = [firstDebit, tail, tail]) {
  const foreign = target === "FX pool output";
  const base = [...baseline.transportLinks.values()].find(link =>
    (baseline.regions.get(link.fromRegionId)!.settlementCurrencyId !==
     baseline.regions.get(link.toRegionId)!.settlementCurrencyId) === foreign)!;
  const source = baseline.regions.get(base.fromRegionId)!;
  const destination = baseline.regions.get(base.toRegionId)!;
  const regions = new Map(baseline.regions);
  const links = new Map<TransportLinkId, TransportLinkState>();
  const supply = new Map<string, number>();
  const demand = new Map<string, number>();
  const cash = new Map<string, number>();
  const fx = new Map<string, number>();
  const requests: Phase7AggregateReservationRequest[] = [];

  const quantityTarget = target === "export stock" || target === "import demand";
  // Different counterparties isolate stock from demand. Different goods isolate
  // cash/cargo/FX from regional quantity budgets. Only the selected key has a
  // large opening balance followed by two small debits.
  for (const [i, debit] of debits.entries()) {
    const quantity = quantityTarget ? debit : 1;
    const originId = (target === "export stock" || target === "cargo weight"
      ? "region:aggregate-test-source" : "region:aggregate-test-source-" + i) as RegionId;
    const destinationId = (target === "import demand" || target === "buyer cash" ||
      target === "cargo weight"
      ? "region:aggregate-test-destination" : "region:aggregate-test-destination-" + i) as RegionId;
    regions.set(originId, { ...source, regionId: originId });
    regions.set(destinationId, { ...destination, regionId: destinationId });
    const goodId = (quantityTarget ? "good:wood" : "good:aggregate-test-" + i) as GoodId;
    const linkId = ("link:aggregate-test-" + (target === "cargo weight" ? 0 : i)) as TransportLinkId;
    links.set(linkId, {
      ...base, linkId, fromRegionId: originId, toRegionId: destinationId,
      seed: { ...base.seed, condition: 1, baseCapacity: target === "cargo weight" ? initial : quantity },
    });

    // This is a pure, pre-priced planning seam, not a dispatch scenario.
    // Zero landed cost isolates a shared demand key from shared cash arithmetic.
    const unitCost = target === "buyer cash" ? debit : target === "import demand" ? 0 : 1;
    const weight = target === "cargo weight" ? debit : 1;
    const invoice = foreign ? debit : 1;
    const stockKey = phase7RegionGoodKey(originId, goodId);
    const demandKey = phase7RegionGoodKey(destinationId, goodId);
    const cashKey = phase7RegionCashKey(destinationId, destination.settlementCurrencyId);
    supply.set(stockKey, target === "export stock" ? initial : quantity);
    demand.set(demandKey, target === "import demand" ? initial : quantity);
    cash.set(cashKey, target === "buyer cash" ? initial : (cash.get(cashKey) ?? 0) + quantity * unitCost);
    const pair = "fx:aggregate-test";
    if (foreign) fx.set(phase7FxOutputKey(pair, source.settlementCurrencyId), initial);

    requests.push({
      candidate: {
        tradePlanId: "aggregate-test-" + i, linkId, goodId,
        originRegionId: originId, destinationRegionId: destinationId,
        sourceCurrencyId: source.settlementCurrencyId,
        destinationCurrencyId: destination.settlementCurrencyId,
        sourceSellerNetUnitPrice: invoice, destinationReferenceNetUnitPrice: 1,
        estimatedTransportUnitCostDest: 0, estimatedTariffRate: 0,
        estimatedFxInputPerSourceCurrency: 1, shortageRateDestination: 0,
        score: debits.length - i, maximumOwnQuantity: quantity,
      },
      cargoWeightPerUnit: weight, landedGrossUnitCostDest: unitCost,
      ...(foreign ? { fxPoolPairId: pair } : {}),
    });
  }

  const budgets = {
    exportableByOriginGood: supply, importDemandByDestinationGood: demand,
    buyerCashByDestinationCurrency: cash, fxOutputByPairCurrency: fx,
  };
  const input = { regions, links, requests, budgets };
  const before = structuredClone(input);
  const run = (reverse = false) => {
    const ordered = [...links];
    if (reverse) ordered.reverse();
    return reservePhase7AggregateTrades(
      { regions, transportLinks: new Map(ordered) }, config,
      reverse ? [...requests].reverse() : requests, budgets,
      new Map(ordered.map(([id]) => [id, 1])), new Set(ordered.map(([id]) => id)),
    );
  };
  return { run, input, before };
}

function exactSum(values: readonly number[]) {
  return values.reduce((total, value) => exactAdd(total, exactFromNumber(value)), EXACT_ZERO);
}

describe("M5 #1296 exact cumulative regional reservations", () => {
  it.each(targets)("rejects sub-epsilon exact overbooking of %s", target => {
    const lots = [0.125, 0.125, 0.1, 0.4, 0.25];
    expect(lots.reduce((remaining, lot) => remaining - lot, 1)).toBe(0);
    expect(exactCompare(exactSum(lots), exactFromNumber(1))).toBeGreaterThan(0);
    const { run, input, before } = fixture(target, 0, 1, lots);
    for (const reverse of [false, true]) {
      expect(() => run(reverse)).toThrow(target + " exact reservation exceeds opening budget");
      expect(input).toEqual(before);
    }
  });

  for (const { name, lots, accepted, comparison } of [
    { name: "exact saturation", lots: [0.125, 0.125, 0.125, 0.375, 0.25],
      accepted: [0.125, 0.125, 0.125, 0.375, 0.25], comparison: 0 },
    { name: "under capacity", lots: [0.125, 0.125, 0.25, 0.25],
      accepted: [0.125, 0.125, 0.25, 0.25], comparison: -1 },
    { name: "clipped last lot", lots: [0.125, 0.125, 0.25, 0.75],
      accepted: [0.125, 0.125, 0.25, 0.5], comparison: 0 },
    { name: "sub-epsilon below opening", lots: [0.1, 0.2, 0.7],
      accepted: [0.1, 0.2, 0.7], comparison: -1 },
  ]) {
    it.each(targets)("accepts " + name + " for %s", target => {
      const { run, input, before } = fixture(target, 0, 1, lots);
      const result = run();
      expect(result.reservations.map(r => r.refusal)).toEqual(lots.map(() => null));
      const actual = result.reservations.map(r => target === "buyer cash" ? r.buyerCashReservedDest
        : target === "FX pool output" ? r.fxPoolOutputReservedSource
        : target === "cargo weight" ? r.cargoWeightReserved : r.allocatedQuantity);
      expect(actual).toEqual(accepted);
      expect(Math.sign(exactCompare(exactSum(actual), exactFromNumber(1)))).toBe(comparison);
      expect(run(true)).toEqual(result);
      expect(input).toEqual(before);
    });
  }

  it.each(targets)("rejects masked cumulative precision drift in %s", target => {
    const { run, input, before } = fixture(target, 0.3);
    const smallOpening = opening - firstDebit;
    const closing = (smallOpening - 0.3) - 0.3;
    expect(Math.abs(smallOpening - (smallOpening - 0.3) - 0.3)).toBeLessThan(1e-9);
    expect(Math.abs(smallOpening - closing - 0.6)).toBeGreaterThan(1e-9);
    expect(opening - closing).toBe(firstDebit + 0.3 + 0.3);
    for (const reverse of [false, true]) {
      expect(() => run(reverse)).toThrow(target + " cumulative reservation lost numeric precision");
      expect(input).toEqual(before);
    }
  });

  it.each(targets)("accepts exact fractional debits in %s with deterministic replay", target => {
    const { run, input, before } = fixture(target, 0.25);
    const result = run();
    expect(result.reservations.map(r => [r.tradePlanId, r.refusal])).toEqual([
      ["aggregate-test-0", null], ["aggregate-test-1", null], ["aggregate-test-2", null],
    ]);
    const remaining = {
      "export stock": result.remainingExportableByOriginGood,
      "import demand": result.remainingImportDemandByDestinationGood,
      "buyer cash": result.remainingBuyerCashByDestinationCurrency,
      "cargo weight": result.remainingCargoWeightByLink,
      "FX pool output": result.remainingFxOutputByPairCurrency,
    }[target];
    expect([...remaining.values()]).toEqual([9_999_999.5]);
    expect(run(true)).toEqual(result);
    expect(input).toEqual(before);
  });
});
