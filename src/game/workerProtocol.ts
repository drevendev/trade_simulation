import { generateWorld } from "./geography";
import type { Frame } from "./model";
import { createSupplyShockSession, type SupplyShockComparison } from "./shockComparison";
import { createSimulation } from "./simulation";
import type { SupplyShock } from "./valley";

export type WorkerRequest = number | { seed: number; industry: boolean } |
  { seed: number; shock: SupplyShock } | null;

// Legacy requests still receive a bare Frame. The opt-in experiment returns
// the same-turn control frame and its paired observation in a single message.
export type WorkerResponse = Frame | { frame: Frame; comparison: SupplyShockComparison };

export function createWorkerSession() {
  let next: (() => WorkerResponse) | undefined;
  return (data: WorkerRequest): WorkerResponse => {
    if (data === null) {
      if (!next) throw new RangeError("Simulation has not started");
      return next();
    }
    const candidate = typeof data === "number" ? createSimulation(data) :
      "shock" in data ? createSupplyShockSession(generateWorld(data.seed), data.shock) :
      createSimulation(data.seed, undefined, { industry: data.industry });
    // Commit a new session only after its first turn succeeds. A rejected
    // restart must not replace the previous trajectory.
    const first = candidate();
    next = candidate;
    return first;
  };
}
