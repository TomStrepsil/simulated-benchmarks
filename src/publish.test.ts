import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { KEY, point, pointRecord, recordsOf, sha } from "../test/records.ts";
import { repository, scratch } from "../test/repository.ts";
import { publishRecords } from "./publish.ts";
import { keyId } from "./records.ts";

const commits = ["c", "b", "a"].map(sha);
const records = `performance/keys/${keyId(KEY)}`;

describe("publishRecords", () => {
  let remote: ReturnType<typeof scratch>;
  let seeding: ReturnType<typeof repository>;
  const branchFiles = () =>
    execFileSync("git", ["ls-tree", "-r", "--name-only", "gh-pages"], { cwd: remote.directory, encoding: "utf8" }).trim().split("\n").filter(Boolean);
  const publish = (writePage: (directory: string) => void, measured = recordsOf({ c: pointRecord("c") })) =>
    publishRecords({
      remote: { url: remote.directory },
      branch: "gh-pages",
      directory: "performance",
      runs: [{ key: KEY, measured }],
      planned: "2026-12-02T00:00:00Z",
      commits,
      writePage,
      message: "Performance history",
      attempts: 2
    });

  beforeEach(() => {
    remote = scratch();
    execFileSync("git", ["init", "--quiet", "--bare", remote.directory]);
    seeding = repository();
  });
  afterEach(() => {
    remote.remove();
    seeding.remove();
  });

  it("starts the records branch where there isn't one, with the records and the page", () => {
    publish((directory) => writeFileSync(path.join(directory, "index.html"), "page"));

    expect(branchFiles()).toEqual(["performance/index.html", `${records}/${sha("c")}.json`, `${records}/key.json`]);
  });

  it("applies the records again to the branch as another run left it when the push is rejected, keeping that run's records", () => {
    publish(() => {});
    let attempts = 0;
    publish(
      (directory) => {
        attempts++;
        writeFileSync(path.join(directory, "index.html"), `page ${attempts}`);
        if (attempts > 1) return;
        seeding.git("fetch", "--quiet", remote.directory, "gh-pages");
        seeding.git("checkout", "--quiet", "-B", "gh-pages", "FETCH_HEAD");
        seeding.commit("Another run", { [`${records}/${sha("a")}.json`]: JSON.stringify(point("a", 1)) });
        seeding.git("push", "--quiet", remote.directory, "gh-pages");
      },
      recordsOf({ b: pointRecord("b") })
    );

    expect(attempts).toBe(2);
    expect(branchFiles()).toEqual(expect.arrayContaining([`${records}/${sha("a")}.json`, `${records}/${sha("b")}.json`]));
    expect(execFileSync("git", ["show", "gh-pages:performance/index.html"], { cwd: remote.directory, encoding: "utf8" })).toBe("page 2");
  });

  it("commits nothing when nothing changed", () => {
    publish(() => {});
    const tip = execFileSync("git", ["rev-parse", "gh-pages"], { cwd: remote.directory, encoding: "utf8" });
    publish(() => {});

    expect(execFileSync("git", ["rev-parse", "gh-pages"], { cwd: remote.directory, encoding: "utf8" })).toBe(tip);
  });
});
