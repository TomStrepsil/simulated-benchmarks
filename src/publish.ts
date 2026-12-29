import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyRecords, type Applied, type ApplyOptions } from "./records.ts";

/** A repository to publish to: a URL or path, and a token for HTTPS. */
export interface Remote {
  url: string;
  token?: string;
}

const BOT_NAME = "github-actions[bot]";
const BOT_EMAIL = "41898282+github-actions[bot]@users.noreply.github.com";
const NOTHING_FETCHED = 128;

function gitIn(directory: string, remote: Remote, args: string[]): { status: number | null; output: string } {
  const auth = remote.token ? ["-c", `http.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${remote.token}`).toString("base64")}`] : [];
  const { status, stdout, stderr } = spawnSync("git", [...auth, ...args], { cwd: directory, encoding: "utf8" });
  return { status, output: `${stdout}${stderr}`.trim() };
}

function mustGit(directory: string, remote: Remote, args: string[]): string {
  const { status, output } = gitIn(directory, remote, args);
  if (status !== 0) throw new Error(`git ${args[0]} failed: ${output}`);
  return output;
}

/** A checkout of `branch`'s tip, or of a new orphan `branch` where it doesn't exist, in a new directory. */
export function checkoutRecords(remote: Remote, branch: string): string {
  const checkout = mkdtempSync(path.join(os.tmpdir(), "simulated-benchmarks-records-"));
  mustGit(checkout, remote, ["init", "--quiet"]);
  const fetched = gitIn(checkout, remote, ["fetch", "--quiet", "--depth=1", remote.url, `refs/heads/${branch}`]);
  if (fetched.status === 0) mustGit(checkout, remote, ["checkout", "--quiet", "-B", branch, "FETCH_HEAD"]);
  else if (fetched.status === NOTHING_FETCHED && gitIn(checkout, remote, ["ls-remote", "--exit-code", "--heads", remote.url, branch]).status === 2) {
    mustGit(checkout, remote, ["checkout", "--quiet", "--orphan", branch]);
  } else throw new Error(`fetching ${branch} failed: ${fetched.output}`);
  return checkout;
}

export interface PublishOptions extends Omit<ApplyOptions, "key" | "measured"> {
  /** Each runtime's records, with the key they were measured with. */
  runs: Pick<ApplyOptions, "key" | "measured">[];
  remote: Remote;
  branch: string;
  /** The records' directory on the branch. */
  directory: string;
  /** Writes the page into the records' directory, from the records as they are after applying. */
  writePage(directory: string): void;
  message: string;
  attempts?: number;
}

const DEFAULT_ATTEMPTS = 5;

/**
 * Commits each runtime's records and the pages to the records branch, in one
 * commit, giving how each runtime's applied. A push rejected because another
 * run published first is retried from the branch as it is then, applying the
 * records again and regenerating the pages.
 */
export function publishRecords(options: PublishOptions): Applied[] {
  const attempts = options.attempts ?? DEFAULT_ATTEMPTS;
  for (let attempt = 1; ; attempt++) {
    const checkout = checkoutRecords(options.remote, options.branch);
    try {
      const directory = path.join(checkout, options.directory);
      const applied = options.runs.map((run) => applyRecords({ ...options, ...run, directory }));
      if (applied.every(({ superseded }) => superseded)) return applied;
      options.writePage(directory);
      mustGit(checkout, options.remote, ["add", "--all"]);
      if (gitIn(checkout, options.remote, ["diff", "--cached", "--quiet"]).status === 0) return applied;
      mustGit(checkout, options.remote, ["-c", `user.name=${BOT_NAME}`, "-c", `user.email=${BOT_EMAIL}`, "commit", "--quiet", "--message", options.message]);
      const pushed = gitIn(checkout, options.remote, ["push", "--quiet", options.remote.url, `HEAD:refs/heads/${options.branch}`]);
      if (pushed.status === 0) return applied;
      if (attempt === attempts) throw new Error(`pushing ${options.branch} failed ${attempts} times: ${pushed.output}`);
      console.error(`Pushing ${options.branch} was rejected, so applying the records again to it as it is now: ${pushed.output}`);
    } finally {
      rmSync(checkout, { recursive: true, force: true });
    }
  }
}
