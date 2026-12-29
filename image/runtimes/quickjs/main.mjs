/* global print -- qjs global */
// Starts the worker on QuickJS-ng's qjs, bundled with the harness and the
// package. Not with a top-level await: qjs awaits a module by running one
// pending job and then waiting for the next timer, so a check's time limit
// would expire before each scenario got through its jobs.
import * as os from "qjs:os";
import * as std from "qjs:std";
import { runWorker } from "simulated-benchmarks-worker";
import * as harness from "simulated-benchmarks-harness";

globalThis.setTimeout ??= os.setTimeout;
globalThis.clearTimeout ??= os.clearTimeout;
runWorker(
  { request: std.getenv("SIMULATED_BENCHMARKS_REQUEST"), print, collectGarbage: () => std.gc(), tick: () => new Promise((resolve) => os.setTimeout(resolve, 0)) },
  harness
).catch((error) => {
  std.err.puts(`${error?.stack ?? error}\n`);
  std.exit(1);
});
