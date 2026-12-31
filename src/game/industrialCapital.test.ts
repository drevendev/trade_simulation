import { expect, it } from "vitest";
import { generateWorld } from "./geography";
import { addition, buildWorkshops, constructionWage, materials } from "./industrialCapital";
import type { Good } from "./model";
import { advanceValley, goodId, openValley, type Valley } from "./valley";

const land = generateWorld(42);
const firstClose = () => advanceValley(openValley(land), 1, land).world;
const shop = (world: Valley, good: Good, city = "c0") => [...world.productionUnits.values()]
  .find(u => u.seed.key === "unit:" + city + "-" + good)!;
const household = (world: Valley) => [...world.cohorts.values()].find(c => c.seed.regionKey === "region:c0")!;
const cash = (actor: { wallet: ReadonlyMap<string, number> }) => [...actor.wallet.values()][0]!;
const bundle = Object.keys(materials) as (keyof typeof materials)[];

it.each(["food", "wood", "stone", "tools"] as const)(
  "pays real suppliers and builders once and installs one %s extension", good => {
    const opening = firstClose();
    const buyer = shop(opening, good);
    const market = [...opening.markets.values()].find(m => m.seed.regionKey === buyer.seed.regionKey)!;
    const orders = new Map([["c0", good]]);
    const { world, receipts } = buildWorkshops(opening, 1, orders);
    const receipt = receipts.get("c0")!;
    const built = shop(world, good);
    expect(receipt.blocked).toBeUndefined();
    expect(built.installedCapital).toBe(buyer.installedCapital + addition);
    expect(world.definitionRegistry).toBe(opening.definitionRegistry);
    expect(world.shipments).toBe(opening.shipments);
    expect(world.lastCapitalFormationTransitionTick).toBe(1);
    expect(opening.lastCapitalFormationTransitionTick).toBe(-1);
    expect(cash(household(world)) - cash(household(opening))).toBeCloseTo(constructionWage, 9);
    let bill = constructionWage;
    for (const material of bundle) {
      const id = goodId(material);
      const seller = shop(opening, material), after = shop(world, material);
      expect(after.outputInventory.get(id)).toBe(seller.outputInventory.get(id)! - materials[material]);
      expect(built.investmentInventory.get(id)).toBe(0);
      if (material === good) {
        expect(receipt.sales[material]).toBeUndefined();
      } else {
        const cost = materials[material] * market.priceByGood.get(id)!;
        expect(receipt.sales[material]).toBe(cost);
        expect(cash(after) - cash(seller)).toBeCloseTo(cost, 9);
        bill += cost;
      }
    }
    expect(receipt.paid).toBeCloseTo(bill, 12);
    expect(cash(buyer) - cash(built)).toBeCloseTo(bill, 9);
    expect(() => buildWorkshops(world, 1, orders)).toThrow(/each canonical tick/);
  },
);

it.each(["cash", "wood", "stone", "tools"] as const)(
  "leaves every account, stock and order intact when %s is short", reason => {
    const opening = firstClose();
    const unit = shop(opening, reason === "cash" ? "food" : reason);
    const units = new Map(opening.productionUnits);
    units.set(unit.productionUnitId, reason === "cash"
      ? { ...unit, wallet: new Map() }
      : { ...unit, outputInventory: new Map(unit.outputInventory).set(goodId(reason), materials[reason] / 2) });
    const before = { ...opening, productionUnits: units };
    const snapshot = structuredClone([units, before.cohorts, before.shipments]);
    const { world, receipts } = buildWorkshops(before, 1, new Map([["c0", "food"]]));
    expect(receipts.get("c0")).toEqual({ good: "food", paid: 0, sales: {}, blocked: reason });
    expect(world).toBe(before);
    expect([world.productionUnits, world.cohorts, world.shipments]).toEqual(snapshot);
  },
);

it("refuses a transfer that cannot actually debit the supplier", () => {
  const before = firstClose();
  const seller = shop(before, "tools");
  const units = new Map(before.productionUnits);
  units.set(seller.productionUnitId, { ...seller, outputInventory: new Map([[goodId("tools"), 2 ** 60]]) });
  const snapshot = structuredClone(units);
  expect(() => buildWorkshops({ ...before, productionUnits: units }, 1, new Map([["c0", "food"]])))
    .toThrow("Unrepresentable construction stock transfer");
  expect(units).toEqual(snapshot);
});

it("keeps projects local, skips departing towns and delivers the original cargo next turn", () => {
  const before = firstClose();
  before.frontier.sites.c1!.draining = true;
  const orders = new Map<string, Good>([["c0", "food"], ["c1", "grain"], ["c2", "tools"], ["c8", "food"]]);
  const { world, receipts } = buildWorkshops(before, 1, orders);
  expect([...receipts.keys()]).toEqual(["c0", "c2"]);
  expect(shop(world, "grain", "c1")).toBe(shop(before, "grain", "c1"));
  expect(shop(world, "tools", "c2").installedCapital).toBe(shop(before, "tools", "c2").installedCapital + addition);
  const next = advanceValley(world, 2, land);
  const arrivals = next.context.transactions.filter(tx => tx.type === "SHIPMENT_DELIVERY");
  expect(arrivals).toHaveLength(before.shipments!.size);
  expect(arrivals.length).toBeGreaterThan(0);
  for (const lot of before.shipments!.values()) {
    expect(arrivals.find(tx => tx.transactionId === "tx:delivery:" + lot.id)).toMatchObject({
      quantity: lot.quantity, destination: lot.beneficialOwner, goodId: lot.goodId,
    });
  }
});
