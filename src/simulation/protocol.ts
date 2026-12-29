/**
 * The protocol between the simulator and the worker, the same on every
 * runtime. The simulator gives the worker one request, as JSON in the
 * environment variable {@link REQUEST_VARIABLE}. The worker prints its
 * results as tagged lines on standard output, which the simulator reads, and
 * marks the measured run with two more, which the preloaded `mark.so` turns
 * into callgrind's client requests and never writes. `image/mark.c` holds
 * the tag and the marker lines too: a test keeps it in step with this.
 */
import type { Gap } from "../point.ts";

/** The environment variable holding the worker's request. */
export const REQUEST_VARIABLE = "SIMULATED_BENCHMARKS_REQUEST";

/**
 * The module written into the harness's copy, whose exports are the harness's
 * entry module, the package's name and a loader of its entries, as the harness
 * would resolve them. A bundle exports the same, bundled for its runtime.
 */
export const HARNESS_MODULE = "simulated-benchmarks-harness.mjs";

/** Where every check and simulation sees the harness's copy, and a bundle of it. */
export const CONTAINER_HARNESS = "/harness";
export const CONTAINER_BUNDLE = "/bundle";

/**
 * Runs of a scenario simulated with optimisation off before garbage is
 * collected: enough for V8 to have compiled the code each run uses. Some,
 * such as a runtime's own, it compiles only once it has run for a while.
 */
export const WARM_UP_RUNS = 12;

/**
 * Runs after that collection, which clears inline caches and has V8 compile
 * some code again, before the one run measured. With one or two, some of that
 * work could still land in the measured run; by eight, what they allocated
 * could have it collect all garbage.
 */
export const SETTLING_RUNS = 4;

/** The name the measured run's part of the callgrind output is dumped with. */
export const MEASURED_RUN = "simulated-benchmarks-measured-run";

export type Request =
  /** Checks every scenario natively, or those after `after`, each within `timeLimitMs`. */
  | { command: "check"; timeLimitMs: number; after?: Scenario }
  /** Warms one scenario up and runs it once, marked, under valgrind. */
  | { command: "measure"; benchmark: string; scenario: string };

export interface Scenario {
  benchmark: string;
  scenario: string;
}

/** What a check found before checking any scenario: the commit's era, its entries' failures, and every scenario, in order. */
export interface CheckStart {
  era?: string;
  entryFailures: Record<string, string>;
  benchmarks: Record<string, { labels: string[] }>;
  scenarios: Scenario[];
}

/** One scenario checked: a gap where it failed. */
export interface CheckedScenario extends Scenario {
  gap?: Omit<Gap, "benchmark" | "scenario">;
}

/**
 * Every line the worker prints for the simulator, or `mark.so`, starts with
 * this, whose first character no other line is likely to, so `mark.so` reads
 * no other line further.
 */
export const LINE_TAG = "\x1esimulated-benchmarks:";

/** The marker lines, which `mark.so` turns into callgrind's requests. */
export const START_LINE = `${LINE_TAG}start`;
export const STOP_LINE = `${LINE_TAG}stop`;

/** The result lines, each a type and then JSON. */
export interface ResultLines {
  "check-start": CheckStart;
  checked: CheckedScenario;
  "check-end": Record<string, never>;
  /** The message of the {@link Unsupported} a measured scenario threw. */
  unsupported: { message: string };
}

export type ResultLine = { [Type in keyof ResultLines]: { type: Type; value: ResultLines[Type] } }[keyof ResultLines];

/** A result line, as the worker prints it, without its line end. */
export const resultLine = <Type extends keyof ResultLines>(type: Type, value: ResultLines[Type]) => `${LINE_TAG}${type} ${JSON.stringify(value)}`;

/** The result lines in a process's output, in order, leaving out every other line. */
export function resultLines(output: string): ResultLine[] {
  return output.split("\n").flatMap((line) => {
    if (!line.startsWith(LINE_TAG)) return [];
    const rest = line.slice(LINE_TAG.length);
    const space = rest.indexOf(" ");
    if (space === -1) return [];
    return [{ type: rest.slice(0, space), value: JSON.parse(rest.slice(space + 1)) } as ResultLine];
  });
}

/** What a whole check found: the scenarios to simulate, in order, and a gap for each of the rest. */
export interface Checked {
  era?: string;
  entryFailures: Record<string, string>;
  benchmarks: Record<string, { labels: string[] }>;
  scenarios: Scenario[];
  gaps: Gap[];
}

/** What a whole check found, from what it found first and each scenario's check, in the check's order. */
export function checkedOf({ era, entryFailures, benchmarks, scenarios }: CheckStart, checked: CheckedScenario[]): Checked {
  const ofScenario = scenarios.map((scenario) => {
    const found = checked.find((one) => one.benchmark === scenario.benchmark && one.scenario === scenario.scenario);
    if (!found) throw new Error(`the check has no result for ${scenario.benchmark}, ${scenario.scenario}`);
    return found;
  });
  return {
    ...(era && { era }),
    entryFailures,
    benchmarks,
    scenarios: ofScenario.filter(({ gap }) => !gap).map(({ benchmark, scenario }) => ({ benchmark, scenario })),
    gaps: ofScenario.flatMap(({ benchmark, scenario, gap }) => (gap ? [{ benchmark, scenario, ...gap }] : []))
  };
}
