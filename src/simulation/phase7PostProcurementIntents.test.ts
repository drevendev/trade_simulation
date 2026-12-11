import { describe, expect, it } from "vitest";

import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import { actorRefKey } from "../domain/genesisLedger";
import type { GoodId } from "../domain/id";
import { createMarketAllocationId, type MarketAllocation } from "./marketClearing";
import { createMarketIntentId, type MarketIntent } from "./marketIntent";
import { derivePhase7PostProcurementIntents } from "./phase7PostProcurementIntents";
import { initializeTickContext, type TickContext } from "./tickOrchestrator";
import { buildInitialWorld } from "./worldState";

const GOOD = "good:food" as GoodId;

function fixture() {
  const world = buildInitialWorld(
    baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 43,
  );
  const unit = [...world.productionUnits.values()][0]!;
  const region = [...world.regions.values()]
    .find(candidate => candidate.seed.key === unit.seed.regionKey)!;
  const state = world.states.get(region.controllerStateId!)!;
  const cohort = [...world.cohorts.values()]
    .find(candidate => candidate.seed.regionKey === region.seed.key)!;
  const market = [...world.markets.values()]
    .find(candidate => candidate.seed.regionKey === region.seed.key)!;
  const buyer: MarketIntent = {
    id: createMarketIntentId("mi:m5:phase4:input"),
    actor: { type: "PRODUCTION_UNIT", productionUnitId: unit.productionUnitId },
    regionId: region.regionId, goodId: GOOD, side: "BUY", purpose: "INPUT",
    desiredQuantity: 8, maxSpend: 30,
    sourcePlanId: "plan:m5:input", inventoryBucket: "INPUT",
  };
  const seller: MarketIntent = {
    id: createMarketIntentId("mi:m5:phase4:seller"),
    actor: { type: "STATE", stateId: state.stateId },
    regionId: region.regionId, goodId: GOOD, side: "SELL",
    purpose: "INVENTORY_REBALANCE", desiredQuantity: 10,
    minimumReserveQuantity: 1, sourcePlanId: "plan:m5:seller",
    inventoryBucket: "GENERAL",
  };
  const output: MarketIntent = {
    id: createMarketIntentId("mi:m5:phase5:output"),
    actor: { type: "PRODUCTION_UNIT", productionUnitId: unit.productionUnitId },
    regionId: region.regionId, goodId: GOOD, side: "SELL",
    purpose: "INVENTORY_REBALANCE", desiredQuantity: 2,
    minimumReserveQuantity: 0, sourcePlanId: "plan:m5:output",
    inventoryBucket: "OUTPUT",
  };
  const consumption: MarketIntent = {
    id: createMarketIntentId("mi:m5:phase2:consumption"),
    actor: { type: "COHORT", cohortId: cohort.cohortId },
    regionId: region.regionId, goodId: GOOD, side: "BUY",
    purpose: "CONSUMPTION", desiredQuantity: 4, maxSpend: 20,
    sourcePlanId: "plan:m5:consumption",
  };
  const allocation = (id: string, quantity: number): MarketAllocation => ({
    id: createMarketAllocationId("ma:m5:phase4:" + id),
    marketId: market.marketId, regionId: region.regionId,
    goodId: GOOD, pass: "PRE_PRODUCTION",
    sellerIntentId: seller.id, buyerIntentId: buyer.id,
    seller: seller.actor, buyer: buyer.actor,
    quantity, sellerNetUnitPrice: 2, buyerGrossUnitPrice: 2,
    marketCurrencyId: region.settlementCurrencyId,
    consumptionTaxAmount: 0, destinationStateId: region.controllerStateId,
    sellerInventoryBucket: "GENERAL", buyerInventoryBucket: "INPUT",
  });
  const context: TickContext = {
    ...initializeTickContext(7, world.seed),
    phase: 7, productionMarketIntents: [buyer, seller, output],
    householdMarketIntents: [consumption],
    phase4MarketAllocations: [allocation("first", 1), allocation("second", 2)],
  };
  return { world, context, buyer, seller, output, consumption, allocation };
}

describe("M5 #673 authoritative Phase-2/4/5 residual intake", () => {
  it("subtracts realized Phase-4 input quantities and gross spend exactly once", () => {
    const f = fixture();
    const initialWorld = f.world;
    const result = derivePhase7PostProcurementIntents(f.world, f.context);
    const byId = new Map(result.residualIntents.map(x => [x.intent.id, x]));
    expect(byId.get(f.buyer.id)?.residualQuantity).toBe(5);
    expect(byId.get(f.buyer.id)?.remainingBuyerSpend).toBe(24);
    expect(byId.get(f.seller.id)?.residualQuantity).toBe(7);
    expect(byId.get(f.output.id)?.residualQuantity).toBe(2);
    expect(byId.get(f.consumption.id)?.residualQuantity).toBe(4);
    expect(byId.get(f.consumption.id)?.remainingBuyerSpend).toBe(20);
    const reducedBuyer = result.phase8MainIntents.find(x => x.id === f.buyer.id)!;
    expect(reducedBuyer.desiredQuantity).toBe(5);
    expect(reducedBuyer.maxSpend).toBe(24);
    expect(f.buyer.desiredQuantity).toBe(8);
    expect(f.buyer.maxSpend).toBe(30);
    expect(f.world).toBe(initialWorld);
    expect(f.context.phase4MarketAllocations?.length).toBe(2);
    expect(actorRefKey(byId.get(f.output.id)!.intent.actor)).toBe(actorRefKey(f.output.actor));
  });

  it("is deterministic under every source-intent and realized-allocation order", () => {
    const f = fixture();
    const projected = derivePhase7PostProcurementIntents(f.world, f.context);
    const permuted: TickContext = {
      ...f.context,
      productionMarketIntents: [...f.context.productionMarketIntents!].reverse(),
      householdMarketIntents: [...f.context.householdMarketIntents!].reverse(),
      phase4MarketAllocations: [...f.context.phase4MarketAllocations!].reverse(),
    };
    expect(derivePhase7PostProcurementIntents(f.world, permuted)).toEqual(projected);
  });

  it("refuses duplicate IDs, uncommitted/forged region and overdraw evidence", () => {
    const f = fixture();
    const bad = (context: TickContext) =>
      expect(() => derivePhase7PostProcurementIntents(f.world, context)).toThrow();
    bad({ ...f.context, phase: 6 });
    const missingPhase4 = { ...f.context };
    delete missingPhase4.phase4MarketAllocations;
    bad(missingPhase4);
    bad({
      ...f.context,
      productionMarketIntents: [...f.context.productionMarketIntents!, f.buyer],
    });
    bad({
      ...f.context,
      phase4MarketAllocations: [f.allocation("first", 1), f.allocation("first", 1)],
    });
    bad({
      ...f.context,
      phase4MarketAllocations: [f.allocation("too-much", 9)],
    });
    bad({
      ...f.context,
      phase4MarketAllocations: [{
        ...f.allocation("forged", 1), buyer: f.seller.actor,
      }],
    });
    bad({
      ...f.context,
      phase4MarketAllocations: [{
        ...f.allocation("wrong-pass", 1), pass: "MAIN",
      }],
    });
    bad({
      ...f.context,
      phase4MarketAllocations: [{
        ...f.allocation("wrong-bucket", 1), buyerInventoryBucket: "OUTPUT",
      }],
    });
    expect(f.buyer.maxSpend).toBe(30);
    expect(f.seller.desiredQuantity).toBe(10);
    expect(f.context.phase4MarketAllocations).toHaveLength(2);
  });

  it("rejects cumulative binary64 loss, not one epsilon allowance per fill", () => {
    const f = fixture();
    const precisionWorld = {
      ...f.world,
      simulationConfig: {
        ...f.world.simulationConfig,
        numeric: { ...f.world.simulationConfig.numeric, quantityEpsilon: 1e-9 },
      },
    };
    const largeBuyer: MarketIntent = {
      ...f.buyer, desiredQuantity: 10_000_000_000_000_000, maxSpend: 10_000_000_000_000_000,
    };
    const largeSeller: MarketIntent = {
      ...f.seller, desiredQuantity: 10_000_000_000_000_000,
    };
    const contexts: TickContext = {
      ...f.context,
      productionMarketIntents: [largeBuyer, largeSeller, f.output],
      phase4MarketAllocations: [
        f.allocation("a", 0.3), f.allocation("b", 0.3),
      ],
    };
    expect(() => derivePhase7PostProcurementIntents(precisionWorld, contexts))
      .toThrow(/precision/);
    expect(largeBuyer.desiredQuantity).toBe(10_000_000_000_000_000);
  });

  it("retains mixed-magnitude two-fill debits on BUY quantity/spend and SELL quantity", () => {
    const f = fixture();
    const large = 10_000_000_000_000_000;
    const available = large + 2; // 1e16 + 1 is NOT itself representable in binary64.
    const allocation = (id: string, quantity: number): MarketAllocation => ({
      ...f.allocation(id, quantity),
      sellerNetUnitPrice: 1, buyerGrossUnitPrice: 1,
    });
    const makeContext = (
      buyerQuantity: number, sellerQuantity: number, maxSpend: number,
    ): TickContext => ({
      ...f.context,
      productionMarketIntents: [
        { ...f.buyer, desiredQuantity: buyerQuantity, maxSpend },
        { ...f.seller, desiredQuantity: sellerQuantity },
        f.output,
      ],
      phase4MarketAllocations: [
        allocation("large", large), allocation("small", 1),
      ],
    });

    const valid = makeContext(available, available, available);
    const result = derivePhase7PostProcurementIntents(f.world, valid);
    const residuals = new Map(result.residualIntents.map(row => [row.intent.id, row]));
    expect(residuals.get(f.buyer.id)?.residualQuantity).toBe(1);
    expect(residuals.get(f.buyer.id)?.remainingBuyerSpend).toBe(1);
    expect(residuals.get(f.seller.id)?.residualQuantity).toBe(1);
    expect(result.phase8MainIntents.find(row => row.id === f.buyer.id)?.maxSpend).toBe(1);
    expect(result.phase8MainIntents.find(row => row.id === f.seller.id)?.desiredQuantity).toBe(1);
    expect(derivePhase7PostProcurementIntents(f.world, {
      ...valid, phase4MarketAllocations: [...valid.phase4MarketAllocations!].reverse(),
    })).toEqual(result);

    // Each fill is individually representable; their exact cumulative debit is
    // larger than each of these original envelopes by one. No silent exhaustion.
    expect(() => derivePhase7PostProcurementIntents(
      f.world, makeContext(large, available, available),
    )).toThrow(/exceeds committed envelope/);
    expect(() => derivePhase7PostProcurementIntents(
      f.world, makeContext(available, large, available),
    )).toThrow(/exceeds committed envelope/);
    expect(() => derivePhase7PostProcurementIntents(
      f.world, makeContext(available, available, large),
    )).toThrow(/exceeds committed envelope/);

    // No caller-owned input or economic balance was mutated by projection or rejection.
    expect(f.buyer.desiredQuantity).toBe(8);
    expect(f.buyer.maxSpend).toBe(30);
    expect(f.seller.desiredQuantity).toBe(10);
    expect(f.context.phase4MarketAllocations?.length).toBe(2);
    expect(f.world.shipments?.size).toBe(0);
  });

  it("does not invent an intent or sale when Phase-4 had no fills", () => {
    const f = fixture();
    const result = derivePhase7PostProcurementIntents(f.world, {
      ...f.context, phase4MarketAllocations: [],
    });
    expect(result.phase8MainIntents).toHaveLength(4);
    expect(result.phase8MainIntents.find(x => x.id === f.buyer.id)?.maxSpend).toBe(30);
    expect(result.phase8MainIntents.find(x => x.id === f.seller.id)?.desiredQuantity).toBe(10);
    expect(f.world.shipments?.size).toBe(0);
  });

  it.each([
    [0.1, 0.8999999999999999],
    [0.2, 0.7999999999999999],
    [0.125, 0.875],
    [0.25, 0.75],
    [0.3, 0.7],
  ])("conservatively carries original BUY authorization after gross debit %s", (debit, expected) => {
    const f = fixture();
    const buyer = { ...f.buyer, maxSpend: 1 };
    const allocation = {
      ...f.allocation("funded", 1), sellerNetUnitPrice: debit, buyerGrossUnitPrice: debit,
    };
    const context: TickContext = {
      ...f.context, productionMarketIntents: [buyer, f.seller, f.output],
      phase4MarketAllocations: [allocation],
    };
    // Independent integer oracle using the two 32-bit words of binary64.
    const exact = (n: number): bigint => {
      const view = new DataView(new ArrayBuffer(8));
      view.setFloat64(0, n, false);
      const high = view.getUint32(0, false);
      const low = view.getUint32(4, false);
      const exp = (high >>> 20) & 0x7ff;
      const frac = (BigInt(high & 0xfffff) << 32n) | BigInt(low);
      return exp === 0 ? frac : ((1n << 52n) | frac) << BigInt(exp - 1);
    };
    for (const phase of [6, 7] as const) {
      const result = derivePhase7PostProcurementIntents(f.world, { ...context, phase }, phase);
      const carried = result.residualIntents.find(row => row.intent.id === buyer.id)!;
      const main = result.phase8MainIntents.find(row => row.id === buyer.id)!;
      expect(carried.remainingBuyerSpend).toBe(expected);
      expect(main.maxSpend).toBe(expected);
      expect(exact(debit) + exact(main.maxSpend!)).toBeLessThanOrEqual(exact(1));
      expect(main.desiredQuantity).toBe(7);
      expect(result.phase8MainIntents.find(row => row.id === f.consumption.id)?.maxSpend).toBe(20);
      expect(derivePhase7PostProcurementIntents(f.world, {
        ...context, phase, productionMarketIntents: [...context.productionMarketIntents!].reverse(),
      }, phase)).toEqual(result);
    }
    expect(buyer.maxSpend).toBe(1);
    expect(allocation.quantity).toBe(1);
  });

  it("refuses exact cumulative BUY overdraw even when Number addition equals the cap", () => {
    const f = fixture();
    const context: TickContext = {
      ...f.context,
      productionMarketIntents: [{ ...f.buyer, maxSpend: 1 }, f.seller, f.output],
      phase4MarketAllocations: [
        { ...f.allocation("a", 1), sellerNetUnitPrice: 0.1, buyerGrossUnitPrice: 0.1 },
        { ...f.allocation("b", 1), sellerNetUnitPrice: 0.9, buyerGrossUnitPrice: 0.9 },
      ],
    };
    expect(0.1 + 0.9).toBe(1);
    for (const allocations of [context.phase4MarketAllocations!, [...context.phase4MarketAllocations!].reverse()]) {
      expect(() => derivePhase7PostProcurementIntents(f.world, {
        ...context, phase4MarketAllocations: allocations,
      })).toThrow(/exceeds committed envelope/);
    }
    expect(context.productionMarketIntents![0]!.maxSpend).toBe(1);
  });
});

describe("M5 exhausted BUY authorization evidence", () => {
  it.each([[0.1, 0.9, true], [0.2, 0.8, true], [0.125, 0.875, false], [0.3, 0.7, false]] as const)(
    "checks exhausted BUY debit %s + %s before discarding demand",
    (first, second, exceeds) => {
      const f = fixture();
      const buyer = { ...f.buyer, desiredQuantity: 2, maxSpend: 1 };
      const receipts = [first, second].map((price, i) => ({
        ...f.allocation("exhausted-" + i, 1), sellerNetUnitPrice: price, buyerGrossUnitPrice: price,
      }));
      const exact = (n: number): bigint => {
        const view = new DataView(new ArrayBuffer(8));
        view.setFloat64(0, n, false);
        const high = view.getUint32(0, false);
        const low = view.getUint32(4, false);
        const exponent = (high >>> 20) & 0x7ff;
        const fraction = (BigInt(high & 0xfffff) << 32n) | BigInt(low);
        return exponent === 0 ? fraction : ((1n << 52n) | fraction) << BigInt(exponent - 1);
      };
      expect(first + second).toBe(1);
      expect(exact(first) + exact(second) > exact(1)).toBe(exceeds);
      for (const phase of [6, 7] as const) {
        for (const phase4MarketAllocations of [receipts, [...receipts].reverse()]) {
          const context = {
            ...f.context, phase, productionMarketIntents: [buyer, f.seller, f.output],
            phase4MarketAllocations,
          } satisfies TickContext;
          if (exceeds) {
            expect(() => derivePhase7PostProcurementIntents(f.world, context, phase))
              .toThrow(/exceeds committed envelope/);
          } else {
            const result = derivePhase7PostProcurementIntents(f.world, context, phase);
            expect(result.residualIntents.some(row => row.intent.id === buyer.id)).toBe(false);
            expect(result.phase8MainIntents.some(row => row.id === buyer.id)).toBe(false);
            expect(result.phase8MainIntents.find(row => row.id === f.consumption.id)?.maxSpend).toBe(20);
          }
          expect(context.phase4MarketAllocations.map(row => row.quantity)).toEqual([1, 1]);
        }
      }
      expect(buyer.maxSpend).toBe(1);
      expect(f.world.shipments?.size).toBe(0);
    },
  );
});
