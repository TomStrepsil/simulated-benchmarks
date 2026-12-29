import { readFileSync } from "node:fs";
import path from "node:path";
import { json, repository, scratch } from "../test/repository.ts";
import { nativeSimulator } from "../test/native-simulator.ts";
import { KEY } from "../test/records.ts";
import { Unsupported } from "./contract.ts";
import { prepareHarness, type PreparedHarness } from "./harness.ts";
import { measureCommits, type MeasureOptions } from "./measure.ts";
import type { Key } from "./point.ts";
import type { Simulator } from "./simulation/simulator.ts";
import { readRecords } from "./records.ts";

const HARNESS = {
  "bench/package.json": json({ name: "bench", private: true, type: "module" }),
  "bench/index.js": `export const eras = [
  { name: "greet", detect: (entries) => typeof entries["."].greet === "function", bind: (entries) => ({ greet: entries["."].greet }) },
  { name: "hello", detect: (entries) => typeof entries["."].hello === "function", bind: (entries) => ({ greet: entries["."].hello }) }
];
export default {
  id: "greeting",
  labels: ["text"],
  scenarios: [
    { name: "short", run: (api) => api.greet("Ada"), check: (output) => { if (output !== "Hello, Ada") throw new Error(\`got \${output}\`); } },
    { name: "long", run: (api) => api.greet("Ada Lovelace"), check: (output) => { if (output !== "Hello, Ada Lovelace") throw new Error(\`got \${output}\`); } }
  ]
};
`
};

const packageFiles = (version: string, source: string) => ({
  "package.json": json({ name: "greeter", version, type: "module", exports: "./index.js", files: ["index.js"] }),
  "package-lock.json": json({ name: "greeter", version, lockfileVersion: 3, requires: true, packages: { "": { name: "greeter", version } } }),
  "index.js": source
});

describe("measureCommits", () => {
  let repo: ReturnType<typeof repository>;
  let work: ReturnType<typeof scratch>;
  let harness: PreparedHarness;
  let shas: { hello: string; docs: string; greet: string; wrong: string };
  const out = () => path.join(work.directory, "out");
  /** Measures on one runtime, with the native simulator unless another is given. */
  const measure = ({ simulator, key = KEY, out: into = out(), ...options }: Partial<Omit<MeasureOptions, "targets">> & { simulator?: Simulator; key?: Key; out?: string } = {}) => {
    const commits = options.commits ?? [shas.wrong, shas.greet, shas.docs, shas.hello];
    return measureCommits({
      repoRoot: repo.directory,
      harness,
      targets: [{ key, simulator: simulator ?? nativeSimulator(work.directory), out: into, commits: new Set(commits) }],
      commits,
      scratch: path.join(work.directory, "commits"),
      budget: 60,
      ...options
    });
  };

  beforeAll(async () => {
    repo = repository();
    work = scratch();
    const hello = repo.commit("Say hello", { ...HARNESS, ...packageFiles("1.0.0", "export const hello = (name) => `Hello, ${name}`;\n") });
    const docs = repo.commit("Document it", { "docs/notes.md": "Says hello\n", ...packageFiles("1.0.1", "export const hello = (name) => `Hello, ${name}`;\n") });
    const greet = repo.commit("[12] Rename to greet (#12)", packageFiles("2.0.0", "export const greet = (name) => `Hello, ${name}`;\n"));
    const wrong = repo.commit("Greet wrongly", packageFiles("2.1.0", "export const greet = (name) => `Hi, ${name}`;\n"));
    shas = { hello, docs, greet, wrong };
    harness = await prepareHarness({ repoRoot: repo.directory, harness: "bench", entry: "index.js", packageName: "greeter" }, path.join(work.directory, "harness"));
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterAll(() => {
    vi.restoreAllMocks();
    repo.remove();
    work.remove();
  });

  it("records a point per commit that changes the package, through each commit's era, and a marker for one that changes only its version and files it doesn't publish", async () => {
    const summary = await measure();
    const records = readRecords(out());

    expect(summary).toEqual({ recorded: [shas.wrong, shas.greet, shas.docs, shas.hello], unstarted: [] });
    expect(records.get(shas.docs)).toEqual({ kind: "unchanged", unchanged: { sha: shas.docs, parent: shas.hello } });
    expect(records.get(shas.hello)).toMatchObject({
      kind: "point",
      point: {
        commit: { version: "1.0.0", era: "hello", position: 1 },
        results: [
          { benchmark: "greeting", scenario: "short", cycles: 1000, instructions: 2000 },
          { benchmark: "greeting", scenario: "long", cycles: 1000, instructions: 2000 }
        ],
        gaps: []
      }
    });
    expect(records.get(shas.greet)).toMatchObject({ kind: "point", point: { commit: { era: "greet", pr: 12 }, key: KEY, benchmarks: { greeting: { labels: ["text"] } } } });
  });

  it("gives a scenario whose output is wrong an invalid gap, not a result", async () => {
    await measure({ commits: [shas.wrong] });

    expect(readRecords(out()).get(shas.wrong)).toMatchObject({
      kind: "point",
      point: {
        results: [],
        gaps: [
          { benchmark: "greeting", scenario: "short", reason: "invalid", detail: "got Hi, Ada" },
          { benchmark: "greeting", scenario: "long", reason: "invalid", detail: "got Hi, Ada Lovelace" }
        ]
      }
    });
  });

  it("gives a scenario that passed its check but whose simulation failed a simulation-failed gap, keeping the commit's other results", async () => {
    const simulator = nativeSimulator(work.directory, ({ scenario }) => (scenario === "long" ? new Error("exited with status 1: ENOENT") : { cycles: 1000, instructions: 2000 }));
    await measure({ commits: [shas.greet], simulator });

    expect(readRecords(out()).get(shas.greet)).toMatchObject({
      kind: "point",
      point: {
        results: [{ benchmark: "greeting", scenario: "short", cycles: 1000, instructions: 2000 }],
        gaps: [{ benchmark: "greeting", scenario: "long", reason: "simulation-failed", detail: "exited with status 1: ENOENT" }]
      }
    });
  });

  it("gives a scenario that throws Unsupported only in simulation a simulation-failed gap, as its check found it supported", async () => {
    const simulator = nativeSimulator(work.directory, ({ scenario }) => (scenario === "long" ? new Unsupported("webStream is undefined at this commit") : { cycles: 1000, instructions: 2000 }));
    await measure({ commits: [shas.greet], simulator });

    expect(readRecords(out()).get(shas.greet)).toMatchObject({
      kind: "point",
      point: {
        results: [{ scenario: "short" }],
        gaps: [{ benchmark: "greeting", scenario: "long", reason: "simulation-failed", detail: "threw Unsupported, though its check passed: webStream is undefined at this commit" }]
      }
    });
  });

  it("marks a commit as failed when every scenario's simulation fails, with the errors", async () => {
    await measure({ commits: [shas.greet], simulator: nativeSimulator(work.directory, new Error("valgrind crashed")) });

    expect(readRecords(out()).get(shas.greet)).toMatchObject({
      kind: "failed",
      failure: { sha: shas.greet, pr: 12, error: "simulating every scenario failed:\ngreeting, short: valgrind crashed\ngreeting, long: valgrind crashed" }
    });
  });

  it("marks a commit as failed when the simulator can't run at all, though some scenarios had costs", async () => {
    const simulator = nativeSimulator(work.directory, ({ scenario }) => {
      if (scenario === "long") throw new Error("the simulation container isn't running");
      return { cycles: 1000, instructions: 2000 };
    });
    await measure({ commits: [shas.greet], simulator });

    expect(readRecords(out()).get(shas.greet)).toMatchObject({ kind: "failed", failure: { error: "the simulation container isn't running" } });
  });

  it("measures a commit whose parent's package can't be made, as changed", async () => {
    const broken = packageFiles("2.2.0", "export const greet = (name) => `Hello, ${name}`;\n");
    repo.commit("Break the build", { ...broken, "package.json": json({ ...JSON.parse(broken["package.json"]), scripts: { prepublishOnly: "exit 1" } }) });
    const fixed = repo.commit("Fix the build", packageFiles("2.2.1", "export const greet = (name) => `Hello, ${name}`;\n"));
    await measure({ commits: [fixed] });

    expect(readRecords(out()).get(fixed)).toMatchObject({ kind: "point", point: { commit: { version: "2.2.1" }, results: [{ scenario: "short" }, { scenario: "long" }] } });
  });

  it("measures each commit on every runtime that needs it, each into its own records, a failure on one leaving the others", async () => {
    const deno: Key = { ...KEY, runtime: "deno", image: "sha256:deno" };
    const failing = nativeSimulator(work.directory, () => {
      throw new Error("the simulation container isn't running");
    });
    const nodeOut = path.join(work.directory, "runtimes", "node");
    const denoOut = path.join(work.directory, "runtimes", "deno");
    await measureCommits({
      repoRoot: repo.directory,
      harness,
      targets: [
        { key: KEY, simulator: nativeSimulator(work.directory), out: nodeOut, commits: new Set([shas.greet]) },
        { key: deno, simulator: failing, out: denoOut, commits: new Set([shas.greet, shas.docs]) }
      ],
      commits: [shas.greet, shas.docs],
      scratch: path.join(work.directory, "commits"),
      budget: 60
    });

    expect([...readRecords(nodeOut).keys()]).toEqual([shas.greet]);
    expect(readRecords(nodeOut).get(shas.greet)).toMatchObject({ kind: "point", point: { key: KEY } });
    expect(readRecords(denoOut).get(shas.greet)).toMatchObject({ kind: "failed", failure: { error: "the simulation container isn't running" } });
    expect(readRecords(denoOut).get(shas.docs)).toEqual({ kind: "unchanged", unchanged: { sha: shas.docs, parent: shas.hello } });
  });

  it("makes each commit's package once, keeping a parent's made for its fingerprint until the parent is measured", async () => {
    const log = path.join(work.directory, "made.log");
    const prepare = `node -p "require('./package.json').version" >> ${JSON.stringify(log)} && npm pack --silent --pack-destination "$SIMULATED_BENCHMARKS_PACK_DESTINATION" > /dev/null`;

    await measure({ key: { ...KEY, prepare }, out: path.join(work.directory, "once") });

    const made = readFileSync(log, "utf8").trim().split("\n");
    expect(made.toSorted()).toEqual(["1.0.0", "1.0.1", "2.0.0", "2.1.0"]);
  });

  it("refuses runtimes whose commits are made with different prepare hooks", async () => {
    const other: Key = { ...KEY, runtime: "bun", prepare: "npm pack" };

    await expect(
      measureCommits({
        repoRoot: repo.directory,
        harness,
        targets: [
          { key: KEY, simulator: nativeSimulator(work.directory), out: out(), commits: new Set() },
          { key: other, simulator: nativeSimulator(work.directory), out: out(), commits: new Set() }
        ],
        commits: [],
        scratch: path.join(work.directory, "commits"),
        budget: 60
      })
    ).rejects.toThrow("every runtime's commits must be made with the same prepare hook");
  });

  it("starts no more commits once the budget is spent", async () => {
    const readings = [0, 0, 60_000];
    const summary = await measure({
      commits: [shas.greet, shas.wrong],
      budget: 1,
      now: () => readings.shift() ?? 60_000,
      out: path.join(work.directory, "budget")
    });

    expect(summary).toEqual({ recorded: [shas.greet], unstarted: [shas.wrong] });
  });
});
