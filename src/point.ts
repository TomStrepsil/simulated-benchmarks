import type { Runtime } from "./runtime.ts";

/** The point schema's version: an additive change keeps it, a break is a major release and a rebuild. */
export const POINT_SCHEMA_VERSION = 1;

/**
 * What makes two points comparable. Each part is recorded apart, so a
 * rebuild can say which changed.
 */
export interface Key {
  /** The simulation image: its digest when prebuilt, or the hash of its build context when built on the runner. */
  image: string;
  arch: string;
  /** The runtime simulated on: a point compares only with others of the same runtime. */
  runtime: Runtime;
  /** A hash of every file in the harness's directory, but its `node_modules`, before any build. */
  harness: string;
  /** Each package installed for the harness, as `name@version`, sorted. */
  dependencies: string[];
  /** The `prepare` hook each commit's package was made with: empty for the default. */
  prepare: string;
}

export interface Commit {
  sha: string;
  /** Its first parent, or empty for a root commit. */
  parent: string;
  /** Its place in the branch's first-parent history, from 1. */
  position: number;
  date: string;
  subject: string;
  /** The version its package declares. */
  version: string;
  /** The era whose `detect` matched it, when the harness has eras. */
  era?: string;
  /** The PR that merged it, as its subject gives it. */
  pr?: number;
}

/** The image a point was simulated in. */
export interface Image {
  /** The runtime's exact version. */
  version: string;
  valgrind: string;
  /** The image's own id, which marks a change of image on the page even where the key doesn't change. */
  id: string;
}

export interface Result {
  benchmark: string;
  scenario: string;
  /** CodSpeed's estimate of the cycles one run takes, with optimisation off, in its own scaled units. */
  cycles: number;
  instructions: number;
}

/** A scenario with no result at a commit, and why. */
export interface Gap {
  benchmark: string;
  scenario: string;
  /**
   * `unsupported`: the commit can't express it. `invalid`: it threw, didn't
   * finish, or its check failed. `simulation-failed`: it passed its check, but
   * its simulation failed, so the commit's other scenarios still have results.
   */
  reason: "unsupported" | "invalid" | "simulation-failed";
  detail: string;
}

/** One commit's simulated costs: `<sha>.json`. */
export interface Point {
  schemaVersion: typeof POINT_SCHEMA_VERSION;
  commit: Commit;
  key: Key;
  image: Image;
  measuredAt: string;
  /** Each benchmark's labels at this commit's harness. */
  benchmarks: Record<string, { labels: string[] }>;
  /** Each entry that failed to load, by subpath, with why. */
  entryFailures: Record<string, string>;
  results: Result[];
  gaps: Gap[];
}

/** A commit whose package doesn't differ from its parent's: `<sha>.package-unchanged.json`. */
export interface Unchanged {
  sha: string;
  parent: string;
}

/** A commit whose simulation failed: `<sha>.measure-failed.json`. */
export interface Failure {
  sha: string;
  position: number;
  subject: string;
  pr?: number;
  error: string;
}
