// Starts the worker on Bun, with the harness's copy, which Bun resolves as it
// is. Bun writes with system calls of its own, which mark.so doesn't see, so
// the measured run is marked with @codspeed/core's addon, which Bun loads.
/* global Bun */
import { writeSync } from "node:fs";
import { createRequire } from "node:module";
import * as harness from "/harness/simulated-benchmarks-harness.mjs";
import { MEASURED_RUN, runWorker } from "/opt/simulated-benchmarks/worker.mjs";

const { InstrumentHooks: hooks } = createRequire("/opt/simulated-benchmarks/")(`@codspeed/core/prebuilds/linux-${process.arch}/node.napi.node`);

await runWorker(
  {
    request: process.env.SIMULATED_BENCHMARKS_REQUEST,
    print: (line) => writeSync(1, `${line}\n`),
    collectGarbage: () => Bun.gc(true),
    tick: () => new Promise((resolve) => setTimeout(resolve, 0)),
    mark: {
      start: () => {
        if (!hooks.isInstrumented()) throw new Error("not running under valgrind, so nothing would be measured");
        hooks.startBenchmark();
      },
      stop: () => {
        hooks.stopBenchmark();
        hooks.setExecutedBenchmark(process.pid, MEASURED_RUN);
      }
    }
  },
  harness
);
