/**
 * The release's image steps.
 *
 * `node scripts/release.ts matrix`: the job matrix of (runtime, line, architecture).
 * `node scripts/release.ts image <runtime> <line> <arch>`: the image a release
 * pins for them, as JSON, its digest empty when its build context changed, so
 * it needs building and pushing.
 * `node scripts/release.ts pin <directory> <version>`: writes the images each
 * job pinned, a JSON file each in the directory, into images.json, refusing a
 * patch release that changes an image.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { archOf, contextHash, packageRoot, readImages, type Arch, type Images } from "../src/image.ts";
import { isRuntime, nameOf, runtimes, type Runtime } from "../src/runtime.ts";

const RUNNERS: Record<Arch, string> = { arm64: "ubuntu-24.04-arm", x64: "ubuntu-24.04" };

/** One architecture's image of a runtime's line, as a release pins it. */
export interface PinnedImage {
  runtime: Runtime;
  line: string;
  arch: Arch;
  version: string;
  context: string;
  /** Empty until built and pushed when the build context changed. */
  digest: string;
}

export function imageMatrix(images: Images) {
  return {
    include: runtimes().flatMap((runtime) =>
      Object.keys(images.runtimes[runtime]?.lines ?? {}).flatMap((line) => (Object.keys(RUNNERS) as Arch[]).map((arch) => ({ runtime, line, arch, runner: RUNNERS[arch] })))
    )
  };
}

/** The image to pin for a runtime's line and an architecture: the one pinned already, where its build context is unchanged. */
export function imageOf(images: Images, runtime: Runtime, line: string, arch: Arch, root: string): PinnedImage {
  const { version, digests, contexts } = images.runtimes[runtime].lines[line];
  const context = contextHash(path.join(root, "image"), runtime, version, arch);
  return { runtime, line, arch, version, context, digest: contexts[arch] === context ? (digests[arch] ?? "") : "" };
}

const named = ({ runtime, line, arch }: PinnedImage) => `${nameOf(runtime)} ${line} on ${arch}`;

const PATCH = /^\d+\.\d+\.(\d+)$/;

/** The images with each pinned, refusing a patch release, as an image changes only in a minor or major one. */
export function pinImages(images: Images, pinned: PinnedImage[], version: string): Images {
  const patch = PATCH.exec(version);
  if (!patch) throw new Error(`${version} isn't a version such as 1.2.0`);
  const changed = pinned.filter(({ runtime, line, arch, digest }) => images.runtimes[runtime].lines[line].digests[arch] !== digest);
  if (changed.length > 0 && Number(patch[1]) > 0) {
    throw new Error(`the images for ${changed.map(named).join(", ")} changed, which triggers a full rebuild, so release a minor version, not ${version}`);
  }
  const runtimes = structuredClone(images.runtimes);
  for (const image of pinned) {
    if (!image.digest) throw new Error(`the image for ${named(image)} has no digest, so wasn't pushed`);
    const line = runtimes[image.runtime].lines[image.line];
    line.digests[image.arch] = image.digest;
    line.contexts[image.arch] = image.context;
  }
  return { ...images, runtimes };
}

if (import.meta.main) {
  const root = packageRoot();
  const images = readImages(root);
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "matrix":
      console.log(JSON.stringify(imageMatrix(images)));
      break;
    case "image": {
      if (!isRuntime(args[0])) throw new Error(`${args[0]} isn't a runtime simulated: ${runtimes().join(", ")}`);
      console.log(JSON.stringify(imageOf(images, args[0], args[1], archOf(args[2]), root)));
      break;
    }
    case "pin": {
      const pinned = readdirSync(args[0], { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".json"))
        .map((file): PinnedImage => JSON.parse(readFileSync(path.join(args[0], file), "utf8")));
      writeFileSync(path.join(root, "images.json"), `${JSON.stringify(pinImages(images, pinned, args[1]), null, 2)}\n`);
      break;
    }
    default:
      throw new Error(`${command ?? "no command"} isn't one of matrix, image or pin`);
  }
}
