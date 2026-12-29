import { execFileSync } from "node:child_process";
import { cpSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageDirectory } from "../src/harness.ts";
import type { SimulatedCost } from "../src/simulation/callgrind.ts";
import { checkedOf, HARNESS_MODULE, REQUEST_VARIABLE, resultLines, type CheckedScenario, type CheckStart } from "../src/simulation/protocol.ts";
import type { SimulationTask, Simulator } from "../src/simulation/simulator.ts";

const WORKER = pathToFileURL(fileURLToPath(new URL("../src/simulation/worker.ts", import.meta.url))).href;

type Cost = SimulatedCost | Error;

/** A `main.mjs` for Node, as the image's adapter has, but with the worker's source and the harness's copy where they are on this machine. */
const main = (harness: string) => `
import { writeSync } from "node:fs";
import { runWorker } from ${JSON.stringify(WORKER)};
const harness = await import(${JSON.stringify(pathToFileURL(path.join(harness, HARNESS_MODULE)).href)});
await runWorker({ request: process.env.${REQUEST_VARIABLE}, print: (line) => writeSync(1, line + "\\n"), collectGarbage: () => {}, tick: () => new Promise((resolve) => setTimeout(resolve, 0)) }, harness);
`;

/**
 * A simulator that checks natively with the worker, as the image would, and
 * gives each scenario a fixed cost, or the error given, or what `cost` gives
 * for it: a `cost` that throws rejects the whole measurement, as a simulator
 * that can't run at all does.
 */
export function nativeSimulator(_scratchDirectory: string, cost: Cost | ((task: SimulationTask) => Cost) = { cycles: 1000, instructions: 2000 }): Simulator {
  return {
    version: "24.20.0",
    valgrind: "3.26.0-0codspeed14",
    id: "sha256:image",
    adapter: { name: "Node", loading: "resolved" },
    async check(harness) {
      // Natively there are no mounts, so the commit's package is copied to where the harness resolves it.
      rmSync(packageDirectory(harness), { recursive: true, force: true });
      cpSync(harness.installed, packageDirectory(harness), { recursive: true });
      const output = execFileSync(process.execPath, ["--input-type=module", "--eval", main(harness.directory)], {
        encoding: "utf8",
        cwd: harness.directory,
        env: { ...process.env, [REQUEST_VARIABLE]: JSON.stringify({ command: "check", timeLimitMs: 10_000 }) },
        stdio: ["ignore", "pipe", "ignore"]
      });
      let start: CheckStart | undefined;
      const checked: CheckedScenario[] = [];
      for (const result of resultLines(output)) {
        if (result.type === "check-start") start = result.value;
        else if (result.type === "checked") checked.push(result.value);
      }
      if (!start) throw new Error("the check printed no start");
      return checkedOf(start, checked);
    },
    async measure(_harness, tasks) {
      return tasks.map((task) => (typeof cost === "function" ? cost(task) : cost));
    },
    stop() {}
  };
}
