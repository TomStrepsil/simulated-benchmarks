import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";

const GIT_BUFFER = 1 << 30;

/** Runs git in `cwd`, giving its trimmed output. */
export const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: GIT_BUFFER }).trim();

/** The lines git prints, without empty ones. */
export const gitLines = (cwd: string, ...args: string[]) => git(cwd, ...args).split("\n").filter(Boolean);

/** The full SHA of the commit `revision` names. */
export const fullSha = (repoRoot: string, revision: string) => git(repoRoot, "rev-parse", "--verify", `${revision}^{commit}`);

/** Whether `revision` names a commit in the repository. */
export const isCommit = (repoRoot: string, revision: string) =>
  spawnSync("git", ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`], { cwd: repoRoot }).status === 0;

/** A branch as the checkout has it: its remote-tracking ref, as a checkout of another branch has no local one. */
export function branchRef(repoRoot: string, branch: string): string {
  const tracking = `refs/remotes/origin/${branch}`;
  return isCommit(repoRoot, tracking) ? tracking : branch;
}

/** The repository's top level, from any directory in it. */
export const repositoryRoot = (cwd: string) => git(cwd, "rev-parse", "--show-toplevel");

/** `revision`'s tree, written into `into`. */
export function extractCommit(repoRoot: string, revision: string, into: string): void {
  mkdirSync(into, { recursive: true });
  const archive = execFileSync("git", ["archive", revision], { cwd: repoRoot, maxBuffer: GIT_BUFFER });
  execFileSync("tar", ["-x", "-C", into], { input: archive });
}
