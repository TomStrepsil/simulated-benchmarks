import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { firstParentCommits, releasesOf, type ReleaseTag } from "./commits.ts";
import { branchRef, fullSha } from "./git.ts";
import { packageNameOf, prepareHarness, type PreparedHarness } from "./harness.ts";
import { ensureImages, type ResolvedImage } from "./image.ts";
import { measureCommits, type MeasureSummary, type MeasureTarget } from "./measure.ts";
import { installRepository } from "./package-manager.ts";
import { pageOf } from "./page.ts";
import { POINT_SCHEMA_VERSION, type Key } from "./point.ts";
import { checkoutRecords, publishRecords, type Remote } from "./publish.ts";
import { keyId, KEYS, keysOfRuntime, readKeys, readRecords, rebuildLog, reasonsFor, shownHistory, unmeasured, type Applied, type RebuildLog } from "./records.ts";
import { nameOf, runtimes as allRuntimes, type Runtime } from "./runtime.ts";
import { startSimulator, type Simulator } from "./simulation/simulator.ts";

/** What decides how a commit is measured, as the options give it. */
export interface MeasurementOptions {
  repoRoot: string;
  harness: string;
  entry: string;
  /** Absent, the name in the repository's `package.json`. */
  packageName?: string;
  harnessBuild?: string;
  /** The simulation images to run, one a runtime, in the order the page lists them. */
  images: ResolvedImage[];
  /** A shell command that makes each commit's package: empty for the default. */
  prepare: string;
}

/** The harness prepared in `scratch`, which every runtime runs. */
export function prepareMeasurement(options: MeasurementOptions, scratch: string): Promise<PreparedHarness> {
  return prepareHarness(
    {
      repoRoot: options.repoRoot,
      harness: options.harness,
      entry: options.entry,
      packageName: options.packageName || packageNameOf(options.repoRoot),
      build: options.harnessBuild
    },
    path.join(scratch, "harness")
  );
}

/** The comparability key a runtime's image gives points measured with the harness. */
export const keyOf = (image: ResolvedImage, harness: PreparedHarness, prepare: string): Key => ({ image: image.key, arch: image.arch, runtime: image.runtime, ...harness.key, prepare });

/** Runs `work` in a new scratch directory outside the repository, removed after. */
export async function withScratch<R>(work: (scratch: string) => Promise<R>): Promise<R> {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "simulated-benchmarks-"));
  try {
    return await work(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export interface SimulationOptions {
  /** The commits each runtime needs, newest first. */
  commits: Map<Runtime, string[]>;
  /** Where each commit's record is written: a directory a runtime, named for it. */
  out: string;
  /** Simulations to run at once. */
  jobs: number;
  checkTimeLimitMs: number;
  /** Minutes after which no more commits are started. */
  budget: number;
  /** Where the images built are loaded from and saved to, for a cache to keep. */
  imageArchive?: string;
  /** Told whether an image was built, before simulating. */
  onImage?(built: boolean): void;
  /** In place of each image's simulator, which is then not needed: for tests. */
  simulator?: (image: ResolvedImage) => Simulator;
}

/** The commits any runtime needs, newest first, as the branch orders them. */
const unionOf = (commits: Map<Runtime, string[]>, order: string[]) => {
  const needed = new Set([...commits.values()].flat());
  return order.filter((sha) => needed.has(sha));
};

/**
 * Measures each commit any runtime needs, newest first, with the harness
 * prepared in `scratch`, in each runtime's image, which is pulled, loaded or
 * built first. `order` is every commit, newest first.
 */
async function simulate(options: MeasurementOptions, harness: PreparedHarness, scratch: string, run: SimulationOptions, order: string[]): Promise<MeasureSummary> {
  const images = options.images.filter(({ runtime }) => (run.commits.get(runtime) ?? []).length > 0);
  if (!run.simulator) {
    const { built } = ensureImages(images, run.imageArchive);
    run.onImage?.(built);
  }
  const simulators: Simulator[] = [];
  try {
    const targets: MeasureTarget[] = [];
    for (const image of images) {
      const simulator = run.simulator?.(image) ?? (await startSimulator({ image: image.ref, scratch, jobs: run.jobs, checkTimeLimitMs: run.checkTimeLimitMs }));
      simulators.push(simulator);
      targets.push({ key: keyOf(image, harness, options.prepare), simulator, out: path.join(run.out, image.runtime), commits: new Set(run.commits.get(image.runtime)) });
    }
    return await measureCommits({ repoRoot: options.repoRoot, harness, targets, commits: unionOf(run.commits, order), scratch: path.join(scratch, "commits"), budget: run.budget });
  } finally {
    for (const simulator of simulators) simulator.stop();
  }
}

/** Prepares the harness and measures each commit on every runtime, writing each runtime's records into a directory of `out` named for it. */
export function simulateCommits(options: MeasurementOptions, run: Omit<SimulationOptions, "commits"> & { commits: string[] }): Promise<MeasureSummary> {
  const commits = new Map(options.images.map(({ runtime }) => [runtime, run.commits]));
  return withScratch(async (scratch) => simulate(options, await prepareMeasurement(options, scratch), scratch, { ...run, commits }, run.commits));
}

export interface PageWriteOptions {
  title: string;
  branch: string;
  /** The runtimes whose histories are shown, in order: the first's is `index.html`. */
  runtimes: Runtime[];
  /** The branch's first-parent commits back to `since`, newest first. */
  commits: string[];
  releases: ReleaseTag[];
  repository: string;
}

/** The file a runtime's page is written to: `index.html` for the first runtime shown. */
export const pageFile = (runtime: Runtime, runtimes: Runtime[]) => (runtime === runtimes[0] ? "index.html" : `${runtime}.html`);

/**
 * Writes a page for each of `runtimes` with records into the records'
 * directory, from the records of its history shown, saying how far any
 * rebuild of it has got, each linking to the others. A page of a runtime no
 * longer shown is removed, though its records stay.
 */
export function writePage(directory: string, { title, branch, runtimes, commits, releases, repository }: PageWriteOptions): void {
  const keys = readKeys(directory);
  const shownRuntimes = runtimes.filter((runtime) => keysOfRuntime(keys, runtime).length > 0);
  const listed = shownRuntimes.length > 0 ? shownRuntimes : runtimes.slice(0, 1);
  mkdirSync(directory, { recursive: true });
  for (const runtime of allRuntimes()) {
    if (!listed.includes(runtime) || runtime === listed[0]) rmSync(path.join(directory, `${runtime}.html`), { force: true });
  }
  for (const runtime of listed) {
    const { shown, rebuilding } = shownHistory(keysOfRuntime(keys, runtime), commits.at(-1)!);
    const records = [...(shown?.records.values() ?? [])];
    const points = records.flatMap((record) => (record.kind === "point" && record.point.schemaVersion === POINT_SCHEMA_VERSION ? [record.point] : []));
    const failures = records.flatMap((record) => (record.kind === "failed" ? [record.failure] : []));
    const stage = shown && rebuilding && {
      done: commits.filter((sha) => rebuilding.records.has(sha)).length,
      total: commits.length,
      because: reasonsFor(shown, rebuilding)
    };
    const logFile = path.join(directory, rebuildLog(runtime));
    const rebuild: RebuildLog | undefined = existsSync(logFile) ? JSON.parse(readFileSync(logFile, "utf8")) : undefined;
    const others = listed.length > 1 ? listed.map((other) => ({ runtime: other, href: pageFile(other, listed), current: other === runtime })) : [];
    const html = pageOf(points, { title, branch, runtime, runtimes: others, failures, releases, repository, ...(stage && { stage }), ...(rebuild && { rebuild }) });
    writeFileSync(path.join(directory, pageFile(runtime, listed)), html);
  }
}

/** A whole run: what to measure, how, and where to publish it. */
export interface HistoryOptions extends MeasurementOptions, Omit<SimulationOptions, "commits" | "out"> {
  /** The branch whose first-parent history is measured. */
  branch: string;
  /** The oldest commit to measure: empty for the first. */
  since: string;
  remote: Remote;
  recordsBranch: string;
  recordsDirectory: string;
  retryFailed: boolean;
  title: string;
  releaseTags: string;
  /** The repository's page address, for links from the page. */
  repository: string;
  /** Where a copy of the records branch, as published, is left for Pages. */
  pages: string;
  /** Told once the records are published and copied to `pages`, even when measuring then throws. */
  onPublished?(): void;
}

/** How a run went for one runtime. */
export interface RuntimeRun extends Applied {
  runtime: Runtime;
  /** The commits whose simulation failed. */
  failed: string[];
}

export interface HistoryRun {
  runtimes: RuntimeRun[];
}

/**
 * Plans which commits of the branch each runtime needs against the records
 * branch, measures them newest first until the budget is spent, then
 * publishes every runtime's records and the pages, and copies the branch as
 * published to `pages`. The records measured are published even when
 * measuring throws, which it then throws again.
 */
export async function runHistory(options: HistoryOptions): Promise<HistoryRun> {
  const { repoRoot } = options;
  const planned = new Date().toISOString();
  installRepository(repoRoot, options.harness);
  const head = fullSha(repoRoot, branchRef(repoRoot, options.branch));
  const commits = firstParentCommits(repoRoot, head, options.since || undefined);
  const runtimes = options.images.map(({ runtime }) => runtime);
  return withScratch(async (scratch) => {
    const harness = await prepareMeasurement(options, scratch);
    const keys = new Map(options.images.map((image) => [image.runtime, keyOf(image, harness, options.prepare)]));
    const checkout = checkoutRecords(options.remote, options.recordsBranch);
    const todo = new Map<Runtime, string[]>();
    try {
      for (const [runtime, key] of keys) {
        todo.set(runtime, unmeasured(readRecords(path.join(checkout, options.recordsDirectory, KEYS, keyId(key))), commits, options.retryFailed));
        console.error(`${nameOf(runtime)}: ${todo.get(runtime)!.length} commit(s) to simulate, into ${path.posix.join(KEYS, keyId(key))}`);
      }
    } finally {
      rmSync(checkout, { recursive: true, force: true });
    }
    const out = path.join(scratch, "records");
    let failure: unknown;
    if ([...todo.values()].some((shas) => shas.length > 0)) {
      try {
        await simulate(options, harness, scratch, { ...options, commits: todo, out }, commits);
      } catch (error) {
        failure = error;
      }
    }
    const measured = new Map([...keys.keys()].map((runtime) => [runtime, readRecords(path.join(out, runtime))]));
    const releases = releasesOf(repoRoot, head, options.releaseTags);
    const applied = publishRecords({
      remote: options.remote,
      branch: options.recordsBranch,
      directory: options.recordsDirectory,
      runs: [...keys].map(([runtime, key]) => ({ key, measured: measured.get(runtime)! })),
      planned,
      commits,
      writePage: (directory) => writePage(directory, { title: options.title, branch: options.branch, runtimes, commits, releases, repository: options.repository }),
      message: `Performance history at ${head}`
    });
    const published = checkoutRecords(options.remote, options.recordsBranch);
    try {
      rmSync(options.pages, { recursive: true, force: true });
      cpSync(published, options.pages, { recursive: true, filter: (source) => path.basename(source) !== ".git" });
    } finally {
      rmSync(published, { recursive: true, force: true });
    }
    options.onPublished?.();
    if (failure) throw failure;
    return {
      runtimes: runtimes.map((runtime, index) => ({
        runtime,
        ...applied[index],
        failed: [...measured.get(runtime)!].flatMap(([sha, record]) => (record.kind === "failed" ? [sha] : []))
      }))
    };
  });
}
