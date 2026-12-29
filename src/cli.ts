#!/usr/bin/env node
/**
 * `simulated-benchmarks history [options]`
 * `simulated-benchmarks image [options]`
 * `simulated-benchmarks measure --out <directory> [options] <sha>...`
 * `simulated-benchmarks page --records <directory> [options]`
 *
 * Run from the repository whose package is measured. `history` is the
 * action's whole run on GitHub Actions: it plans which commits to simulate
 * against the records branch, simulates them, and publishes their records and
 * the pages. `image` names the simulation images, for the action to set up
 * Node and cache the images built. `measure` simulates the commits given into
 * a directory of records for each runtime, and `page` writes the pages from a
 * records directory, such as `performance/` in a checkout of `gh-pages`, both
 * locally, with the repository's dependencies installed. Simulation runs on
 * each of `--runtimes`, such as `node deno@2.9.9`, in its image for the
 * version after `@` (a line, or an exact version to build one), or else the
 * release's default line, through Docker.
 *
 * Each option can also be given as the environment variable `INPUT_<NAME>`,
 * such as `INPUT_HARNESS_BUILD`, as the action gives its inputs.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { firstParentCommits, releasesOf } from "./commits.ts";
import { branchRef, fullSha, repositoryRoot } from "./git.ts";
import { runHistory, simulateCommits, writePage, type MeasurementOptions } from "./history.ts";
import { archOf, imageArchive, imageCacheKey, resolveImage } from "./image.ts";
import { nameOf, runtimesOf } from "./runtime.ts";
import { dockerCpus } from "./simulation/simulator.ts";

const MS_PER_SECOND = 1000;
const DEFAULT_SERVER = "https://github.com";

const input = (name: string) => process.env[`INPUT_${name.replaceAll("-", "_").toUpperCase()}`]?.trim() || undefined;
const text = (name: string, fallback = "") => ({ type: "string", default: input(name) ?? fallback }) as const;
const flag = (name: string) => ({ type: "boolean", default: input(name) === "true" }) as const;

const [command, ...rest] = process.argv.slice(2);
const { values, positionals } = parseArgs({
  args: rest,
  allowPositionals: true,
  options: {
    harness: text("harness", "benchmarks"),
    entry: text("entry", "index.ts"),
    package: text("package"),
    "harness-build": text("harness-build"),
    prepare: text("prepare"),
    runtimes: text("runtimes", "node"),
    arch: text("arch", process.arch),
    branch: text("branch", "HEAD"),
    since: text("since"),
    "records-branch": text("records-branch", "gh-pages"),
    "records-directory": text("records-directory", "performance"),
    "retry-failed": flag("retry-failed"),
    jobs: text("jobs"),
    "check-timeout": text("check-timeout", "10"),
    budget: text("budget", "300"),
    title: text("title", "Performance history"),
    "release-tags": text("release-tags", "v*"),
    token: text("token"),
    out: text("out"),
    records: text("records")
  }
});

/** A whole number of at least 1, from an option, or `fallback` when it isn't given. */
function count(name: "jobs" | "check-timeout" | "budget", fallback?: number): number {
  const value = values[name];
  if (value === "" && fallback !== undefined) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw new Error(`${name} is ${value || "not given"}, not a whole number of at least 1`);
  return number;
}

function required(name: "records" | "out"): string {
  const value = values[name];
  if (!value) throw new Error(`${command} needs --${name}`);
  return value;
}

/** Sets a step output on GitHub Actions, or prints it. */
function setOutput(name: string, value: string): void {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return void console.log(`${name}=${value}`);
  const delimiter = `simulated-benchmarks-${randomUUID()}`;
  appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}

const escapeData = (text: string) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

/** Annotates the run on GitHub Actions, or else logs. */
const annotate = (level: "warning" | "error", message: string) =>
  process.env.GITHUB_ACTIONS ? console.log(`::${level}::${escapeData(message)}`) : console.error(`${level}: ${message}`);

const repoRoot = repositoryRoot(process.cwd());
const runtimes = () => runtimesOf(values.runtimes);
const images = () => runtimes().map(({ runtime, version }) => resolveImage(runtime, version, archOf(values.arch)));
const repository = process.env.GITHUB_REPOSITORY;
const server = process.env.GITHUB_SERVER_URL ?? DEFAULT_SERVER;

const measurementOptions = (): MeasurementOptions => ({
  repoRoot,
  harness: values.harness,
  entry: values.entry,
  packageName: values.package,
  harnessBuild: values["harness-build"],
  images: images(),
  prepare: values.prepare
});

const simulation = () => ({
  jobs: count("jobs", dockerCpus() ?? 1),
  checkTimeLimitMs: count("check-timeout") * MS_PER_SECOND,
  budget: count("budget")
});

async function history(): Promise<void> {
  if (!repository) throw new Error("history publishes to the repository GITHUB_REPOSITORY names, which isn't set");
  const pages = path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "simulated-benchmarks-pages");
  const run = await runHistory({
    ...measurementOptions(),
    ...simulation(),
    imageArchive: imageArchive(),
    onImage: (built) => setOutput("image-built", String(built)),
    branch: values.branch,
    since: values.since,
    remote: { url: `${server}/${repository}.git`, token: values.token },
    recordsBranch: values["records-branch"],
    recordsDirectory: values["records-directory"],
    retryFailed: values["retry-failed"],
    title: values.title,
    releaseTags: values["release-tags"],
    repository: `${server}/${repository}`,
    pages,
    onPublished: () => setOutput("pages", pages)
  });
  for (const { runtime, failed, superseded, replaced } of run.runtimes) {
    const name = nameOf(runtime);
    for (const sha of failed) annotate("warning", `${sha} failed to simulate on ${name}, so has no point; the log says why`);
    if (superseded) annotate("warning", `Another run published ${name} records measured with a newer key meanwhile, so this run's would no longer compare and were dropped`);
    if (replaced) console.error(`The ${name} records of this key reached since, so replaced those of its older keys`);
  }
}

/**
 * The exact Node version to set up on the runner, which installs and packs
 * each commit whether or not Node is simulated on: Node's, where it's one of
 * the runtimes, or else the default line's. And where and under what key the
 * Actions cache keeps the images built on the runner.
 */
function imageOutputs(): void {
  const resolved = images();
  const arch = archOf(values.arch);
  if (arch !== process.arch) throw new Error(`arch is ${arch}, but this runner is ${process.arch}, so run on an ${arch} runner or give arch ${process.arch}`);
  const node = resolved.find(({ runtime }) => runtime === "node") ?? resolveImage("node", "", arch);
  setOutput("node", node.version);
  setOutput("cache-key", imageCacheKey(resolved));
  setOutput("archive", imageArchive());
}

async function measure(): Promise<void> {
  await simulateCommits(measurementOptions(), {
    ...simulation(),
    commits: positionals.map((revision) => fullSha(repoRoot, revision)),
    out: path.resolve(required("out"))
  });
}

function page(): void {
  const head = branchRef(repoRoot, values.branch);
  writePage(path.resolve(required("records")), {
    title: values.title,
    branch: values.branch,
    runtimes: runtimes().map(({ runtime }) => runtime),
    commits: firstParentCommits(repoRoot, head, values.since || undefined),
    releases: releasesOf(repoRoot, head, values["release-tags"]),
    repository: repository ? `${server}/${repository}` : ""
  });
}

const COMMANDS: Record<string, () => void | Promise<void>> = { history, image: imageOutputs, measure, page };

try {
  const run = COMMANDS[command ?? ""];
  if (!run) throw new Error(`${command ?? "no command"} isn't one of ${Object.keys(COMMANDS).join(", ")}`);
  await run();
} catch (error) {
  if (error instanceof Error && error.stack) console.error(error.stack);
  annotate("error", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
