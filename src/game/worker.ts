import { createWorkerSession, type WorkerRequest } from "./workerProtocol";

const receive = createWorkerSession();
self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  self.postMessage(receive(data));
};
