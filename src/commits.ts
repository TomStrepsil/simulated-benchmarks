import { git, gitLines } from "./git.ts";
import type { Failure } from "./point.ts";

const FIELD = "\u001f";

/** Each commit's place in its first-parent history, by repository and commit: a commit's never changes. */
const positions = new Map<string, number>();

/**
 * A commit's place in its first-parent history, counting from 1 at the root.
 * One walk from a commit places every commit on its first-parent history,
 * so walking a history newest first walks it once.
 */
function positionOf(repoRoot: string, revision: string): number {
  const sha = git(repoRoot, "rev-parse", "--verify", `${revision}^{commit}`);
  const known = positions.get(`${repoRoot}\0${sha}`);
  if (known !== undefined) return known;
  const chain = gitLines(repoRoot, "rev-list", "--first-parent", sha);
  chain.forEach((commit, index) => positions.set(`${repoRoot}\0${commit}`, chain.length - index));
  return chain.length;
}

/**
 * The first-parent commits of `ref`, newest first, back to `since` inclusive,
 * or to the first commit without it. `since` must be on that history.
 */
export function firstParentCommits(repoRoot: string, ref: string, since?: string): string[] {
  const commits = gitLines(repoRoot, "rev-list", "--first-parent", ref);
  if (!since) return commits;
  const sinceSha = git(repoRoot, "rev-parse", "--verify", `${since}^{commit}`);
  const index = commits.indexOf(sinceSha);
  if (index === -1) throw new Error(`${since} isn't on the first-parent history of ${ref}`);
  return commits.slice(0, index + 1);
}

const MERGED_PR = /^Merge pull request #(\d+) |\(#(\d+)\)$/;

/** The PR a commit's subject says merged it: a merge commit's, or a squashed one's `(#123)` at its end. */
export function prOf(subject: string): number | undefined {
  const [, merged, squashed] = MERGED_PR.exec(subject.trim()) ?? [];
  return merged || squashed ? Number(merged ?? squashed) : undefined;
}

/** A commit as git describes it: what a point records, but the version and era, which measuring finds. */
export interface CommitInfo {
  sha: string;
  parent: string;
  position: number;
  date: string;
  subject: string;
  pr?: number;
}

export function commitOf(repoRoot: string, sha: string): CommitInfo {
  const [full, parents, date, subject] = git(repoRoot, "show", "-s", `--format=%H${FIELD}%P${FIELD}%cI${FIELD}%s`, sha).split(FIELD);
  const pr = prOf(subject);
  return { sha: full, parent: parents.split(" ")[0], position: positionOf(repoRoot, full), date, subject, ...(pr && { pr }) };
}

/** A commit whose simulation failed, placed in the history by git alone, since its failure may have been in reading the rest. */
export function failureOf(repoRoot: string, sha: string, error: string): Failure {
  const subject = git(repoRoot, "show", "-s", "--format=%s", sha);
  const pr = prOf(subject);
  return { sha, position: positionOf(repoRoot, sha), subject, ...(pr && { pr }), error };
}

export interface ReleaseTag {
  tag: string;
  /** The tagged commit's place in the first-parent history. */
  position: number;
}

/** Each tag matching `pattern` merged into `ref`, newest first, with its place in the first-parent history. */
export function releasesOf(repoRoot: string, ref: string, pattern: string): ReleaseTag[] {
  return gitLines(repoRoot, "tag", "--merged", ref, "--list", pattern, "--sort=-v:refname").map((tag) => ({ tag, position: positionOf(repoRoot, tag) }));
}
