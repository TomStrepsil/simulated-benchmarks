const UNSUPPORTED = Symbol.for("simulated-benchmarks.unsupported");

/**
 * Thrown by a scenario, from `setup`, `run` or `check`, when the commit
 * measured can't express it. The scenario gets an `unsupported` gap there,
 * not a point. Reading a member of the bound `Api` that is `undefined` throws
 * it too, so a feature a commit doesn't have needs no era.
 */
export class Unsupported extends Error {
  constructor(message = "not supported at this commit") {
    super(message);
    this.name = "Unsupported";
  }

  get [UNSUPPORTED](): true {
    return true;
  }
}

/** Whether `error` is an {@link Unsupported}, from any copy of this package. */
export const isUnsupported = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as Record<symbol, unknown>)[UNSUPPORTED] === true;

/**
 * Each entry point's exports at a commit, by the subpath the harness declares
 * in `entries`, such as `"."` or `"./web"`: `undefined` where it failed to
 * load, such as a subpath the commit doesn't export.
 */
export type Entries = Record<string, Record<string, unknown> | undefined>;

/**
 * One shape of the package's exports that the harness drives differently,
 * binding a commit's entries onto the `Api` its benchmarks are written
 * against. `E` types the entries of this era's shape, such as
 * `{ ".": typeof import("pkg-v2") }` through a type-only aliased
 * devDependency.
 */
export interface Era<Api, E = Entries> {
  /** Names the era: the page's band. */
  name: string;
  /** Whether a commit's entries have this era's shape. */
  detect(entries: E): boolean;
  /** This era's exports as the `Api`. A member left `undefined` makes each scenario that reads it unsupported. */
  bind(entries: E): Api;
}

/**
 * One measured workload. Only `run` is measured: it runs several times to
 * warm up, then once measured, each time on a state `setup` builds afresh, so
 * it may change that state, but must otherwise repeat.
 */
export interface Scenario<Api, State = unknown, Output = unknown> {
  /** Unique within its benchmark, and stable across commits: a series on the page. */
  name: string;
  /** Unmeasured, before each run: builds what that run needs. */
  setup?(api: Api): State | Promise<State>;
  run(api: Api, state: State): Output | Promise<Output>;
  /**
   * Untimed: throws unless `output`, what `run` returned, is right. Every
   * era's output is checked against the same expectation, so a commit whose
   * output is wrong gets an `invalid` gap, not a point.
   */
  check?(output: Awaited<Output>, state: State): void | Promise<void>;
}

/** A chart on the page: a series per scenario. */
export interface Benchmark<Api> {
  /** Unique and stable across commits. */
  id: string;
  /** Groups the charts: the first label is the group, the rest title the chart. */
  labels?: string[];
  scenarios: Scenario<Api>[];
}

/**
 * The harness's `entry` module. It default-exports its benchmarks and must
 * not import the package statically: each commit's exports reach it through
 * the `Api` each era binds, or, with no `eras`, as the entries themselves.
 */
export interface HarnessModule<Api> {
  default: Benchmark<Api> | Benchmark<Api>[];
  /** The subpaths of the package to load at each commit. Absent, only `"."`. */
  entries?: string[];
  /** Newest first: the first whose `detect` matches binds a commit. Absent, the `Api` is the entries. */
  eras?: Era<Api, never>[];
}
