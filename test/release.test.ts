import path from "node:path";
import { imageMatrix, imageOf, pinImages, type PinnedImage } from "../scripts/release.ts";
import { contextHash, type Images } from "../src/image.ts";
import { scratch, writeFiles } from "./repository.ts";

const IMAGES: Images = {
  registry: "ghcr.io/owner/simulated-benchmarks",
  runtimes: {
    node: {
      default: "24",
      lines: {
        "22": { version: "22.24.0", digests: { arm64: "sha256:a22", x64: "sha256:x22" }, contexts: { arm64: "c-a22", x64: "c-x22" } },
        "24": { version: "24.24.0", digests: {}, contexts: {} }
      }
    },
    deno: { default: "2", lines: { "2": { version: "2.9.9", digests: { arm64: "sha256:d2" }, contexts: { arm64: "c-d2" } } } },
    bun: { default: "1", lines: {} },
    workerd: { default: "1", lines: {} },
    spidermonkey: { default: "162", lines: {} },
    quickjs: { default: "0", lines: {} }
  }
};

const pinned = (line: string, arch: "arm64" | "x64", digest: string): PinnedImage => ({
  runtime: "node",
  line,
  arch,
  version: IMAGES.runtimes.node.lines[line].version,
  context: `c-${arch === "arm64" ? "a" : "x"}${line}`,
  digest
});

describe("imageMatrix", () => {
  it("gives a job for each runtime's lines and each architecture, on a runner of that architecture", () => {
    expect(imageMatrix(IMAGES).include).toEqual([
      { runtime: "node", line: "22", arch: "arm64", runner: "ubuntu-24.04-arm" },
      { runtime: "node", line: "22", arch: "x64", runner: "ubuntu-24.04" },
      { runtime: "node", line: "24", arch: "arm64", runner: "ubuntu-24.04-arm" },
      { runtime: "node", line: "24", arch: "x64", runner: "ubuntu-24.04" },
      { runtime: "deno", line: "2", arch: "arm64", runner: "ubuntu-24.04-arm" },
      { runtime: "deno", line: "2", arch: "x64", runner: "ubuntu-24.04" }
    ]);
  });
});

describe("imageOf", () => {
  it("keeps the pinned digest while the build context is the one it was built from, and needs a build once it changes", () => {
    const root = scratch();
    writeFiles(root.directory, { "image/Dockerfile": "FROM ubuntu\n" });
    const context = contextHash(path.join(root.directory, "image"), "node", "22.24.0", "x64");
    const images = structuredClone(IMAGES);
    images.runtimes.node.lines["22"].contexts = { x64: context };
    const unchanged = imageOf(images, "node", "22", "x64", root.directory);
    writeFiles(root.directory, { "image/Dockerfile": "FROM debian\n" });

    expect(unchanged).toEqual({ runtime: "node", line: "22", arch: "x64", version: "22.24.0", context, digest: "sha256:x22" });
    expect(imageOf(images, "node", "22", "x64", root.directory).digest).toBe("");
    root.remove();
  });
});

describe("pinImages", () => {
  const unchanged = [pinned("22", "arm64", "sha256:a22"), pinned("22", "x64", "sha256:x22")];

  it("pins each image with the build context it was built from", () => {
    const images = pinImages(IMAGES, [...unchanged, pinned("24", "arm64", "sha256:a24"), pinned("24", "x64", "sha256:x24")], "1.1.0");

    expect(images.runtimes.node.lines["24"]).toEqual({ version: "24.24.0", digests: { arm64: "sha256:a24", x64: "sha256:x24" }, contexts: { arm64: "c-a24", x64: "c-x24" } });
  });

  it("allows a patch release that changes no image", () => {
    expect(pinImages(IMAGES, unchanged, "1.0.3")).toEqual(IMAGES);
  });

  it("refuses a patch release that changes an image", () => {
    expect(() => pinImages(IMAGES, [pinned("22", "arm64", "sha256:new"), unchanged[1]], "1.0.3")).toThrow(
      "the images for Node 22 on arm64 changed, which triggers a full rebuild, so release a minor version, not 1.0.3"
    );
  });

  it("names the runtime of an image that changed", () => {
    const deno: PinnedImage = { runtime: "deno", line: "2", arch: "arm64", version: "2.9.9", context: "c-d2", digest: "sha256:new" };

    expect(() => pinImages(IMAGES, [deno], "1.0.3")).toThrow("the images for Deno 2 on arm64 changed");
  });

  it("refuses an image a job didn't push", () => {
    expect(() => pinImages(IMAGES, [pinned("24", "x64", "")], "1.1.0")).toThrow("the image for Node 24 on x64 has no digest, so wasn't pushed");
  });
});
