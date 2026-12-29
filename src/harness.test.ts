import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { json, scratch, writeFiles } from "../test/repository.ts";
import { installPackage, packageNameOf, prepareHarness } from "./harness.ts";
import { HARNESS_MODULE } from "./simulation/protocol.ts";

const manifest = (name: string, version: string, fields: object = {}) => json({ name, version, ...fields });

describe("prepareHarness", () => {
  let repo: ReturnType<typeof scratch>;
  let out: ReturnType<typeof scratch>;
  const prepare = (options: { build?: string; inputs?: string[] } = {}) =>
    prepareHarness({ repoRoot: repo.directory, harness: "bench", entry: "index.ts", packageName: "measured", ...options }, path.join(out.directory, "harness"));

  beforeEach(() => {
    repo = scratch();
    out = scratch();
    writeFiles(repo.directory, {
      "package.json": manifest("measured", "3.0.0"),
      "bench/package.json": manifest("bench", "0.0.0", {
        devDependencies: { tinybench: "^1", measured: "workspace:*", "measured-v2": "npm:measured@^2" }
      }),
      "bench/index.ts": 'import { scenarios } from "./scenarios.ts";\nexport default scenarios;\n',
      "bench/scenarios.ts": "export const scenarios = [];\n",
      "bench/fixtures/text.txt": "Ada",
      "bench/README.md": "Notes",
      "bench/node_modules/.cache/x": "",
      "node_modules/tinybench/package.json": manifest("tinybench", "1.2.0"),
      "node_modules/measured-v2/package.json": manifest("measured", "2.5.0"),
      "node_modules/measured/package.json": manifest("measured", "3.0.0")
    });
  });
  afterEach(() => {
    repo.remove();
    out.remove();
  });

  it("copies the harness out with the harness module, without its node_modules", async () => {
    const harness = await prepare();

    expect(existsSync(path.join(harness.directory, "scenarios.ts"))).toBe(true);
    expect(readFileSync(path.join(harness.directory, HARNESS_MODULE), "utf8")).toContain(`export * as module from "./${harness.entry}";`);
    expect(existsSync(path.join(harness.directory, "node_modules/.cache"))).toBe(false);
  });

  it("installs the harness's dependencies as the repository resolved them, but not the package or an alias of it, leaving the package's place empty for each commit's to be shown there", async () => {
    const harness = await prepare();

    expect(harness.key.dependencies).toEqual(["tinybench@1.2.0"]);
    expect(readdirSync(path.join(harness.directory, "node_modules/measured"))).toEqual([]);
    expect(existsSync(path.join(harness.directory, "node_modules/measured-v2"))).toBe(false);
  });

  it("changes the harness's part of the key with any file in its directory, but not with what its build writes", async () => {
    const before = (await prepare()).key.harness;
    const built = (await prepare({ build: "echo built > built.txt" })).key.harness;
    writeFiles(repo.directory, { "bench/fixtures/text.txt": "Grace" });

    expect(built).toBe(before);
    expect((await prepare()).key.harness).not.toBe(before);
  });

  it("runs the build input in the copy, in place of the build script", async () => {
    writeFiles(repo.directory, { "bench/package.json": manifest("bench", "0.0.0", { scripts: { build: "exit 1" } }) });
    const harness = await prepareHarness(
      { repoRoot: repo.directory, harness: "bench", entry: "dist/index.js", packageName: "measured", build: "mkdir dist && echo 'export default [];' > dist/index.js" },
      path.join(out.directory, "harness")
    );

    expect(readFileSync(path.join(harness.directory, "dist/index.js"), "utf8")).toBe("export default [];\n");
  });

  it("runs the harness's build script when there's no build input", async () => {
    writeFiles(repo.directory, { "bench/package.json": manifest("bench", "0.0.0", { scripts: { build: "touch built" } }) });

    expect(existsSync(path.join((await prepare()).directory, "built"))).toBe(true);
  });

  it("throws when a dependency of the harness isn't installed", async () => {
    writeFiles(repo.directory, { "bench/package.json": manifest("bench", "0.0.0", { devDependencies: { missing: "^1" } }) });

    await expect(prepare()).rejects.toThrow("the harness's dependency missing isn't installed");
  });

  it("throws where the harness imports the package statically", async () => {
    writeFiles(repo.directory, { "bench/scenarios.ts": 'import {\n  type Api,\n  greet\n} from "measured/web";\nexport const scenarios = [];\n' });

    await expect(prepare()).rejects.toThrow("scenarios.ts imports measured statically");
  });

  it("allows type-only and dynamic imports of the package, and imports of packages whose names start with its", async () => {
    writeFiles(repo.directory, {
      "bench/scenarios.ts":
        'import type { Api } from "measured";\nexport type { Web } from "measured/web";\nimport { a } from "measured-v2";\nexport const load = () => import("measured");\nexport const scenarios = [];\n'
    });

    await expect(prepare()).resolves.toBeDefined();
  });

  it("throws when the entry isn't there after the build", async () => {
    await expect(prepare({ build: "rm index.ts" })).rejects.toThrow("the harness's entry index.ts isn't there");
  });
});

describe("installPackage", () => {
  it("installs each commit's package in a directory never used before, removing the last one's, with its dependencies and peers inside it, as its install resolved them", async () => {
    const harness = scratch();
    const commit = scratch();
    writeFiles(harness.directory, { "node_modules/dep/package.json": manifest("dep", "9.0.0") });
    writeFiles(commit.directory, {
      "last/package.json": manifest("measured", "0.9.0"),
      "last/old.js": "",
      "package/package.json": manifest("measured", "1.0.0", {
        dependencies: { dep: "^1" },
        peerDependencies: { peer: "^2", absent: "^1" },
        peerDependenciesMeta: { absent: { optional: true } }
      }),
      "package/index.js": "",
      "source/node_modules/dep/package.json": manifest("dep", "1.4.0"),
      "source/node_modules/peer/package.json": manifest("peer", "2.1.0")
    });
    const install = (unpacked: string) =>
      installPackage(
        { directory: harness.directory, entry: "index.ts", packageName: "measured", key: { harness: "", dependencies: [] } },
        { sha: "abc", checkout: path.join(commit.directory, "source"), unpacked: path.join(commit.directory, unpacked), fingerprint: "", remove() {} }
      ).installed;
    const last = install("last");
    const installed = install("package");

    expect(installed).not.toBe(last);
    expect(existsSync(last)).toBe(false);
    expect(existsSync(path.join(installed, "old.js"))).toBe(false);
    expect(JSON.parse(readFileSync(path.join(installed, "node_modules/dep/package.json"), "utf8")).version).toBe("1.4.0");
    expect(existsSync(path.join(installed, "node_modules/peer"))).toBe(true);
    expect(existsSync(path.join(installed, "node_modules/absent"))).toBe(false);
    harness.remove();
    commit.remove();
  });
});

describe("installPackage, where the commit's install lacks a dependency", () => {
  it("installs its declared range, and says so", async () => {
    const harness = scratch();
    const commit = scratch();
    writeFiles(commit.directory, {
      "local-dep/package.json": manifest("local-dep", "3.1.0"),
      "source/package.json": manifest("measured", "1.0.0")
    });
    writeFiles(commit.directory, {
      "package/package.json": manifest("measured", "1.0.0", { dependencies: { "local-dep": `file:${path.join(commit.directory, "local-dep")}` } })
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { installed } = installPackage(
      { directory: harness.directory, entry: "index.ts", packageName: "measured", key: { harness: "", dependencies: [] } },
      { sha: "abcdef0123456789", checkout: path.join(commit.directory, "source"), unpacked: path.join(commit.directory, "package"), fingerprint: "", remove() {} }
    );

    expect(JSON.parse(readFileSync(path.join(installed, "node_modules/local-dep/package.json"), "utf8")).version).toBe("3.1.0");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("abcdef0123's install doesn't resolve local-dep, so installing its declared range"));
    log.mockRestore();
    harness.remove();
    commit.remove();
  });
});

describe("packageNameOf", () => {
  it("reads the name from the repository's package.json", () => {
    const repo = scratch();
    writeFiles(repo.directory, { "package.json": manifest("measured", "1.0.0") });

    expect(packageNameOf(repo.directory)).toBe("measured");
    repo.remove();
  });
});
