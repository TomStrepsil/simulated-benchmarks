import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** A scratch directory, by its real path as macOS links its temporary directory, removed by `remove`. */
export function scratch(prefix = "simulated-benchmarks-test-") {
  const directory = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
  return { directory, remove: () => rmSync(directory, { recursive: true, force: true }) };
}

/** Writes each file, by path relative to `root`, making directories as needed. */
export function writeFiles(root: string, files: Record<string, string>): void {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
}

export const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** A git repository in a scratch directory, committing as a fixed identity. */
export function repository() {
  const { directory, remove } = scratch("simulated-benchmarks-repo-");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", ...args], {
      cwd: directory,
      encoding: "utf8"
    }).trim();
  git("init", "--quiet", "--initial-branch=main");
  return {
    directory,
    git,
    remove,
    /** Writes the files and commits them with `message`, giving the commit's SHA. */
    commit(message: string, files: Record<string, string> = {}): string {
      writeFiles(directory, files);
      git("add", "--all");
      git("commit", "--quiet", "--allow-empty", "--message", message);
      return git("rev-parse", "HEAD");
    }
  };
}
