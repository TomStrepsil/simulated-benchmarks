import { isUnsupported, Unsupported, type Benchmark, type Entries, type HarnessModule } from "../contract.ts";
import type { CheckedScenario, CheckStart, Scenario } from "./protocol.ts";
import { withinTimeLimit } from "./time-limit.ts";

const ROOT_ENTRY = ".";

/** What the harness reaches at one commit. */
export interface LoadedHarness {
  era?: string;
  entryFailures: Record<string, string>;
  benchmarks: Benchmark<unknown>[];
  api: unknown;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The specifier of the package's entry at `subpath`, such as `"./web"`. */
export const specifierOf = (packageName: string, subpath: string) => (subpath === ROOT_ENTRY ? packageName : `${packageName}${subpath.slice(1)}`);

/**
 * `api`, throwing {@link Unsupported} on reading one of its own members that
 * is `undefined`, so a scenario that needs something the commit doesn't have
 * is a gap without the harness saying so.
 */
export function unsupportedWhereUndefined<Api>(api: Api): Api {
  if (typeof api !== "object" || api === null) return api;
  return new Proxy(api, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (value === undefined && typeof property === "string" && Object.hasOwn(target, property)) {
        throw new Unsupported(`${property} is undefined at this commit`);
      }
      return value;
    }
  });
}

function benchmarksOf(module: HarnessModule<unknown>): Benchmark<unknown>[] {
  if (module.default === undefined) throw new Error("the harness's entry has no default export of its benchmarks");
  const benchmarks = [module.default].flat();
  const ids = new Set<string>();
  for (const { id, scenarios } of benchmarks) {
    if (ids.has(id)) throw new Error(`the harness has two benchmarks with the id ${id}`);
    ids.add(id);
    const names = scenarios.map(({ name }) => name);
    const repeated = names.find((name, index) => names.indexOf(name) !== index);
    if (repeated !== undefined) throw new Error(`benchmark ${id} has two scenarios named ${repeated}`);
  }
  return benchmarks;
}

/** Loads one of the package's entries by its specifier. */
export type Loader = (specifier: string) => Promise<Record<string, unknown>>;

/**
 * The harness `module`, with each of its entries loaded by `load`, bound with
 * the first era whose `detect` matches, or used as they are with no eras.
 * Throws when no era matches. `load` is the harness copy's loader, or, for a
 * worker bundled with the harness and the package, one that imports the
 * entries bundled with it.
 */
export async function harnessOf(module: HarnessModule<unknown>, load: Loader, packageName: string): Promise<LoadedHarness> {
  const entries: Entries = {};
  const entryFailures: Record<string, string> = {};
  for (const subpath of module.entries ?? [ROOT_ENTRY]) {
    try {
      entries[subpath] = await load(specifierOf(packageName, subpath));
    } catch (error) {
      entries[subpath] = undefined;
      entryFailures[subpath] = messageOf(error);
    }
  }
  const benchmarks = benchmarksOf(module);
  if (!module.eras) return { entryFailures, benchmarks, api: unsupportedWhereUndefined(entries) };
  const era = module.eras.find(({ detect }) => detect(entries as never));
  if (!era) {
    const failures = Object.entries(entryFailures).map(([subpath, message]) => `; ${subpath} failed to load: ${message}`).join("");
    throw new Error(`no era's detect matches this commit's entries (${module.eras.map(({ name }) => name).join(", ")})${failures}`);
  }
  return { era: era.name, entryFailures, benchmarks, api: unsupportedWhereUndefined(era.bind(entries as never)) };
}

/** What a check finds before checking any scenario: the commit's era, its entries' failures, and every scenario, in order. */
export function checkStartOf(loaded: LoadedHarness): CheckStart {
  return {
    ...(loaded.era && { era: loaded.era }),
    entryFailures: loaded.entryFailures,
    benchmarks: Object.fromEntries(loaded.benchmarks.map(({ id, labels }) => [id, { labels: labels ?? [] }])),
    scenarios: loaded.benchmarks.flatMap(({ id, scenarios }) => scenarios.map(({ name }) => ({ benchmark: id, scenario: name })))
  };
}

/**
 * Sets a scenario up, runs it once and checks its output, untimed, within
 * `timeLimitMs`: one that throws {@link Unsupported} is an `unsupported` gap,
 * and one that throws anything else, or doesn't finish, an `invalid` gap.
 */
export async function checkScenario(loaded: LoadedHarness, { benchmark, scenario }: Scenario, timeLimitMs: number): Promise<CheckedScenario> {
  const found = loaded.benchmarks.find(({ id }) => id === benchmark)!.scenarios.find(({ name }) => name === scenario)!;
  try {
    await withinTimeLimit(
      (async () => {
        const state = await found.setup?.(loaded.api);
        const output = await found.run(loaded.api, state);
        await found.check?.(output, state);
      })(),
      timeLimitMs
    );
    return { benchmark, scenario };
  } catch (error) {
    return { benchmark, scenario, gap: { reason: isUnsupported(error) ? "unsupported" : "invalid", detail: messageOf(error) } };
  }
}

/** A scenario to run many times over: `run` runs it on the state `setUp` last built. */
export interface RunnableScenario {
  setUp(): Promise<void>;
  run(): unknown;
}

/** The scenario a benchmark names. */
export function scenarioOf(loaded: LoadedHarness, benchmarkId: string, scenarioName: string): RunnableScenario {
  const scenario = loaded.benchmarks.find(({ id }) => id === benchmarkId)?.scenarios.find(({ name }) => name === scenarioName);
  if (!scenario) throw new Error(`the harness has no scenario ${scenarioName} in benchmark ${benchmarkId}`);
  let state: unknown;
  return {
    setUp: async () => {
      state = await scenario.setup?.(loaded.api);
    },
    run: () => scenario.run(loaded.api, state)
  };
}
