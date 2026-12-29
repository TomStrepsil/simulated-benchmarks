import { commitOf, failureOf } from "./commits.ts";
import { readManifest } from "./dependencies.ts";
import { installPackage, type InstalledHarness, type PreparedHarness } from "./harness.ts";
import { isUnsupported } from "./contract.ts";
import { POINT_SCHEMA_VERSION, type Gap, type Key, type Point, type Result } from "./point.ts";
import { preparePackage, type Prepared } from "./prepare.ts";
import { writeRecord, type CommitRecord } from "./records.ts";
import { nameOf } from "./runtime.ts";
import type { Simulator } from "./simulation/simulator.ts";

const MS_PER_MINUTE = 60_000;
const SHORT_SHA = 10;

/** One runtime to measure on: the key its points get, its simulator, where its records go and the commits it still needs. */
export interface MeasureTarget {
  key: Key;
  simulator: Simulator;
  /** Where each commit's record is written. */
  out: string;
  commits: Set<string>;
}

export interface MeasureOptions {
  repoRoot: string;
  harness: PreparedHarness;
  /** Every target's `prepare` must be the same, as each commit's package is made once for them all. */
  targets: MeasureTarget[];
  /** Newest first: every commit some target needs. */
  commits: string[];
  /** Where each commit is prepared. */
  scratch: string;
  /** Minutes after which no more commits are started. */
  budget: number;
  now?: () => number;
}

export interface MeasureSummary {
  recorded: string[];
  /** Commits not started, as the budget was spent. */
  unstarted: string[];
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const short = (sha: string) => sha.slice(0, SHORT_SHA);

/**
 * Checks every scenario natively in the image, then simulates each that passed
 * in its own process. A scenario whose simulation fails gets a
 * `simulation-failed` gap, even where it threw {@link Unsupported}: its check
 * found it supported, so that process saw something the check didn't, and the
 * gap is marked on the page and simulated again by `retry-failed`. Throws, so the commit fails, where the simulator
 * can't run at all, or where every simulation fails, as then the cause is
 * more likely the runner than the commit.
 */
async function simulateCommit(simulator: Simulator, harness: InstalledHarness) {
  const checked = await simulator.check(harness);
  const costs = await simulator.measure(harness, checked.scenarios);
  const results: Result[] = [];
  const gaps: Gap[] = [];
  checked.scenarios.forEach(({ benchmark, scenario }, index) => {
    const cost = costs[index];
    if (!(cost instanceof Error)) results.push({ benchmark, scenario, cycles: cost.cycles, instructions: cost.instructions });
    else gaps.push({ benchmark, scenario, reason: "simulation-failed", detail: isUnsupported(cost) ? `threw Unsupported, though its check passed: ${cost.message}` : cost.message });
  });
  if (checked.scenarios.length > 0 && results.length === 0) {
    throw new Error(`simulating every scenario failed:\n${gaps.map(({ benchmark, scenario, detail }) => `${benchmark}, ${scenario}: ${detail}`).join("\n")}`);
  }
  return { checked, results, gaps: [...checked.gaps, ...gaps] };
}

function logGaps(sha: string, gaps: Gap[]): void {
  for (const { benchmark, scenario, reason, detail } of gaps) console.error(`${short(sha)}: no point for ${benchmark}, ${scenario} (${reason}): ${detail}`);
}

/**
 * Records each commit, newest first, as a point or a marker for each target
 * that needs it, until `budget` minutes have passed, leaving the rest for a
 * later run. Each commit's package is made and installed once, then checked
 * and simulated on each target's runtime in turn. A commit whose package's
 * fingerprint matches its parent's gets a package-unchanged marker. One that
 * fails is marked as failed, so only a crash stops the run.
 */
export async function measureCommits(options: MeasureOptions): Promise<MeasureSummary> {
  const { repoRoot, harness, targets, scratch } = options;
  const preparation = new Set(targets.map(({ key }) => key.prepare));
  if (preparation.size > 1) throw new Error("every runtime's commits must be made with the same prepare hook");
  const [hook = ""] = preparation;
  const prepare = (sha: string) => preparePackage({ repoRoot, sha, scratch, prepare: hook });
  const now = options.now ?? Date.now;
  const started = now();
  const fingerprints = new Map<string, string | undefined>();
  /**
   * The package last made only to fingerprint a parent, kept for the next
   * commit, which is that parent when commits run newest first, so no
   * commit's package is made twice.
   */
  let kept: Prepared | undefined;
  const keep = (prepared?: Prepared) => {
    kept?.remove();
    kept = prepared;
  };
  const preparedFor = (sha: string): Prepared => {
    if (kept?.sha !== sha) return prepare(sha);
    const prepared = kept;
    kept = undefined;
    return prepared;
  };
  /** A commit's package's fingerprint, or `undefined` where its package can't be made, so a child of it counts as changed. */
  const fingerprintOf = (sha: string) => {
    if (!fingerprints.has(sha)) {
      try {
        const prepared = prepare(sha);
        keep(prepared);
        fingerprints.set(sha, prepared.fingerprint);
      } catch (error) {
        console.error(`${short(sha)}'s package can't be made, so its child counts as changed: ${messageOf(error)}`);
        fingerprints.set(sha, undefined);
      }
    }
    return fingerprints.get(sha);
  };
  /** Marks a commit as failed for a target, so it's skipped until a rebuild or a retry of failed commits. */
  const failed = (target: MeasureTarget, sha: string, error: unknown) => {
    const message = messageOf(error);
    writeRecord(target.out, sha, { kind: "failed", failure: failureOf(repoRoot, sha, message) });
    console.error(`${short(sha)}: failed on ${nameOf(target.key.runtime)}, so marked and skipped until a rebuild or a retry of failed commits: ${message}`);
  };
  const summary: MeasureSummary = { recorded: [], unstarted: [] };
  for (const [index, sha] of options.commits.entries()) {
    if (now() - started >= options.budget * MS_PER_MINUTE) {
      summary.unstarted = options.commits.slice(index);
      console.error(`The budget of ${options.budget} minutes is spent, so ${summary.unstarted.length} commit(s) are left for a later run`);
      break;
    }
    const needing = targets.filter(({ commits }) => commits.has(sha));
    const record = (target: MeasureTarget, commitRecord: CommitRecord) => writeRecord(target.out, sha, commitRecord);
    let prepared: Prepared | undefined;
    try {
      const commit = commitOf(repoRoot, sha);
      prepared = preparedFor(sha);
      fingerprints.set(sha, prepared.fingerprint);
      if (commit.parent && fingerprintOf(commit.parent) === prepared.fingerprint) {
        for (const target of needing) record(target, { kind: "unchanged", unchanged: { sha, parent: commit.parent } });
        console.error(`${short(sha)}: the package is unchanged from its parent's, so no point`);
      } else {
        const version = readManifest(prepared.unpacked).version ?? "";
        const installed = installPackage(harness, prepared);
        for (const target of needing) {
          const { simulator, key } = target;
          console.error(`${short(sha)} (${version}): simulating on ${nameOf(key.runtime)}`);
          try {
            const { checked, results, gaps } = await simulateCommit(simulator, installed);
            logGaps(sha, gaps);
            const point: Point = {
              schemaVersion: POINT_SCHEMA_VERSION,
              commit: { ...commit, version, ...(checked.era && { era: checked.era }) },
              key,
              image: { version: simulator.version, valgrind: simulator.valgrind, id: simulator.id },
              measuredAt: new Date().toISOString(),
              benchmarks: checked.benchmarks,
              entryFailures: checked.entryFailures,
              results,
              gaps
            };
            record(target, { kind: "point", point });
          } catch (error) {
            failed(target, sha, error);
          }
        }
      }
    } catch (error) {
      for (const target of needing) failed(target, sha, error);
    } finally {
      prepared?.remove();
    }
    summary.recorded.push(sha);
  }
  keep(undefined);
  return summary;
}
