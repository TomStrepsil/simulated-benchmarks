import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { nativeSimulator } from "../test/native-simulator.ts";
import { json, repository, scratch } from "../test/repository.ts";
import { KEY, NEW_HARNESS, point, pointRecord, recordsOf, sha, unchangedRecord } from "../test/records.ts";
import { runHistory, writePage, type HistoryOptions } from "./history.ts";
import type { Key } from "./point.ts";
import type { Runtime } from "./runtime.ts";
import { applyRecords, type CommitRecord } from "./records.ts";

describe("writePage", () => {
  let records: ReturnType<typeof scratch>;
  const page = () => readFileSync(path.join(records.directory, "index.html"), "utf8");
  const apply = (key: Key, measured: Record<string, CommitRecord>, planned: string) =>
    applyRecords({ directory: records.directory, measured: recordsOf(measured), key, planned, commits: ["c", "b", "a"].map(sha) });
  const write = (runtimes: Runtime[] = ["node"]) => writePage(records.directory, { title: "History", branch: "main", runtimes, commits: ["c", "b", "a"].map(sha), releases: [], repository: "" });
  beforeEach(() => (records = scratch()));
  afterEach(() => records.remove());

  it("draws the shown history's points, leaving out those of another schema", () => {
    apply(KEY, { a: pointRecord("a"), b: { kind: "point", point: { ...point("b", 2), schemaVersion: 2 as 1 } } }, "2026-12-01T00:00:00Z");
    write();

    expect(page()).toContain("at each of the 1 commits on <code>main</code>");
  });

  it("writes the page into a records directory that doesn't exist yet, as on a new records branch with nothing measured", () => {
    const directory = path.join(records.directory, "performance");
    writePage(directory, { title: "History", branch: "main", runtimes: ["node"], commits: [sha("a")], releases: [], repository: "" });

    expect(readFileSync(path.join(directory, "index.html"), "utf8")).toContain("<title>History</title>");
  });

  it("says how far a rebuild with a newer key has got, and why", () => {
    apply(KEY, { a: pointRecord("a"), b: pointRecord("b"), c: pointRecord("c") }, "2026-12-01T00:00:00Z");
    apply(NEW_HARNESS, { c: pointRecord("c", NEW_HARNESS), b: unchangedRecord("b") }, "2026-12-02T00:00:00Z");
    write();

    expect(page()).toContain("A rebuild is staged (the harness changed): 2 of 3 commits are measured.");
  });

  it("writes a page per runtime with records, the first at index.html, each linking the others, and removes a page no longer listed", () => {
    const deno: Key = { ...KEY, runtime: "deno", image: "sha256:deno" };
    const file = (name: string) => path.join(records.directory, name);
    apply(KEY, { a: pointRecord("a") }, "2026-12-01T00:00:00Z");
    apply(deno, { a: pointRecord("a", deno) }, "2026-12-01T00:00:00Z");
    write(["node", "deno", "bun"]);

    expect(page()).toContain('<a href="deno.html">Deno</a>');
    expect(page()).not.toContain("Bun");
    expect(readFileSync(file("deno.html"), "utf8")).toContain('<strong aria-current="page">Deno</strong>');
    expect(existsSync(file("bun.html"))).toBe(false);
    write(["node"]);
    expect(existsSync(file("deno.html"))).toBe(false);
    expect(page()).not.toContain('class="runtimes"');
  });
});

describe("runHistory", () => {
  it("simulates the branch's commits, publishes their records and the page to the records branch, and copies it for Pages", async () => {
    const project = repository();
    const first = project.commit("Greet (#1)", {
      "package.json": json({ name: "greeter", version: "1.0.0", type: "module", main: "index.js" }),
      "index.js": "export const greet = (name) => `Hello, ${name}`;\n",
      "bench/package.json": json({ name: "bench", private: true, type: "module" }),
      "bench/index.js": 'export default { id: "greeting", scenarios: [{ name: "short", run: (api) => api["."].greet("Ada") }] };\n'
    });
    const second = project.commit("Greet warmly", { "index.js": "export const greet = (name) => `Hello there, ${name}`;\n" });
    const server = scratch();
    const remote = path.join(server.directory, "records.git");
    execFileSync("git", ["init", "--quiet", "--bare", remote]);
    const run = (options: Partial<HistoryOptions> = {}) =>
      runHistory({
        repoRoot: project.directory,
        harness: "bench",
        entry: "index.js",
        images: [
          { ref: "simulated-benchmarks:none", key: "context", runtime: "node", version: "25.9.0", arch: "x64" },
          { ref: "simulated-benchmarks:deno", key: "deno-context", runtime: "deno", version: "2.9.9", arch: "x64" }
        ],
        prepare: "",
        jobs: 1,
        checkTimeLimitMs: 10_000,
        budget: 60,
        simulator: () => nativeSimulator(server.directory),
        branch: "main",
        since: "",
        remote: { url: remote },
        recordsBranch: "gh-pages",
        recordsDirectory: "performance",
        retryFailed: false,
        title: "Greeter",
        releaseTags: "v*",
        repository: "",
        pages: path.join(server.directory, "pages"),
        ...options
      });
    const branchFiles = () => execFileSync("git", ["--git-dir", remote, "ls-tree", "-r", "--name-only", "gh-pages"], { encoding: "utf8" }).trim().split("\n").sort();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const unchanged = [
      { runtime: "node", superseded: false, replaced: false, failed: [] },
      { runtime: "deno", superseded: false, replaced: false, failed: [] }
    ];
    expect(await run()).toEqual({ runtimes: unchanged });
    const keys = branchFiles().filter((file) => file.endsWith("/key.json")).map(path.posix.dirname);
    expect(keys).toHaveLength(2);
    expect(branchFiles()).toEqual([...keys.flatMap((records) => [`${records}/${first}.json`, `${records}/${second}.json`, `${records}/key.json`]), "performance/deno.html", "performance/index.html"].sort());
    expect(JSON.parse(execFileSync("git", ["--git-dir", remote, "show", `gh-pages:${keys[0]}/${first}.json`], { encoding: "utf8" })).commit.pr).toBe(1);
    expect(readFileSync(path.join(server.directory, "pages", "performance", "index.html"), "utf8")).toContain("<title>Greeter</title>");
    expect(readFileSync(path.join(server.directory, "pages", "performance", "deno.html"), "utf8")).toContain("on Deno");
    expect(existsSync(path.join(server.directory, "pages", ".git"))).toBe(false);
    await expect(run({ simulator: () => nativeSimulator(server.directory, new Error("unused")) })).resolves.toEqual({ runtimes: unchanged });
    error.mockRestore();
    project.remove();
    server.remove();
  });
});
