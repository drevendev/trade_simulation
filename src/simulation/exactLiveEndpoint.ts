/**
 * Read-only local endpoint identity and legacy opening decoder.
 * HANDOFF-REPAIR-M4-009 §§3, 5, 7. No second stock authority, no writes.
 */
import { actorRefKey, type ActorRef, type InventoryBucket } from "../domain/genesisLedger";
import type { CurrencyId, GoodId } from "../domain/id";
import {
  exactFromNumber, assertPhysicalExactStock, type ExactStockAmount,
} from "../domain/exactStockAmount";
import { readActorWallet, readMarketActorInventory } from "./marketSettlementTransition";
import type { WorldState } from "./worldState";

export type LocalStockEndpoint =
  | { readonly kind: "MONEY"; readonly owner: ActorRef;
      readonly bucket: "WALLET" | "TREASURY"; readonly currencyId: CurrencyId }
  | { readonly kind: "GOOD"; readonly owner: ActorRef;
      readonly bucket: InventoryBucket | "GENERAL"; readonly goodId: GoodId };

export interface ResolvedLocalStockOpening {
  readonly endpointKey: string;
  readonly opening: ExactStockAmount;
}

function requireLiveOwner(world: WorldState, owner: ActorRef): void {
  let id: string;
  let actual: string | undefined;
  switch (owner.type) {
    case "COHORT":
      id = owner.cohortId;
      actual = world.cohorts.get(owner.cohortId)?.cohortId;
      break;
    case "PRODUCTION_UNIT":
      id = owner.productionUnitId;
      actual = world.productionUnits.get(owner.productionUnitId)?.productionUnitId;
      break;
    case "STATE":
      id = owner.stateId;
      actual = world.states.get(owner.stateId)?.stateId;
      break;
    case "CLAN":
      id = owner.clanId;
      actual = world.clans.get(owner.clanId)?.clanId;
      break;
    default:
      throw new Error("Unsupported local stock owner");
  }
  if (typeof id !== "string" || id.trim() === "" || actual !== id) {
    throw new Error("Unknown or mismatched local stock owner");
  }
}

function readOpening<K>(stock: ReadonlyMap<K, number>, unit: K): ExactStockAmount {
  // Absence is zero only after validating the owner, bucket and unit. A present
  // malformed value (including undefined) must not disappear into sparse zero.
  const value = stock.has(unit) ? stock.get(unit) : 0;
  if (typeof value !== "number") throw new Error("Invalid local stock opening");
  const opening = exactFromNumber(value);
  assertPhysicalExactStock(opening);
  return opening;
}

/**
 * Resolve an existing v1 opening for migration/preflight diagnostics only.
 * Never re-decode a projected v2 balance or use this as a second mutable store.
 * A tuple encoding avoids delimiter ambiguity across owner, bucket and unit.
 * Tax beneficiary, gross authorization, shipment and FX legality are separate.
 */
export function resolveLocalStockOpening(
  world: WorldState,
  endpoint: LocalStockEndpoint,
): ResolvedLocalStockOpening {
  const { owner, bucket } = endpoint;
  requireLiveOwner(world, owner);
  let unit: string;
  let opening: ExactStockAmount;
  if (endpoint.kind === "MONEY") {
    const expected = owner.type === "STATE" || owner.type === "CLAN" ? "TREASURY" : "WALLET";
    if (bucket !== expected) throw new Error("Invalid local money bucket");
    const currency = world.currencies.get(endpoint.currencyId);
    if (typeof endpoint.currencyId !== "string" || endpoint.currencyId.trim() === "" ||
        currency === undefined || currency.currencyId !== endpoint.currencyId) {
      throw new Error("Unknown or mismatched local currency");
    }
    unit = endpoint.currencyId;
    opening = readOpening(readActorWallet(world, owner), endpoint.currencyId);
  } else if (endpoint.kind === "GOOD") {
    if (owner.type === "CLAN") throw new Error("Clan has no local goods inventory");
    if (owner.type === "PRODUCTION_UNIT"
      ? bucket !== "INPUT" && bucket !== "OUTPUT" && bucket !== "INVESTMENT"
      : bucket !== "GENERAL") {
      throw new Error("Invalid local goods bucket");
    }
    if (typeof endpoint.goodId !== "string" || endpoint.goodId.trim() === "" ||
        !Object.prototype.hasOwnProperty.call(world.definitionRegistry.goods, endpoint.goodId)) {
      throw new Error("Unknown local good");
    }
    const good = world.definitionRegistry.goods[endpoint.goodId];
    if (good === undefined || good.id !== endpoint.goodId) {
      throw new Error("Mismatched local good definition");
    }
    unit = endpoint.goodId;
    opening = readOpening(readMarketActorInventory(world, owner, endpoint.bucket), endpoint.goodId);
  } else {
    throw new Error("Unsupported local stock kind");
  }
  return Object.freeze({
    endpointKey: JSON.stringify([endpoint.kind, actorRefKey(owner), bucket, unit]),
    opening,
  });
}
