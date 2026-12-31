import { createSimulation } from "./simulation";
import type { Frame } from "./model";

let next: (() => Frame) | undefined;
self.onmessage = ({ data }: MessageEvent<number | { seed: number; industry: boolean } | null>) => {
  if (typeof data === "number") next = createSimulation(data);
  else if (data) next = createSimulation(data.seed, undefined, { industry: data.industry });
  self.postMessage(next!());
};
