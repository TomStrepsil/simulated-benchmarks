import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { filesHash, filesUnder, MANIFEST, packageRoot } from "./files.ts";
import { nameOf, type Runtime } from "./runtime.ts";

export { packageRoot };

/** The architectures images are built for, as Node names them. */
export type Arch = "arm64" | "x64";

const ARCHES: readonly string[] = ["arm64", "x64"] satisfies Arch[];

/** The images a release pins for a line of a runtime, such as Node 26: its exact version, and each architecture's image digest with the hash of the build context it was built from. */
export interface Line {
  version: string;
  digests: Partial<Record<Arch, string>>;
  contexts: Partial<Record<Arch, string>>;
}

/** A runtime's lines, by major version, and the one used when no version is given. */
export interface RuntimeLines {
  default: string;
  lines: Record<string, Line>;
}

/** The images the release pins. */
export interface Images {
  registry: string;
  runtimes: Record<Runtime, RuntimeLines>;
}

/** The simulation image to run, and the part of the comparability key it gives. */
export interface ResolvedImage {
  /** What Docker runs: a digest-pinned reference, or the local tag of an image built on the runner. */
  ref: string;
  /** The digest of a pinned image, or the hash of the build context of one built on the runner. */
  key: string;
  runtime: Runtime;
  /** The runtime's exact version. */
  version: string;
  arch: Arch;
  /** Absent for a pinned image; the directory a built one is built from. */
  context?: string;
}

const CONTEXT_DIRECTORY = "image";
/** Where the context keeps each runtime's adapter, a directory named for it. */
const ADAPTERS = "runtimes/";
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;
const LOCAL_REPOSITORY = "simulated-benchmarks";
const LOCAL_TAG_LENGTH = 16;

export const readImages = (root = packageRoot()): Images => JSON.parse(readFileSync(path.join(root, MANIFEST), "utf8"));

/** `arch` as given, checked to be one images are built for. */
export function archOf(arch: string): Arch {
  if (!ARCHES.includes(arch)) throw new Error(`${arch} isn't an architecture images are built for: ${ARCHES.join(" or ")}`);
  return arch as Arch;
}

/** The files of the context a runtime's image is built from: the common core, what every adapter shares, and its own adapter, but no other runtime's. */
export const contextFiles = (context: string, runtime: Runtime) =>
  filesUnder(context).filter((file) => !file.startsWith(ADAPTERS) || !file.slice(ADAPTERS.length).includes("/") || file.startsWith(`${ADAPTERS}${runtime}/`));

/**
 * The hash of every file a runtime's image is built from, with the runtime, its
 * version and the architecture it is built for. Another runtime's adapter
 * isn't in it, so changing one runtime's adapter rebuilds only its history.
 */
export function contextHash(context: string, runtime: Runtime, version: string, arch: Arch): string {
  return createHash("sha256").update(filesHash(context, contextFiles(context, runtime))).update(`\0${runtime}\0${version}\0${arch}`).digest("hex");
}

/**
 * The image for a version of a runtime and an architecture. A line's major
 * version, or the exact version the release pins for it, runs the line's
 * prebuilt image, pinned by digest, where the release has one built from the
 * build context as it is; any other exact version is built on the runner,
 * keyed by its build context. No version is the runtime's default line.
 */
export function resolveImage(runtime: Runtime, version: string, arch: Arch, root = packageRoot()): ResolvedImage {
  const { registry, runtimes } = readImages(root);
  const { default: fallback, lines } = runtimes[runtime];
  const wanted = version || fallback;
  const line = lines[wanted] ?? Object.values(lines).find((candidate) => candidate.version === wanted);
  if (!line && !EXACT_VERSION.test(wanted)) {
    throw new Error(`${nameOf(runtime)} ${wanted} isn't a line with a prebuilt image (${Object.keys(lines).join(", ")}), so give an exact version, such as 1.2.3, to build one`);
  }
  const exact = line?.version ?? wanted;
  const context = path.join(root, CONTEXT_DIRECTORY);
  const key = contextHash(context, runtime, exact, arch);
  const digest = line?.digests[arch];
  if (digest && line.contexts[arch] === key) return { ref: `${registry}@${digest}`, key: digest, runtime, version: exact, arch };
  return { ref: `${LOCAL_REPOSITORY}:${key.slice(0, LOCAL_TAG_LENGTH)}`, key, runtime, version: exact, arch, context };
}

const STDERR = 2;

const docker = (args: string[]) => execFileSync("docker", args, { stdio: ["ignore", STDERR, STDERR] });
const isLoaded = (ref: string) => spawnSync("docker", ["image", "inspect", ref], { stdio: "ignore" }).status === 0;

/** Where the images built are saved, for the Actions cache to keep for later runs: the same path in every run, as the cache requires. */
export const imageArchive = () => path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "simulated-benchmarks-images.tar");

/** The Actions cache key of the images built on the runner, together, or empty where every one is pinned, so pulled. */
export function imageCacheKey(images: ResolvedImage[]): string {
  const built = images.filter(({ context }) => context);
  if (built.length === 0) return "";
  const keys = built.map(({ runtime, key }) => `${runtime}:${key}`).sort();
  return `simulated-benchmarks-images-${built[0].arch}-${createHash("sha256").update(keys.join("\0")).digest("hex")}`;
}

/**
 * Makes the images ready to run on this machine, which must be of their
 * architecture: pulls each pinned one, and loads those built from `archive`
 * where it exists, such as one restored from a cache, or builds them and
 * saves them there, giving whether it built any.
 */
export function ensureImages(images: ResolvedImage[], archive?: string): { built: boolean } {
  for (const image of images) {
    if (image.arch !== process.arch) throw new Error(`the image is for ${image.arch}, but this runner is ${process.arch}, so run on an ${image.arch} runner or give arch ${process.arch}`);
  }
  const missing = images.filter((image) => !isLoaded(image.ref));
  for (const image of missing.filter(({ context }) => !context)) docker(["pull", image.ref]);
  const unbuilt = missing.filter(({ context }) => context);
  if (unbuilt.length === 0) return { built: false };
  if (archive && existsSync(archive)) docker(["load", "--input", archive]);
  const toBuild = unbuilt.filter((image) => !isLoaded(image.ref));
  for (const image of toBuild) {
    console.error(`Building the simulation image for ${nameOf(image.runtime)} ${image.version}, which takes a few minutes`);
    docker(["build", "--build-arg", `RUNTIME=${image.runtime}`, "--build-arg", `RUNTIME_VERSION=${image.version}`, "--tag", image.ref, image.context!]);
  }
  if (toBuild.length === 0) return { built: false };
  if (archive) docker(["save", "--output", archive, ...images.filter(({ context }) => context).map(({ ref }) => ref)]);
  return { built: true };
}
