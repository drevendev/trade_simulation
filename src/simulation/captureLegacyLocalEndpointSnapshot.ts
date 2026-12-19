/**
 * Independent, detached v1 local M4 stock observation (#798).
 * Full audit-boundary scan, not a per-transfer operation or v2 stock authority.
 * Shipment cargo, FX pools, installed capital and deposits are outside this
 * local-sale universe. No posting list or proposed closing enters this reader.
 */
import { actorRefKey, type ActorRef } from "../domain/genesisLedger";
import { exactFromNumber, assertPhysicalExactStock, type ExactStockAmount } from "../domain/exactStockAmount";
import type { WorldState } from "./worldState";

export function captureLegacyLocalEndpointSnapshot(world: WorldState): ReadonlyMap<string, ExactStockAmount> {
  const snapshot = new Map<string, ExactStockAmount>();
  const containers = new Set<object>();
  function identity(key: string, actual: string): void {
    if (typeof key !== "string" || key.trim() === "" || key !== actual) {
      throw new Error("Mismatched local snapshot registry identity");
    }
  }
  const currencies = new Set<string>();
  for (const [id, currency] of world.currencies) {
    identity(id, currency.currencyId);
    currencies.add(id);
  }
  const goods = new Set<string>();
  for (const [id, good] of Object.entries(world.definitionRegistry.goods)) {
    identity(id, good.id);
    goods.add(id);
  }
  function capture<K extends string>(
    owner: ActorRef, kind: "MONEY" | "GOOD", bucket: string, stock: ReadonlyMap<K, number>,
  ): void {
    if (containers.has(stock)) throw new Error("Aliased local stock containers");
    containers.add(stock);
    const units = kind === "MONEY" ? currencies : goods;
    for (const key of stock.keys()) {
      if (!units.has(key)) throw new Error("Unknown local snapshot stock unit: " + key);
    }
    // Registered but sparse holdings are valid zero endpoints, unlike present
    // malformed values. Dense observation catches omission even for untouched units.
    for (const unit of units) {
      const key = JSON.stringify([kind, actorRefKey(owner), bucket, unit]);
      if (snapshot.has(key)) throw new Error("Duplicate local snapshot endpoint");
      const value = stock.has(unit as K) ? stock.get(unit as K) : 0;
      if (typeof value !== "number") throw new Error("Invalid local snapshot stock");
      const amount = exactFromNumber(value);
      assertPhysicalExactStock(amount);
      snapshot.set(key, Object.freeze(amount));
    }
  }
  for (const [cohortId, cohort] of world.cohorts) {
    identity(cohortId, cohort.cohortId);
    const owner: ActorRef = { type: "COHORT", cohortId };
    capture(owner, "MONEY", "WALLET", cohort.wallet);
    capture(owner, "GOOD", "GENERAL", cohort.householdInventory);
  }
  for (const [clanId, clan] of world.clans) {
    identity(clanId, clan.clanId);
    capture({ type: "CLAN", clanId }, "MONEY", "TREASURY", clan.treasury);
  }
  for (const [stateId, state] of world.states) {
    identity(stateId, state.stateId);
    const owner: ActorRef = { type: "STATE", stateId };
    capture(owner, "MONEY", "TREASURY", state.treasury);
    capture(owner, "GOOD", "GENERAL", state.publicInventory);
  }
  for (const [productionUnitId, unit] of world.productionUnits) {
    identity(productionUnitId, unit.productionUnitId);
    const owner: ActorRef = { type: "PRODUCTION_UNIT", productionUnitId };
    capture(owner, "MONEY", "WALLET", unit.wallet);
    capture(owner, "GOOD", "INPUT", unit.inputInventory);
    capture(owner, "GOOD", "OUTPUT", unit.outputInventory);
    capture(owner, "GOOD", "INVESTMENT", unit.investmentInventory);
  }
  return new Map([...snapshot].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}
