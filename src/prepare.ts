import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { readManifest } from "./dependencies.ts";
import { filesHash, filesUnder } from "./files.ts";
import { extractCommit } from "./git.ts";
import { corepack, detectManager, installArguments, packArguments, runArguments, shell } from "./package-manager.ts";

const TARBALL = ".tgz";
const PREPUBLISH_ONLY = "prepublishOnly";
const ZEROED_VERSION = "0.0.0";

/** The environment variable naming where a `prepare` hook writes the package's tarball. */
export const PACK_DESTINATION_VARIABLE = "SIMULATED_BENCHMARKS_PACK_DESTINATION";

/** A commit's source with its dependencies installed, and the package it would publish. */
export interface Prepared {
  sha: string;
  /** Where the commit's source is, with what `prepare` installed. */
  checkout: string;
  /** The package, unpacked. */
  unpacked: string;
  fingerprint: string;
  remove(): void;
}

/**
 * The default `prepare`: installs the commit's dependencies as its lockfile
 * resolved them, with the package manager that lockfile is for, through
 * corepack, runs any `prepublishOnly` script, which `pack` doesn't, then
 * packs it, which runs `prepack` and `prepare`.
 */
function defaultPrepare(checkout: string, destination: string): void {
  const manager = detectManager(checkout);
  corepack(checkout, installArguments(manager, checkout));
  if (readManifest(checkout).scripts?.[PREPUBLISH_ONLY]) corepack(checkout, runArguments(manager, PREPUBLISH_ONLY));
  corepack(checkout, packArguments(manager, destination));
}

/**
 * The package's fingerprint: a hash of every file in it, with the version in
 * its `package.json` zeroed, so a release that changes only the version keeps
 * it.
 */
export const packageFingerprint = (unpacked: string) =>
  filesHash(unpacked, filesUnder(unpacked), (file) =>
    file === "package.json" ? JSON.stringify({ ...readManifest(unpacked), version: ZEROED_VERSION }) : readFileSync(path.join(unpacked, file))
  );

function onlyTarball(destination: string): string {
  const tarballs = readdirSync(destination).filter((file) => file.endsWith(TARBALL));
  if (tarballs.length !== 1) throw new Error(`prepare left ${tarballs.length} tarballs, not one`);
  return path.join(destination, tarballs[0]);
}

/**
 * Extracts `sha` from `repoRoot` into `scratch`, makes its package with the
 * `prepare` hook, or the default where it's empty, unpacks it, and
 * fingerprints it.
 */
export function preparePackage({ repoRoot, sha, scratch, prepare }: { repoRoot: string; sha: string; scratch: string; prepare: string }): Prepared {
  mkdirSync(scratch, { recursive: true });
  const directory = mkdtempSync(path.join(scratch, `${sha.slice(0, 10)}-`));
  const remove = () => rmSync(directory, { recursive: true, force: true });
  try {
    const checkout = path.join(directory, "source");
    const destination = path.join(directory, "pack");
    const unpacked = path.join(directory, "package");
    extractCommit(repoRoot, sha, checkout);
    mkdirSync(destination);
    if (prepare) shell(checkout, prepare, { [PACK_DESTINATION_VARIABLE]: destination });
    else defaultPrepare(checkout, destination);
    const tarball = onlyTarball(destination);
    mkdirSync(unpacked);
    execFileSync("tar", ["-xzf", tarball, "-C", unpacked, "--strip-components=1"]);
    return { sha, checkout, unpacked, fingerprint: packageFingerprint(unpacked), remove };
  } catch (error) {
    remove();
    throw error;
  }
}
