/**
 * The worker, the same on every runtime, bundled into the image as
 * `worker.mjs`. Each runtime adapter's `main.mjs` starts it with the
 * runtime's {@link Platform} and the harness: the harness's copy, which
 * Node, Deno and Bun resolve as it is, or a bundle of it for a runtime that
 * can't. It reads its request, then prints what it found as result lines, and
 * marks the measured run with marker lines, as the protocol says. It reads
 * and writes no files, so it runs on any runtime that can print a line.
 */
import { isUnsupported, type HarnessModule } from "../contract.ts";
import { checkScenario, checkStartOf, harnessOf, scenarioOf, type Loader, type RunnableScenario } from "./load.ts";
export { MEASURED_RUN } from "./protocol.ts";
import { resultLine, SETTLING_RUNS, START_LINE, STOP_LINE, WARM_UP_RUNS, type Request } from "./protocol.ts";

/** What a runtime adapter's `main.mjs` gives the worker. */
export interface Platform {
  /** The request, as the environment holds it. */
  request: string | undefined;
  /** Writes a line to standard output, through a call `mark.so` sees, and before the next line is printed. */
  print(line: string): void;
  /** Collects all garbage, leaving none of the collection's own work for later, or does nothing where the runtime can't be asked to. */
  collectGarbage(): void;
  /** Collects what the last few runs left, keeping the engine's inline caches, which collecting everything clears. Left out where the runtime has no such collection to ask for. */
  collectYoungGarbage?(): void;
  /** Settles from a timer of the runtime's own, or a resolved promise where it has none. */
  tick(): Promise<void>;
  /**
   * Marks the measured run's start and stop for callgrind, where the runtime
   * can't with marker lines: Bun writes with system calls of its own, which
   * `mark.so` doesn't see, so it marks with `@codspeed/core`'s addon.
   */
  mark?: { start(): void; stop(): void };
}

/** The harness, as `main.mjs` imports it: from the harness's copy, or bundled with the package. */
export interface Harness {
  module: HarnessModule<unknown>;
  packageName: string;
  load: Loader;
}

async function runOnce(run: () => unknown): Promise<void> {
  const pending = run();
  if (pending instanceof Promise) await pending;
}

/** Runs a scenario over and over, set up afresh each time, as a run may change its state. */
async function runTimes({ setUp, run }: RunnableScenario, times: number): Promise<void> {
  for (let index = 0; index < times; index++) {
    await setUp();
    await runOnce(run);
  }
}

/** Does what the platform's request asks of the harness. */
export async function runWorker(platform: Platform, { module, packageName, load }: Harness): Promise<void> {
  if (!platform.request) throw new Error("no request: the simulator gives one in the environment");
  const request = JSON.parse(platform.request) as Request;
  const loaded = await harnessOf(module, load, packageName);
  switch (request.command) {
    case "check": {
      const start = checkStartOf(loaded);
      platform.print(resultLine("check-start", start));
      const { after } = request;
      const from = after ? start.scenarios.findIndex(({ benchmark, scenario }) => benchmark === after.benchmark && scenario === after.scenario) + 1 : 0;
      for (const scenario of start.scenarios.slice(from)) platform.print(resultLine("checked", await checkScenario(loaded, scenario, request.timeLimitMs)));
      platform.print(resultLine("check-end", {}));
      break;
    }
    case "measure":
      try {
        const scenario = scenarioOf(loaded, request.benchmark, request.scenario);
        await runTimes(scenario, WARM_UP_RUNS);
        // The measured run starts from a timer of its own, not inside whatever callback of the event loop resolved the last await: on Deno that
        // callback held a different number of handles from run to run, as how much of its work had completed by then depended on real time,
        // and every garbage collection in the measured run visited them, and formatted a time that had moved on with the loop's turns.
        await platform.tick();
        platform.collectGarbage();
        await runTimes(scenario, SETTLING_RUNS);
        await scenario.setUp();
        await platform.tick();
        // What the setups left is collected here, not in the measured run.
        platform.collectYoungGarbage?.();
        if (platform.mark) platform.mark.start();
        else platform.print(START_LINE);
        await runOnce(scenario.run);
        if (platform.mark) platform.mark.stop();
        else platform.print(STOP_LINE);
      } catch (error) {
        if (!isUnsupported(error)) throw error;
        platform.print(resultLine("unsupported", { message: (error as Error).message }));
      }
      break;
    default:
      throw new Error(`${(request as { command?: string }).command ?? "no command"} isn't check or measure`);
  }
}
