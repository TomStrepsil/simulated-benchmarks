/* global os, print, printErr, gc, minorgc, quit -- SpiderMonkey shell globals */
// Starts the worker on SpiderMonkey's shell, bundled with the harness and the
// package. The shell has print, gc, minorgc and os.getenv, but no timers: a check's
// time limit is kept by the simulator instead.
import { runWorker } from "simulated-benchmarks-worker";
import * as harness from "simulated-benchmarks-harness";

globalThis.setTimeout ??= () => 0;
globalThis.clearTimeout ??= () => {};
try {
  await runWorker(
    { request: os.getenv("SIMULATED_BENCHMARKS_REQUEST"), print, collectGarbage: () => gc(), collectYoungGarbage: () => minorgc(), tick: () => Promise.resolve() },
    harness
  );
} catch (error) {
  printErr(String(error?.stack ?? error));
  quit(1);
}
