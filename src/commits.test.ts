import { repository } from "../test/repository.ts";
import { commitOf, failureOf, firstParentCommits, prOf, releasesOf } from "./commits.ts";

describe("commits of a repository", () => {
  let repo: ReturnType<typeof repository>;
  let shas: string[];

  beforeEach(() => {
    repo = repository();
    shas = ["Initial commit", "[1] Change (#34)", "[2] Change"].map((message) => repo.commit(message));
    repo.git("checkout", "--quiet", "-b", "side", shas[1]);
    repo.commit("On a side branch");
    repo.git("checkout", "--quiet", "main");
    repo.git("-c", "user.name=test", "-c", "user.email=test@example.test", "merge", "--quiet", "--no-ff", "--no-edit", "side");
    shas.push(repo.git("rev-parse", "HEAD"));
  });
  afterEach(() => repo.remove());

  it("lists the first-parent history newest first, without the merged branch's own commits", () => {
    expect(firstParentCommits(repo.directory, "main")).toEqual([...shas].reverse());
  });

  it("stops at since, including it", () => {
    expect(firstParentCommits(repo.directory, "main", shas[1])).toEqual([shas[3], shas[2], shas[1]]);
  });

  it("throws for a since that isn't on the first-parent history", () => {
    expect(() => firstParentCommits(repo.directory, "main", "side")).toThrow("isn't on the first-parent history of main");
  });

  it("describes a commit with its first parent and its place in the history", () => {
    expect(commitOf(repo.directory, shas[3])).toMatchObject({ sha: shas[3], parent: shas[2], position: 4, subject: "Merge branch 'side'" });
    expect(commitOf(repo.directory, shas[0]).parent).toBe("");
  });

  it("places a failed commit in the history, with its subject, PR and error", () => {
    expect(failureOf(repo.directory, shas[1], "simulating failed")).toEqual({ sha: shas[1], position: 2, subject: "[1] Change (#34)", pr: 34, error: "simulating failed" });
    expect(commitOf(repo.directory, shas[1]).pr).toBe(34);
  });

  it("lists the release tags matching the pattern, newest first, with their places", () => {
    repo.git("tag", "v1.0.0", shas[1]);
    repo.git("tag", "v1.1.0", shas[2]);
    repo.git("tag", "nightly", shas[3]);

    expect(releasesOf(repo.directory, "main", "v*")).toEqual([
      { tag: "v1.1.0", position: 3 },
      { tag: "v1.0.0", position: 2 }
    ]);
  });
});

describe("prOf", () => {
  it("reads the PR from a merge commit's subject, or a squashed commit's", () => {
    expect(prOf("Merge pull request #12 from owner/branch")).toBe(12);
    expect(prOf("Rename hello to greet (#34)")).toBe(34);
  });

  it("finds none in a subject that only mentions one", () => {
    expect(prOf("Fix the regression from #12")).toBeUndefined();
    expect(prOf("Revert (#12) and more")).toBeUndefined();
  });
});
