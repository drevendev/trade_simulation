import { describe, expect, it } from "vitest";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import { exactFromNumber } from "../domain/exactStockAmount";
import type { GoodId } from "../domain/id";
import { buildInitialWorld } from "./worldState";
import { splitExactPaidSale } from "./exactPaidSaleAmounts";
import { stageExactPaidSalePostings } from "./exactPaidSalePostings";
import { resolveLocalStockOpening } from "./exactLiveEndpoint";
import { preflightExactEndpointChanges } from "./exactEndpointPreflight";
import { reserveMarketSettlementIdentity } from "./marketSettlement";
import { assertNewPaidSaleJournalIdentities } from "./exactJournalIdentityPreflight";
import { projectExactPaidSaleReceipts } from "./exactPaidSaleReceiptProjection";
import { assertExactJournalLegMultiset } from "./exactJournalLegMultiset";
import { assertExactEndpointDeltaReconciliation } from "./exactEndpointDeltaReconciliation";
import { captureLegacyLocalEndpointSnapshot } from "./captureLegacyLocalEndpointSnapshot";

// Independent physical observations on a real baseline fixture; no live
// publication, authorization, schema migration or exact journal reconstruction.
function fixture(gross = 10, tax = 3, initialBuyer = 16, initialSeller = 1,
  finalBuyer = 9, finalSeller = 8) {
  const base = buildInitialWorld(baselineScenario, baselineDefinitionPack,
    createDefaultSimulationConfig(), 42);
  const [stateId, state] = [...base.states][0]!;
  const [productionUnitId, unit] = [...base.productionUnits][0]!;
  const currencyId = [...base.currencies.keys()][0]!;
  const goodId = Object.keys(base.definitionRegistry.goods)[0]! as GoodId;
  const regionId = [...base.regions.keys()][0]!;
  const buyer = { type: "STATE" as const, stateId };
  const seller = { type: "PRODUCTION_UNIT" as const, productionUnitId };
  function physical(buyerMoney: number, sellerMoney: number, buyerGoods: number, sellerGoods: number) {
    const states = new Map(base.states);
    states.set(stateId, { ...state, treasury: new Map(state.treasury).set(currencyId, buyerMoney),
      publicInventory: new Map(state.publicInventory).set(goodId, buyerGoods) });
    const productionUnits = new Map(base.productionUnits);
    productionUnits.set(productionUnitId, { ...unit, wallet: new Map(unit.wallet).set(currencyId, sellerMoney),
      outputInventory: new Map(unit.outputInventory).set(goodId, sellerGoods) });
    return { ...base, states, productionUnits };
  }
  const opening = physical(initialBuyer, initialSeller, 0, 4);
  const closing = physical(finalBuyer, finalSeller, 2, 2);
  const legs = stageExactPaidSalePostings({ buyer, seller, buyerBucket: "GENERAL",
    sellerBucket: "OUTPUT", currencyId, goodId, amounts: splitExactPaidSale(gross, tax, 2),
    taxBeneficiaryStateId: stateId, resolvedDestinationStateId: stateId });
  const before = captureLegacyLocalEndpointSnapshot(opening);
  const after = captureLegacyLocalEndpointSnapshot(closing);
  const resolved = legs.map(leg => ({ ...resolveLocalStockOpening(opening, leg), delta: leg.delta }));
  const changes = preflightExactEndpointChanges(before, resolved);
  type IdentityInput = Parameters<typeof reserveMarketSettlementIdentity>[0];
  const ids = reserveMarketSettlementIdentity({
    pass: "MAIN", regionId, goodId, marketCurrencyId: currencyId,
    marketId: "diagnostic-market" as IdentityInput["marketId"],
    sellerIntentId: "diagnostic-seller" as IdentityInput["sellerIntentId"],
    buyerIntentId: "diagnostic-buyer" as IdentityInput["buyerIntentId"],
    id: "diagnostic-sale" as IdentityInput["id"],
  }, 1, 8, 0, true);
  const receipts = projectExactPaidSaleReceipts(legs, { buyer, seller, buyerInventoryBucket: "GENERAL",
    sellerInventoryBucket: "OUTPUT", marketCurrencyId: currencyId, goodId, regionId,
    destinationStateId: stateId, sellerNetUnitPrice: (gross-tax)/2 }, ids, 1, 8);
  // Synthetic leg attribution is solely for this multiset interface test.
  const attributed = resolved.map((leg, i) => ({ endpointKey: leg.endpointKey, delta: leg.delta,
    transactionId: i === 2 ? ids.consumptionTaxTransactionId! : ids.marketSaleTransactionId,
    bundleId: ids.bundleId, tick: 1, phase: 8, reason: i === 2 ? "tax" : "sale" }));
  return { before, after, resolved, changes, ids, receipts, attributed, opening,
    closing, currencyId, goodId, stateId, productionUnitId };
}

describe("pinned exact posting component composition diagnostic (#1346)", () => {
  it("composes all ten seams on independently constructed representable physical stocks", () => {
    const f = fixture();
    for (const leg of f.resolved) expect(f.before.get(leg.endpointKey)).toEqual(leg.opening);
    expect(f.changes).toHaveLength(4);
    for (const change of f.changes) expect(f.after.get(change.endpointKey)).toEqual(change.closing);
    expect(f.ids.nextOrdinal).toBe(2);
    expect(f.receipts.map(r => [r.type, r.moneyAmount])).toEqual([["MARKET_SALE", 7], ["CONSUMPTION_TAX", 3]]);
    expect(f.receipts[1]?.originatingTransactionId).toBe(f.ids.marketSaleTransactionId);
    assertNewPaidSaleJournalIdentities([], [f.ids]);
    const key = (kind: string, owner: string, bucket: string, asset: string) =>
      JSON.stringify([kind, owner, bucket, asset]);
    const expected = [
      [key("MONEY", "STATE:"+f.stateId, "TREASURY", f.currencyId), -10],
      [key("MONEY", "PU:"+f.productionUnitId, "WALLET", f.currencyId), 7],
      [key("MONEY", "STATE:"+f.stateId, "TREASURY", f.currencyId), 3],
      [key("GOOD", "PU:"+f.productionUnitId, "OUTPUT", f.goodId), -2],
      [key("GOOD", "STATE:"+f.stateId, "GENERAL", f.goodId), 2],
    ] as const;
    assertExactJournalLegMultiset(expected.map(([endpointKey, amount], i) => ({
      endpointKey, delta: exactFromNumber(amount),
      transactionId: i === 2 ? f.ids.consumptionTaxTransactionId! : f.ids.marketSaleTransactionId,
      bundleId: f.ids.bundleId, tick: 1, phase: 8, reason: i === 2 ? "tax" : "sale",
    })), [...f.attributed].reverse());
    assertExactEndpointDeltaReconciliation(f.before, f.after, f.resolved);
    expect(captureLegacyLocalEndpointSnapshot(f.opening)).toEqual(f.before);
    expect(captureLegacyLocalEndpointSnapshot(f.closing)).toEqual(f.after);
  });

  it("rejects omitted journal legs and reused journal identities", () => {
    const f = fixture();
    expect(() => assertExactJournalLegMultiset(f.attributed, f.attributed.slice(1))).toThrow(/Missing exact journal leg/);
    expect(() => assertNewPaidSaleJournalIdentities(f.receipts, [f.ids])).toThrow(/Reused paid-sale bundle ID/);
    expect(() => assertExactEndpointDeltaReconciliation(f.before, f.after, f.resolved.slice(1))).toThrow(/Exact endpoint delta mismatch/);
    assertExactJournalLegMultiset(f.attributed, f.attributed);
    assertExactEndpointDeltaReconciliation(f.before, f.after, f.resolved);
  });

  it("detects unrelated physical stock drift even with otherwise valid legs", () => {
    const f = fixture();
    const [clanId, clan] = [...f.closing.clans][0]!;
    const clans = new Map(f.closing.clans);
    const treasury = new Map(clan.treasury);
    treasury.set(f.currencyId, (treasury.get(f.currencyId) ?? 0) === 0 ? 1 : 0);
    clans.set(clanId, { ...clan, treasury });
    const drift = captureLegacyLocalEndpointSnapshot({ ...f.closing, clans });
    expect(() => assertExactEndpointDeltaReconciliation(f.before, drift, f.resolved)).toThrow(/Exact endpoint delta mismatch/);
    assertExactEndpointDeltaReconciliation(f.before, f.after, f.resolved);
  });

  it("does not mistake rounded legacy decimal balances for exact authority", () => {
    const f = fixture(0.3, 0.1, 1, 0, 0.8, 0.2);
    expect(() => assertExactEndpointDeltaReconciliation(f.before, f.after, f.resolved)).toThrow(/Exact endpoint delta mismatch/);
    expect(captureLegacyLocalEndpointSnapshot(f.opening)).toEqual(f.before);
  });
});
