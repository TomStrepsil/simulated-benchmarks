// Starts the worker on workerd, bundled with the harness and the package:
// `workerd test` calls the test handler, and the config binds the request.
import { runWorker } from "simulated-benchmarks-worker";
import * as harness from "simulated-benchmarks-harness";

export default {
  async test(controller, env) {
    await runWorker(
      {
        request: env.SIMULATED_BENCHMARKS_REQUEST,
        print: (line) => console.log(line),
        // Neither finishes V8's sweeping, as Node's and Deno's do: workerd's v8.getHeapCodeStatistics() is a stub.
        collectGarbage: () => globalThis.gc(),
        collectYoungGarbage: () => globalThis.gc({ type: "minor" }),
        tick: () => new Promise((resolve) => setTimeout(resolve, 0))
      },
      harness
    );
  }
};
