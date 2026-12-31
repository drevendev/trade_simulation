import { generateWorld } from "./geography";
import type { Frame } from "./model";
import { advanceIndustry } from "./industry";
import { project } from "./projection";
import { advanceValley, openValley, type Land } from "./valley";

export { project };

export function createSimulation(seed: number, land: Land = generateWorld(seed), options: { industry?: boolean } = {}) {
  let world = openValley(land);
  let turn = 0;
  return (): Frame => {
    if (options.industry) {
      const result = advanceIndustry(world, turn + 1, land);
      world = result.world;
      turn++;
      return result.frame;
    }
    const result = advanceValley(world, turn + 1, land);
    world = result.world;
    turn++;
    return project(result);
  };
}
