import { expect, it } from "vitest";
import { generateWorld } from "./geography";
import { createSupplyShockComparison } from "./shockComparison";
import { createSimulation } from "./simulation";
import { createWorkerSession, type WorkerResponse } from "./workerProtocol";
import type { SupplyShock } from "./valley";

function paired(response: WorkerResponse) {
  if (!("comparison" in response)) throw new Error("Expected paired worker reply");
  return response;
}

it("keeps the existing classic and industry message formats and rejects an unstarted step", () => {
  const receive = createWorkerSession();
  expect(() => receive(null)).toThrow(RangeError);
  const classic = createSimulation(42);
  expect(receive(42)).toEqual(classic());
  expect(receive(null)).toEqual(classic());
  const industry = createSimulation(42, undefined, { industry: true });
  expect(receive({ seed: 42, industry: true })).toEqual(industry());
  expect(receive(null)).toEqual(industry());
}, 120_000);

it("returns a same-turn control frame and comparison, resets and preserves a session after a refused restart", () => {
  const land = generateWorld(42);
  const shock: SupplyShock = {
    city: land.towns.find(town => !town.frontier)!.id,
    good: "grain", startTurn: 2, endTurnExclusive: 4, capacityFactor: .1,
  };
  const receive = createWorkerSession();
  const control = createSimulation(42, land);
  const comparison = createSupplyShockComparison(land, shock);
  const request = { seed: 42, shock };
  for (let turn = 1; turn <= 5; turn++) {
    const reply = paired(receive(turn === 1 ? request : null));
    expect(reply.frame).toEqual(control());
    expect(reply.comparison).toEqual(comparison());
    expect(reply.frame.turn).toBe(reply.comparison.turn);
    expect(reply.comparison.phase).toBe(turn < 2 ? "before" : turn < 4 ? "shock" : "after");
    if (turn === 2) expect(() => receive({ seed: 42, shock: { ...shock, capacityFactor: NaN } })).toThrow(RangeError);
  }
  expect(paired(receive(request)).frame).toEqual(createSimulation(42, land)());
  expect(receive(42)).toEqual(createSimulation(42, land)());
}, 120_000);
