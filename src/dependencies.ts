import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const NODE_MODULES = "node_modules";

export interface Manifest {
  name?: string;
  version?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  /** `name@version`, as corepack reads it. */
  packageManager?: string;
  devEngines?: { packageManager?: DevEngine | DevEngine[] };
}

/** One tool a `devEngines` field asks for. */
export interface DevEngine {
  name?: string;
  /** An exact version or a range; absent, any. */
  version?: string;
  onFail?: string;
}

export const readManifest = (directory: string): Manifest => JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));

/** Where Node finds package `name` from `directory`: the nearest `node_modules/<name>` up the tree, as a real path. */
export function resolvePackage(name: string, directory: string): string | undefined {
  for (let current = directory; ; current = path.dirname(current)) {
    const candidate = path.join(current, NODE_MODULES, name);
    if (existsSync(path.join(candidate, "package.json"))) return realpathSync(candidate);
    if (path.dirname(current) === current) return undefined;
  }
}

/** A package's dependencies that run with it: its own, its optional ones and its peers. */
const runtimeDependencies = (manifest: Manifest) =>
  Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies });

/**
 * Copies installed packages into the tree under `root`, each placed where
 * Node finds it from whatever needs it, nested only below a different
 * version: the dependencies as an install resolved them, without what
 * else it installed. Package directories are dereferenced, so a pnpm or
 * workspace link is copied as what it links to.
 */
export class DependencyTree {
  private readonly placed = new Map<string, string>();
  private readonly versions = new Set<string>();
  private readonly root: string;
  private readonly reserved: string[];

  /** Names in `reserved` are never copied, so what needs one finds the copy the caller puts at the root. */
  constructor(root: string, reserved: string[] = []) {
    this.root = root;
    this.reserved = reserved;
  }

  /**
   * Places `name` as `from` resolves it, for the package at the end of
   * `chain` (package directories under the root, outermost first), and
   * what it depends on. Gives false when `from` doesn't resolve it.
   */
  place(name: string, from: string, chain: string[] = []): boolean {
    if (this.reserved.includes(name)) return true;
    const source = resolvePackage(name, from);
    if (!source) return false;
    const target = this.targetFor(name, source, chain);
    if (target === undefined) return true;
    cpSync(source, target, {
      recursive: true,
      dereference: true,
      filter: (file) => path.relative(source, file).split(path.sep)[0] !== NODE_MODULES
    });
    this.placed.set(target, source);
    const manifest = readManifest(source);
    this.versions.add(`${manifest.name ?? name}@${manifest.version ?? "unversioned"}`);
    for (const dependency of runtimeDependencies(manifest)) this.place(dependency, source, [...chain, target]);
    return true;
  }

  /** Where `source` goes, or undefined when the copy already finds it there. */
  private targetFor(name: string, source: string, chain: string[]): string | undefined {
    const locations = [...chain].reverse().map((directory) => path.join(directory, NODE_MODULES, name));
    locations.push(path.join(this.root, NODE_MODULES, name));
    let free: string | undefined;
    for (const location of locations) {
      const occupant = this.placed.get(location);
      if (occupant === source) return undefined;
      if (occupant !== undefined) break;
      free = location;
    }
    if (free === undefined) throw new Error(`${name} can't be placed for ${chain.at(-1) ?? this.root}, where another copy of it is`);
    return free;
  }

  /** Each package copied, as `name@version`, sorted. */
  copied(): string[] {
    return [...this.versions].sort();
  }
}

/**
 * Installs `specs` (`name@range`) into a scratch directory with npm, without
 * running their scripts, and places each in `tree`, for the package at the
 * end of `chain`.
 */
export function installRanges(tree: DependencyTree, specs: Record<string, string>, chain: string[]): void {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "simulated-benchmarks-ranges-"));
  try {
    writeFileSync(path.join(scratch, "package.json"), "{}");
    const args = Object.entries(specs).map(([name, range]) => `${name}@${range}`);
    execFileSync("npm", ["install", "--no-save", "--no-package-lock", "--ignore-scripts", "--no-audit", "--no-fund", ...args], {
      cwd: scratch,
      stdio: ["ignore", "ignore", "inherit"]
    });
    for (const name of Object.keys(specs)) tree.place(name, scratch, chain);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
