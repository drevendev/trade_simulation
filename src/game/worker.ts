import { createSimulation } from "./simulation";
import type { Frame } from "./model";

let next: (() => Frame) | undefined;
self.onmessage = ({ data }: MessageEvent<number | null>) => {
  if (data !== null) next = createSimulation(data);
  self.postMessage(next!());
};
