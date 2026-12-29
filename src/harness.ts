import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DependencyTree, installRanges, readManifest, resolvePackage } from "./dependencies.ts";
import { filesHash, filesUnder } from "./files.ts";
import { shell } from "./package-manager.ts";
import type { Key } from "./point.ts";
import type { Prepared } from "./prepare.ts";
import { HARNESS_MODULE } from "./simulation/protocol.ts";

const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git"]);
const BUILD_SCRIPT = "build";
const MODULE_FILE = /\.[cm]?[jt]sx?$/;

export interface HarnessOptions {
  repoRoot: string;
  /** The harness's directory, relative to the repository's root. */
  harness: string;
  /** The module that default-exports the benchmarks, relative to the harness's directory, as it is after any build. */
  entry: string;
  /** The package measured, by the name the harness would import it by. */
  packageName: string;
  /** A shell command that builds the harness in its copy, in place of its `build` script. */
  build?: string;
}

/** The harness copied out of the repository, built, with its dependencies, ready for each commit's package. */
export interface PreparedHarness {
  directory: string;
  entry: string;
  packageName: string;
  /** The parts of the comparability key the harness decides. */
  key: Pick<Key, "harness" | "dependencies">;
}

/**
 * The harness with one commit's package installed: `installed` is the
 * package's directory, which a simulator shows at `node_modules/<name>` in
 * the harness, as the harness resolves it.
 */
export interface InstalledHarness extends PreparedHarness {
  installed: string;
}

/** Where each commit's package is installed, in the harness's copy, beside what the harness runs. */
const PACKAGES = ".packages";

/** Where the harness resolves the package: a directory left empty, as simulators show each commit's package there. */
export const packageDirectory = (harness: PreparedHarness) => path.join(harness.directory, "node_modules", harness.packageName);

/** The name the repository's root `package.json` gives the package. */
export function packageNameOf(repoRoot: string): string {
  const { name } = readManifest(repoRoot);
  if (!name) throw new Error("the repository's package.json has no name, so give the package's name");
  return name;
}

/**
 * The harness's dependencies, as the repository's install resolved them,
 * copied into `tree`: those that resolve to the package itself, such as a
 * type-only alias of an earlier version, are left out.
 */
function copyHarnessDependencies(tree: DependencyTree, source: string, packageName: string): void {
  const manifest = readManifest(source);
  for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
    if (name === packageName) continue;
    const resolved = resolvePackage(name, source);
    if (!resolved) throw new Error(`the harness's dependency ${name} isn't installed: install the repository's dependencies first`);
    if (readManifest(resolved).name === packageName) continue;
    tree.place(name, source);
  }
}

/**
 * Throws where one of the harness's modules imports the package statically,
 * as each commit's exports must reach it through its entries. Type-only
 * imports (`import type`, `export type`) are erased, so they're allowed.
 */
function checkNoStaticImport(root: string, files: string[], packageName: string): void {
  const name = packageName.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const staticImport = new RegExp(String.raw`^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\bfrom\s*)?["']${name}(?:/[^"']*)?["']`, "m");
  const importer = files.find((file) => MODULE_FILE.test(file) && staticImport.test(readFileSync(path.join(root, file), "utf8")));
  if (importer) throw new Error(`${importer} imports ${packageName} statically: the harness must reach the package through its entries, so each commit's is measured`);
}

/**
 * The harness module: the harness's entry module, the package's name, and a
 * loader of the package's entries, which resolves each as the harness would,
 * as it runs in the harness's copy.
 */
export const harnessModule = (entry: string, packageName: string) =>
  [
    `export * as module from ${JSON.stringify(`./${entry.split(path.sep).join(path.posix.sep)}`)};`,
    `export const entry = ${JSON.stringify(entry)};`,
    `export const packageName = ${JSON.stringify(packageName)};`,
    "export const load = (specifier) => import(specifier);",
    ""
  ].join("\n");

const isCopied = (source: string) => (file: string) => !path.relative(source, file).split(path.sep).some((segment) => SKIPPED_DIRECTORIES.has(segment));

/**
 * Copies the harness out to `into`, hashes every file copied for its part of
 * the key, adds its dependencies as the repository's install resolved them,
 * and builds it with `build`, or else its `build` script if it has one.
 * Fails if the harness imports the package statically.
 */
export async function prepareHarness(options: HarnessOptions, into: string): Promise<PreparedHarness> {
  const source = path.join(options.repoRoot, options.harness);
  if (!statSync(source, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`the harness directory ${options.harness} isn't there`);
  rmSync(into, { recursive: true, force: true });
  cpSync(source, into, { recursive: true, filter: isCopied(source) });
  const files = filesUnder(into);
  checkNoStaticImport(into, files, options.packageName);
  const harness = filesHash(into, files);
  const tree = new DependencyTree(into, [options.packageName]);
  copyHarnessDependencies(tree, source, options.packageName);
  if (options.build) shell(into, options.build);
  else if (readManifest(into).scripts?.[BUILD_SCRIPT]) shell(into, `npm run ${BUILD_SCRIPT}`);
  if (!existsSync(path.join(into, options.entry))) throw new Error(`the harness's entry ${options.entry} isn't there`);
  writeFileSync(path.join(into, HARNESS_MODULE), harnessModule(options.entry, options.packageName));
  const prepared: PreparedHarness = { directory: into, entry: options.entry, packageName: options.packageName, key: { harness, dependencies: tree.copied() } };
  mkdirSync(packageDirectory(prepared), { recursive: true });
  return prepared;
}

/**
 * Installs a commit's package for the harness, in place of the last, with its
 * dependencies and peers inside it, as the commit's own install resolved
 * them. One that install doesn't have is installed at its declared range, and
 * the log says so.
 *
 * Each commit's package goes in a directory never used before, which
 * simulators mount where the harness resolves the package, rather than over
 * the last one's files: some Docker file shares, such as Colima's, go on
 * serving a file replaced on the host with its old size, so a module longer
 * than the last commit's would load cut short.
 */
export function installPackage(harness: PreparedHarness, prepared: Prepared): InstalledHarness {
  // The directory of packages stays, and only the last commit's in it goes, as such a share doesn't show what's made in a directory made again.
  const packages = path.join(harness.directory, PACKAGES);
  mkdirSync(packages, { recursive: true });
  for (const last of readdirSync(packages)) rmSync(path.join(packages, last), { recursive: true, force: true });
  const target = mkdtempSync(path.join(packages, "package-"));
  cpSync(prepared.unpacked, target, { recursive: true });
  const manifest = readManifest(target);
  const tree = new DependencyTree(target);
  const optionalPeers = new Set(Object.entries(manifest.peerDependenciesMeta ?? {}).flatMap(([name, { optional }]) => (optional ? [name] : [])));
  for (const name of Object.keys(manifest.optionalDependencies ?? {})) tree.place(name, prepared.checkout);
  const unresolved = Object.fromEntries(
    Object.entries({ ...manifest.peerDependencies, ...manifest.dependencies }).filter(
      ([name]) => !tree.place(name, prepared.checkout) && !optionalPeers.has(name)
    )
  );
  for (const [name, range] of Object.entries(unresolved)) {
    console.error(`${prepared.sha.slice(0, 10)}'s install doesn't resolve ${name}, so installing its declared range, ${range}`);
  }
  if (Object.keys(unresolved).length > 0) installRanges(tree, unresolved, []);
  return { ...harness, installed: target };
}
