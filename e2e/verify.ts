/**
 * Checks the records the e2e runs published for the fixture.
 *
 * `node e2e/verify.ts <fixture branch> <records branch>...`, in a clone that
 * has fetched each branch from origin: checks each records branch's records
 * on each runtime against what the fixture's history should give, and that
 * every branch's points on a runtime have the same key and costs, as
 * simulation repeats across runners.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { sameKey } from "../src/key.ts";
import { POINT_SCHEMA_VERSION, type Point } from "../src/point.ts";
import { keysOfRuntime, readKeys, type CommitRecord } from "../src/records.ts";
import { runtimes, type Runtime } from "../src/runtime.ts";

const RECORDS_DIRECTORY = "performance";

type Expected = "unchanged" | { era: string; version: string; results: string[]; gaps: Record<string, "unsupported" | "invalid"> };

/** What each fixture commit should record, by subject. */
export const EXPECTED: Record<string, Expected> = {
  "Add hello": { era: "hello", version: "1.0.0", results: ["crowd", "greet"], gaps: { shout: "unsupported" } },
  "Note how hello greets": "unchanged",
  "Rename hello to greet": { era: "greet", version: "2.0.0", results: ["crowd", "greet"], gaps: { shout: "unsupported" } },
  "Greet less formally": { era: "greet", version: "2.1.0", results: [], gaps: { crowd: "invalid", greet: "invalid", shout: "unsupported" } },
  "Greet formally again, and shout": { era: "greet", version: "2.2.0", results: ["crowd", "greet", "shout"], gaps: {} }
};

const INVALID_DETAIL = "expected Hello, Ada, got Hi, Ada";

function pointProblems(point: Point, expected: Exclude<Expected, "unchanged">): string[] {
  const problems: string[] = [];
  if (point.schemaVersion !== POINT_SCHEMA_VERSION) problems.push(`schema version ${point.schemaVersion}`);
  if (point.commit.era !== expected.era) problems.push(`era ${point.commit.era}, not ${expected.era}`);
  if (point.commit.version !== expected.version) problems.push(`version ${point.commit.version}, not ${expected.version}`);
  const results = point.results.map(({ scenario }) => scenario).sort();
  if (results.join() !== expected.results.join()) problems.push(`results for ${results.join(", ") || "nothing"}, not ${expected.results.join(", ") || "nothing"}`);
  for (const { scenario, cycles, instructions } of point.results) {
    if (!(cycles > 0 && instructions > 0)) problems.push(`${scenario} cost ${cycles} cycles and ${instructions} instructions`);
  }
  const gaps = Object.fromEntries(point.gaps.map(({ scenario, reason }) => [scenario, reason]));
  if (JSON.stringify(gaps, Object.keys(gaps).sort()) !== JSON.stringify(expected.gaps, Object.keys(expected.gaps).sort())) {
    problems.push(`gaps ${JSON.stringify(gaps)}, not ${JSON.stringify(expected.gaps)}`);
  }
  const invalid = point.gaps.find(({ reason }) => reason === "invalid");
  if (invalid && invalid.detail !== INVALID_DETAIL) problems.push(`the invalid gap says ${invalid.detail}`);
  return problems;
}

/** What's wrong with the records for the fixture's commits, whose SHAs are given by subject: empty when they're as expected. */
export function recordProblems(records: Map<string, CommitRecord>, shas: Map<string, string>): string[] {
  const problems: string[] = [];
  for (const [subject, expected] of Object.entries(EXPECTED)) {
    const record = records.get(shas.get(subject) ?? "");
    const wanted = expected === "unchanged" ? "unchanged" : "point";
    if (record?.kind !== wanted) {
      problems.push(`${subject}: ${record ? `a ${record.kind} record` : "no record"}, not a ${wanted} record${record?.kind === "failed" ? `: ${record.failure.error}` : ""}`);
    } else if (record.kind === "point" && expected !== "unchanged") {
      problems.push(...pointProblems(record.point, expected).map((problem) => `${subject}: ${problem}`));
    }
  }
  return problems;
}

/** Where the points of runs differ in key or cost, by commit: empty when they repeat. */
export function differences(runs: Map<string, CommitRecord>[]): string[] {
  const [first, ...rest] = runs;
  const costs = (point: Point) => JSON.stringify(point.results.map(({ scenario, cycles, instructions }) => [scenario, cycles, instructions]).sort());
  return [...first].flatMap(([sha, record]) =>
    record.kind !== "point"
      ? []
      : rest.flatMap((other) => {
          const point = other.get(sha);
          if (point?.kind !== "point") return [`${sha}: a point in one run only`];
          if (!sameKey(record.point.key, point.point.key)) return [`${sha}: keys differ`];
          return costs(record.point) === costs(point.point) ? [] : [`${sha}: costs differ, ${costs(record.point)} and ${costs(point.point)}`];
        })
  );
}

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 30 }).trim();

/** Each runtime's records on a records branch, which must have one key and a page for every runtime, the first's at index.html. */
function publishedRecords(branch: string): Map<Runtime, Map<string, CommitRecord>> {
  const directory = mkdtempSync(path.join(os.tmpdir(), "simulated-benchmarks-e2e-"));
  try {
    execFileSync("tar", ["-x", "-C", directory], { input: execFileSync("git", ["archive", `origin/${branch}`, RECORDS_DIRECTORY]) });
    const records = path.join(directory, RECORDS_DIRECTORY);
    const keys = readKeys(records);
    return new Map(
      runtimes().map((runtime, index) => {
        if (!existsSync(path.join(records, index === 0 ? "index.html" : `${runtime}.html`))) throw new Error(`${branch} has no page for ${runtime}`);
        const ofRuntime = keysOfRuntime(keys, runtime);
        if (ofRuntime.length !== 1) throw new Error(`${branch} has records of ${ofRuntime.length} keys for ${runtime}, not one`);
        return [runtime, ofRuntime[0].records];
      })
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [fixture, ...branches] = process.argv.slice(2);
  const shas = new Map(
    git("log", "--first-parent", "--format=%H %s", `origin/${fixture}`)
      .split("\n")
      .map((line) => [line.slice(line.indexOf(" ") + 1), line.slice(0, line.indexOf(" "))] as [string, string])
  );
  const runs = branches.map(publishedRecords);
  const problems = runtimes().flatMap((runtime) => {
    const ofRuntime = runs.map((run) => run.get(runtime)!);
    return [
      ...branches.flatMap((branch, index) => recordProblems(ofRuntime[index], shas).map((problem) => `${branch}, ${runtime}: ${problem}`)),
      ...differences(ofRuntime).map((difference) => `${runtime}: ${difference}`)
    ];
  });
  for (const problem of problems) console.log(`::error title=E2E::${problem}`);
  if (problems.length > 0) process.exitCode = 1;
  else {
    console.log(`The records of ${branches.join(" and ")} are as expected, with the same costs on each runtime:`);
    for (const runtime of runtimes()) {
      for (const [subject, sha] of shas) {
        const record = runs[0].get(runtime)!.get(sha);
        if (record?.kind !== "point") continue;
        for (const { scenario, instructions, cycles } of record.point.results) console.log(`  ${runtime}, ${subject}, ${scenario}: ${instructions} instructions, ${cycles} cycles`);
      }
    }
  }
}
