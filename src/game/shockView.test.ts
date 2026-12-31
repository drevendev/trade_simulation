import { expect, it } from "vitest";
import type { Frame } from "./model";
import type { SupplyShockComparison } from "./shockComparison";
import { createShockHistory, shockReadout } from "./shockView";

const frame = (turn: number): Frame => ({ turn, markets: {}, settlements: {}, cargo: [], events: [], roadCapacity: [] });
const value = { active: true, price: 2, produced: 3, imported: 4, exported: 5, partners: ["c1"], population: 10, netMigration: 0 };
const row = (turn: number): SupplyShockComparison => ({
  turn, phase: turn < 12 ? "before" : turn < 24 ? "shock" : "after",
  control: value, experiment: { ...value, price: null, produced: 0, netMigration: -2 },
});

it("retains the exact comparison during rewind and rejects a different turn or session", () => {
  const history = createShockHistory();
  const early = history.record({ frame: frame(11), comparison: row(11) });
  const late = history.record({ frame: frame(24), comparison: row(24) });
  expect(history.observation(early)).toEqual(row(11));
  expect(history.observation(late)).toEqual(row(24));
  expect(history.observation(history.record(frame(24)))).toBeUndefined();
  expect(createShockHistory().observation(early)).toBeUndefined();
  expect(() => history.record({ frame: frame(12), comparison: row(13) })).toThrow(RangeError);
});

it("renders observed values including zero, missing price, and expiry without claiming recovery in both languages", () => {
  const fmt = (n: number) => String(n);
  const en = shockReadout(row(24), false, fmt, id => id === "c1" ? "Town" : id);
  expect(en.phase).toContain("recovery not assumed");
  expect(en.rows).toContainEqual(["Price per unit", "2", "—"]);
  expect(en.rows).toContainEqual(["Output", "3", "0"]);
  expect(en.rows).toContainEqual(["Net migration", "0", "-2"]);
  expect(en.rows).toContainEqual(["Shipment partners", "Town", "Town"]);
  const ru = shockReadout(row(12), true, fmt, id => id);
  expect(ru.phase).toBe("Шок действует");
  expect(ru.columns).toEqual(["Контроль", "Шок"]);
  expect(shockReadout(row(11), true, fmt, id => id).phase).toBe("До шока");
});
