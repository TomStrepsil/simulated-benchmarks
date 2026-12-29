import path from "node:path";
import { buildFixture } from "../e2e/fixture.ts";
import { differences, recordProblems } from "../e2e/verify.ts";
import { prepareHarness } from "../src/harness.ts";
import { measureCommits } from "../src/measure.ts";
import { readRecords, type CommitRecord } from "../src/records.ts";
import { nativeSimulator } from "./native-simulator.ts";
import { KEY, point, result, sha } from "./records.ts";
import { scratch } from "./repository.ts";

describe("the e2e fixture", () => {
  it("gives the records the e2e run checks for, when each scenario is checked natively and given a cost", async () => {
    const work = scratch();
    const repoRoot = path.join(work.directory, "fixture");
    const shas = buildFixture(repoRoot);
    const harness = await prepareHarness({ repoRoot, harness: "bench", entry: "index.js", packageName: "e2e-greeter" }, path.join(work.directory, "harness"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const commits = [...shas.values()].reverse();
    await measureCommits({
      repoRoot,
      harness,
      targets: [{ key: KEY, simulator: nativeSimulator(work.directory), out: path.join(work.directory, "records"), commits: new Set(commits) }],
      commits,
      scratch: path.join(work.directory, "commits"),
      budget: 60
    });
    error.mockRestore();

    expect(recordProblems(readRecords(path.join(work.directory, "records")), shas)).toEqual([]);
    work.remove();
  });
});

describe("differences", () => {
  const run = (cycles: number): Map<string, CommitRecord> => new Map([[sha("a"), { kind: "point", point: point("a", 1, { results: [result("greeting", "greet", cycles)] }) }]]);

  it("finds none between runs whose points repeat", () => {
    expect(differences([run(100), run(100)])).toEqual([]);
  });

  it("names a commit whose costs differ between runs", () => {
    expect(differences([run(100), run(101)])).toEqual([`${sha("a")}: costs differ, [["greet",100,200]] and [["greet",101,202]]`]);
  });
});
