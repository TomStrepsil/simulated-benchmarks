import path from "node:path";
import { json, scratch, writeFiles } from "../test/repository.ts";
import { archOf, contextHash, ensureImages, imageCacheKey, packageRoot, readImages, resolveImage, type Images } from "./image.ts";
import { adapters, runtimes } from "./runtime.ts";

const CONTEXT = {
  "image/Dockerfile": "FROM ubuntu\n",
  "image/simulate.sh": "valgrind\n",
  "image/runtimes/node/runtime.sh": "native=(node)\n",
  "image/runtimes/deno/runtime.sh": "native=(deno run)\n",
  "image/runtimes/bun/runtime.sh": "native=(bun)\n"
};

/** A release pinning Node line 24's images, built from its build context as written, Node line 22 without images, and Deno's and Bun's lines without images. */
function release() {
  const root = scratch();
  writeFiles(root.directory, CONTEXT);
  const context = path.join(root.directory, "image");
  const images: Images = {
    registry: "ghcr.io/owner/simulated-benchmarks",
    runtimes: {
      node: {
        default: "24",
        lines: {
          "22": { version: "22.24.0", digests: {}, contexts: {} },
          "24": {
            version: "24.24.0",
            digests: { arm64: "sha256:arm", x64: "sha256:x" },
            contexts: { arm64: contextHash(context, "node", "24.24.0", "arm64"), x64: contextHash(context, "node", "24.24.0", "x64") }
          }
        }
      },
      deno: { default: "2", lines: { "2": { version: "2.9.9", digests: {}, contexts: {} } } },
      bun: { default: "1", lines: { "1": { version: "1.5.0", digests: {}, contexts: {} } } },
      workerd: { default: "1", lines: {} },
      spidermonkey: { default: "162", lines: {} },
      quickjs: { default: "0", lines: {} }
    }
  };
  writeFiles(root.directory, { "images.json": json(images) });
  return root;
}

describe("packageRoot", () => {
  it("finds the nearest directory above holding the pinned images", () => {
    const root = release();
    writeFiles(root.directory, { "lib/index.js": "" });

    expect(packageRoot(path.join(root.directory, "lib"))).toBe(root.directory);
    root.remove();
  });
});

describe("archOf", () => {
  it("rejects an architecture no image is built for", () => {
    expect(() => archOf("ia32")).toThrow("ia32 isn't an architecture images are built for: arm64 or x64");
  });
});

describe("resolveImage", () => {
  it("pins an LTS line's prebuilt image by digest, for the line's major or its exact version", () => {
    const root = release();

    expect(resolveImage("node", "24", "x64", root.directory)).toEqual({ ref: "ghcr.io/owner/simulated-benchmarks@sha256:x", key: "sha256:x", runtime: "node", version: "24.24.0", arch: "x64" });
    expect(resolveImage("node", "24.24.0", "arm64", root.directory)).toEqual({
      ref: "ghcr.io/owner/simulated-benchmarks@sha256:arm",
      key: "sha256:arm",
      runtime: "node",
      version: "24.24.0",
      arch: "arm64"
    });
    root.remove();
  });

  it("takes the runtime's default line when no version is given", () => {
    const root = release();

    expect(resolveImage("node", "", "x64", root.directory).key).toBe("sha256:x");
    expect(resolveImage("bun", "", "x64", root.directory).version).toBe("1.5.0");
    root.remove();
  });

  it("builds a line's pinned version on the runner where the release has no image for it, keyed by its build context", () => {
    const root = release();
    const context = path.join(root.directory, "image");

    expect(resolveImage("node", "22", "arm64", root.directory)).toEqual({
      ref: `simulated-benchmarks:${contextHash(context, "node", "22.24.0", "arm64").slice(0, 16)}`,
      key: contextHash(context, "node", "22.24.0", "arm64"),
      runtime: "node",
      version: "22.24.0",
      arch: "arm64",
      context
    });
    root.remove();
  });

  it("builds a line's image on the runner where its build context changed since the release built it", () => {
    const root = release();
    writeFiles(root.directory, { "image/simulate.sh": "valgrind --tool=callgrind\n" });

    expect(resolveImage("node", "24", "x64", root.directory)).toMatchObject({
      ref: expect.stringMatching(/^simulated-benchmarks:/),
      key: contextHash(path.join(root.directory, "image"), "node", "24.24.0", "x64")
    });
    root.remove();
  });

  it("builds any other exact version on the runner", () => {
    const root = release();

    expect(resolveImage("node", "25.9.0", "x64", root.directory)).toMatchObject({ version: "25.9.0", key: contextHash(path.join(root.directory, "image"), "node", "25.9.0", "x64") });
    root.remove();
  });

  it("rejects a version that is neither a line nor exact", () => {
    const root = release();

    expect(() => resolveImage("node", "25", "x64", root.directory)).toThrow("Node 25 isn't a line with a prebuilt image (22, 24), so give an exact version");
    expect(() => resolveImage("deno", "3", "x64", root.directory)).toThrow("Deno 3 isn't a line with a prebuilt image (2)");
    root.remove();
  });
});

describe("contextHash", () => {
  it("changes with any common file of the context, the runtime, its version and the architecture", () => {
    const root = release();
    const context = path.join(root.directory, "image");
    const before = contextHash(context, "node", "25.9.0", "x64");
    writeFiles(context, { "worker/worker.mjs": "export {};\n" });
    const added = contextHash(context, "node", "25.9.0", "x64");

    expect(
      new Set([before, added, contextHash(context, "node", "25.9.1", "x64"), contextHash(context, "node", "25.9.0", "arm64"), contextHash(context, "deno", "25.9.0", "x64")]).size
    ).toBe(5);
    root.remove();
  });

  it("changes with the runtime's own adapter, but not with another runtime's", () => {
    const root = release();
    const context = path.join(root.directory, "image");
    const node = () => contextHash(context, "node", "26.15.1", "x64");
    const bun = () => contextHash(context, "bun", "1.5.0", "x64");
    const [nodeBefore, bunBefore] = [node(), bun()];
    writeFiles(context, { "runtimes/bun/runtime.sh": "native=(bun --no-install)\n" });

    expect(node()).toBe(nodeBefore);
    expect(bun()).not.toBe(bunBefore);
    writeFiles(context, { "runtimes/v8-flags": "--predictable\n" });
    expect(node()).not.toBe(nodeBefore);
    root.remove();
  });
});

describe("the runtimes' adapters", () => {
  it("each have lines pinned in images.json", () => {
    const pinned = readImages();
    for (const runtime of runtimes()) expect(Object.keys(pinned.runtimes[runtime]?.lines ?? {}), runtime).not.toEqual([]);
    expect(Object.keys(pinned.runtimes).sort()).toEqual(runtimes().sort());
  });

  it("each declare a name, how the runtime loads, and the bundle's conditions where it loads a bundle", () => {
    for (const [runtime, adapter] of adapters()) {
      expect(adapter.name, runtime).toBeTruthy();
      expect(["resolved", "bundled"], runtime).toContain(adapter.loading);
      expect(Boolean(adapter.bundle), runtime).toBe(adapter.loading === "bundled");
    }
  });
});

describe("imageCacheKey", () => {
  const image = (runtime: "node" | "deno", key: string, context?: string) => ({ ref: "r", key, runtime, version: "1.0.0", arch: "x64" as const, ...(context && { context }) });

  it("is empty when every image is pinned", () => {
    expect(imageCacheKey([image("node", "sha256:x")])).toBe("");
  });

  it("covers every image built, whatever the order given, and no pinned one", () => {
    const built = imageCacheKey([image("node", "a", "/c"), image("deno", "b", "/c")]);

    expect(built).toMatch(/^simulated-benchmarks-images-x64-[0-9a-f]{64}$/);
    expect(imageCacheKey([image("deno", "b", "/c"), image("node", "sha256:x"), image("node", "a", "/c")])).toBe(built);
    expect(imageCacheKey([image("node", "a", "/c")])).not.toBe(built);
  });
});

describe("ensureImages", () => {
  it("refuses an image for another architecture than the runner's", () => {
    const other = process.arch === "arm64" ? "x64" : "arm64";

    expect(() => ensureImages([{ ref: "r", key: "k", runtime: "node", version: "24.24.0", arch: other }])).toThrow(`the image is for ${other}, but this runner is ${process.arch}`);
  });
});
