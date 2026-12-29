import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readManifest, type Manifest } from "./dependencies.ts";

/** Yarn's own name for its first major version, whose lockfile and flags differ from its later ones. */
export type Manager = "npm" | "pnpm" | "yarn-classic" | "yarn";

const YARN_CLASSIC_LOCKFILE_HEADER = "# yarn lockfile v1";
const OUTPUT_LIMIT_BYTES = 1 << 30;
const PACKED_TARBALL = "package.tgz";

/** The package manager a directory's lockfile is for, npm when it has none. */
export function detectManager(directory: string): Manager {
  if (existsSync(path.join(directory, "pnpm-lock.yaml"))) return "pnpm";
  const yarnLock = path.join(directory, "yarn.lock");
  if (existsSync(yarnLock)) return readFileSync(yarnLock, "utf8").includes(YARN_CLASSIC_LOCKFILE_HEADER) ? "yarn-classic" : "yarn";
  return "npm";
}

const hasNpmLockfile = (directory: string) => ["package-lock.json", "npm-shrinkwrap.json"].some((file) => existsSync(path.join(directory, file)));

/** The arguments that install a directory's dependencies as its lockfile resolved them, or as declared without one. */
export function installArguments(manager: Manager, directory: string): string[] {
  switch (manager) {
    case "pnpm":
      return ["pnpm", "install", "--frozen-lockfile"];
    case "yarn-classic":
      return ["yarn", "install", "--frozen-lockfile"];
    case "yarn":
      return ["yarn", "install", "--immutable"];
    case "npm":
      return hasNpmLockfile(directory) ? ["npm", "ci", "--no-audit", "--no-fund"] : ["npm", "install", "--no-audit", "--no-fund"];
  }
}

const binaryOf = (manager: Manager) => (manager === "yarn-classic" ? "yarn" : manager);

/** The arguments that run a directory's `script`. */
export const runArguments = (manager: Manager, script: string) => [binaryOf(manager), "run", script];

/** The arguments that pack a directory's package into `destination`. */
export function packArguments(manager: Manager, destination: string): string[] {
  switch (manager) {
    case "pnpm":
      return ["pnpm", "pack", "--pack-destination", destination];
    case "yarn-classic":
      return ["yarn", "pack", "--filename", path.join(destination, PACKED_TARBALL)];
    case "yarn":
      return ["yarn", "pack", "--out", path.join(destination, PACKED_TARBALL)];
    case "npm":
      return ["npm", "pack", "--pack-destination", destination];
  }
}

/**
 * Runs `file` in `directory`, giving its stdout. Its output is written to
 * stderr only if it fails, which throws an error naming the command alone, so
 * a failure's record stays short.
 */
function outputOnFailure(file: string, args: string[], directory: string, env: NodeJS.ProcessEnv): string {
  const { status, stdout, stderr, error } = spawnSync(file, args, {
    cwd: directory,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env,
    maxBuffer: OUTPUT_LIMIT_BYTES
  });
  if (error) throw error;
  if (status === 0) return stdout;
  process.stderr.write(stdout + stderr);
  throw new Error(`Command failed: ${[file, ...args].join(" ")}`);
}

const COREPACK_ENV = { COREPACK_ENABLE_DOWNLOAD_PROMPT: "0", COREPACK_ENABLE_STRICT: "0" };
/** Each package manager's binaries, which corepack runs at a version given as `<binary>@<version>`. */
const BINARIES: Record<string, string[]> = { npm: ["npm", "npx"], pnpm: ["pnpm", "pnpx"], yarn: ["yarn", "yarnpkg"] };
/** A version corepack takes as it is, with any prerelease and build, such as a `+sha512.<hash>` it checks. */
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SHIMS_PREFIX = "package-manager-";

const devEngineVersion = ({ devEngines }: Manifest, binary: string) => [devEngines?.packageManager ?? []].flat().find(({ name }) => name === binary)?.version?.trim();

/** The version of `binary` a manifest pins: its `packageManager`'s, where that names `binary`, else one its `devEngines` gives exactly. */
export function pinnedVersion(manifest: Manifest, binary: string): string | undefined {
  const [named, version] = manifest.packageManager?.split(/@(.*)/s) ?? [];
  if (named === binary && version) return version;
  const asked = devEngineVersion(manifest, binary);
  return asked && EXACT_VERSION.test(asked) ? asked : undefined;
}

const defaultVersions = new Map<string, string>();

/** The version corepack runs where nothing asks for one, asked once a run, in an empty directory so no manifest picks it. */
function corepackDefault(binary: string): string {
  const known = defaultVersions.get(binary);
  if (known) return known;
  const empty = mkdtempSync(path.join(os.tmpdir(), "corepack-default-"));
  try {
    const version = execFileSync("corepack", [binary, "--version"], { cwd: empty, env: { ...process.env, ...COREPACK_ENV }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    defaultVersions.set(binary, version);
    return version;
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
}

const fallbacksSaid = new Set<string>();

/**
 * The version of `binary` to run for `directory`: the one its manifest pins,
 * else corepack's default, whatever range its `devEngines` gives, which
 * corepack refuses. The log says so, once a run for each range, as a package
 * manager may refuse to run outside it.
 */
function versionFor(directory: string, binary: string): string {
  const manifest = readManifest(directory);
  const pinned = pinnedVersion(manifest, binary);
  if (pinned) return pinned;
  const version = corepackDefault(binary);
  const range = devEngineVersion(manifest, binary);
  const fallback = `package.json pins no exact version of ${binary}${range ? `, but devEngines asks for ${range}` : ""}, so running corepack's default, ${version}`;
  if (!fallbacksSaid.has(fallback)) {
    fallbacksSaid.add(fallback);
    console.error(fallback);
  }
  return version;
}

/** Writes a script per binary of `binary`'s package manager that runs it at `version` through corepack. */
function writeShims(directory: string, binary: string, version: string): void {
  for (const name of BINARIES[binary] ?? [binary]) {
    writeFileSync(path.join(directory, name), `#!/bin/sh\nexec corepack '${name}@${version}' "$@"\n`, { mode: 0o755 });
  }
}

/**
 * Runs a package manager through corepack, at the version {@link versionFor}
 * gives for `directory`, with its output on stderr only if it fails. That
 * version's binaries come first on `PATH` meanwhile, so a lifecycle script
 * that calls the package manager again, such as a `prepack` that runs
 * `npm run build`, gets the same version, not whichever is installed, which
 * `devEngines` may refuse.
 */
export function corepack(directory: string, [binary, ...args]: string[]): void {
  const version = versionFor(directory, binary);
  const shims = mkdtempSync(path.join(os.tmpdir(), SHIMS_PREFIX));
  try {
    writeShims(shims, binary, version);
    outputOnFailure("corepack", [`${binary}@${version}`, ...args], directory, { ...process.env, ...COREPACK_ENV, PATH: `${shims}${path.delimiter}${process.env.PATH ?? ""}` });
  } finally {
    rmSync(shims, { recursive: true, force: true });
  }
}

/** Installs a directory's dependencies as its lockfile resolved them. */
export const installLocked = (directory: string) => corepack(directory, installArguments(detectManager(directory), directory));

const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock"];

/**
 * Installs the repository's dependencies as its lockfile resolved them, and
 * the harness's where it has a lockfile of its own, with corepack, which
 * Node no longer ships from version 25, installed first where it's missing.
 */
export function installRepository(repoRoot: string, harness: string): void {
  if (spawnSync("corepack", ["--version"], { stdio: "ignore" }).status !== 0) {
    execFileSync("npm", ["install", "--global", "corepack"], { stdio: ["ignore", "inherit", "inherit"] });
  }
  installLocked(repoRoot);
  const harnessDirectory = path.resolve(repoRoot, harness);
  if (harnessDirectory !== repoRoot && LOCKFILES.some((file) => existsSync(path.join(harnessDirectory, file)))) installLocked(harnessDirectory);
}

/** Runs a shell command in `directory`, with `env` added, giving its stdout, with its output on stderr only if it fails. */
export function shell(directory: string, command: string, env: Record<string, string> = {}): string {
  return outputOnFailure("bash", ["-euo", "pipefail", "-c", command], directory, { ...process.env, ...env }).trim();
}
