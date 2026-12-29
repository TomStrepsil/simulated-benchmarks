// Starts the worker on Deno, with the harness's copy, which Deno resolves as
// it is. Lines go out with a write mark.so sees, before the next is printed.
import { writeSync } from "node:fs";
import v8 from "node:v8";
import * as harness from "/harness/simulated-benchmarks-harness.mjs";
import { runWorker } from "/opt/simulated-benchmarks/worker.mjs";

// V8's collections leave old pages to be swept when an allocation needs their
// memory, so whether the measured run swept one, for up to 200,000
// instructions, would depend on all that was allocated before it. Counting
// its code makes V8 finish sweeping first, collecting nothing more.
const finishSweeping = () => v8.getHeapCodeStatistics();

await runWorker(
  {
    request: process.env.SIMULATED_BENCHMARKS_REQUEST,
    print: (line) => writeSync(1, `${line}\n`),
    collectGarbage: () => {
      globalThis.gc();
      finishSweeping();
    },
    collectYoungGarbage: () => {
      globalThis.gc({ type: "minor" });
      finishSweeping();
    },
    tick: () => new Promise((resolve) => setTimeout(resolve, 0))
  },
  harness
);
