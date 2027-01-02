import type { Frame } from "./model";
import { project } from "./projection";
import { advanceValley, openValley, type Land, type SupplyShock } from "./valley";

function observe(frame: Frame, shock: SupplyShock) {
  const town = frame.settlements[shock.city];
  const market = frame.markets[shock.city]?.[shock.good];
  if (!town || !market) throw new RangeError("Missing supply shock observation");
  const partners = new Set<string>();
  for (const cargo of frame.cargo) {
    if (cargo.good !== shock.good) continue;
    if (cargo.from === shock.city) partners.add(cargo.to);
    if (cargo.to === shock.city) partners.add(cargo.from);
  }
  return {
    active: town.state === "active",
    // A closed market has no observable current price, even if it retains one.
    price: town.state === "active" ? market.price : null,
    produced: market.produced,
    // These are closing in-transit bookings, not arrivals or local sales.
    imported: market.imported,
    exported: market.exported,
    partners: [...partners].sort(),
    netMigration: town.netMigration,
    population: town.population,
  };
}

export function compareSupplyShockFrames(control: Frame, experiment: Frame, shock: SupplyShock) {
  if (control.turn !== experiment.turn) throw new RangeError("Supply shock turns must match");
  const turn = control.turn;
  const phase = turn < shock.startTurn ? "before" :
    turn < shock.endTurnExclusive ? "shock" : "after";
  return { turn, phase, control: observe(control, shock), experiment: observe(experiment, shock) };
}

export type SupplyShockComparison = ReturnType<typeof compareSupplyShockFrames>;

// The paired experiment explicitly uses the classic valley, not the industrial
// variant. Neither trajectory receives data from the other after opening.
export function createSupplyShockSession(land: Land, settings: SupplyShock) {
  const shock = { ...settings };
  let control = openValley(land), experiment = openValley(land);
  let turn = 0;
  return () => {
    const normal = advanceValley(control, turn + 1, land);
    const disturbed = advanceValley(experiment, turn + 1, land, shock);
    const frame = project(normal);
    const comparison = compareSupplyShockFrames(frame, project(disturbed), shock);
    control = normal.world;
    experiment = disturbed.world;
    turn++;
    return { frame, comparison };
  };
}

// Keep the comparison-only API for non-atlas callers.
export function createSupplyShockComparison(land: Land, settings: SupplyShock) {
  const next = createSupplyShockSession(land, settings);
  return (): SupplyShockComparison => next().comparison;
}
