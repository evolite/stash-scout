import { parentPort } from "node:worker_threads";
import { train } from "./preferenceScorer.js";

// Worker entry: training takes ~0.5s, which would otherwise block every request while it runs.
parentPort?.on("message", (rows: Parameters<typeof train>[0]) => {
  parentPort!.postMessage(train(rows));
});
