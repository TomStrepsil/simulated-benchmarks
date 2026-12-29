import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { json, repository, scratch, writeFiles } from "../test/repository.ts";
import { packageFingerprint, preparePackage } from "./prepare.ts";


describe("packageFingerprint", () => {
  let unpacked: ReturnType<typeof scratch>;
  beforeEach(() => {
    unpacked = scratch();
    writeFiles(unpacked.directory, { "package.json": json({ name: "measured", version: "1.0.0" }), "lib/index.js": "export const a = 1;\n" });
  });
  afterEach(() => unpacked.remove());

  it("ignores the version, so a release that changes nothing else keeps it", () => {
    const before = packageFingerprint(unpacked.directory);
    writeFiles(unpacked.directory, { "package.json": json({ name: "measured", version: "1.0.1" }) });

    expect(packageFingerprint(unpacked.directory)).toBe(before);
  });

  it("changes with any file's content, or a new file", () => {
    const before = packageFingerprint(unpacked.directory);
    writeFiles(unpacked.directory, { "lib/extra.js": "" });
    const added = packageFingerprint(unpacked.directory);
    writeFiles(unpacked.directory, { "lib/index.js": "export const a = 2;\n" });

    expect(added).not.toBe(before);
    expect(packageFingerprint(unpacked.directory)).not.toBe(added);
  });
});

describe("preparePackage", () => {
  let repo: ReturnType<typeof repository>;
  let work: ReturnType<typeof scratch>;
  beforeEach(() => {
    repo = repository();
    work = scratch();
  });
  afterEach(() => {
    repo.remove();
    work.remove();
  });

  it("by default, installs from the commit's lockfile, runs prepublishOnly and packs the package", () => {
    const sha = repo.commit("A package", {
      "package.json": json({ name: "measured", version: "1.0.0", files: ["lib"], scripts: { prepublishOnly: "mkdir -p lib && echo built > lib/built.txt" } }),
      "package-lock.json": json({ name: "measured", version: "1.0.0", lockfileVersion: 3, requires: true, packages: { "": { name: "measured", version: "1.0.0" } } }),
      "src/index.ts": ""
    });
    const prepared = preparePackage({ repoRoot: repo.directory, sha, scratch: work.directory, prepare: "" });

    expect(readFileSync(path.join(prepared.unpacked, "lib/built.txt"), "utf8")).toBe("built\n");
    expect(prepared.fingerprint).toBe(packageFingerprint(prepared.unpacked));
    prepared.remove();
  });

  it("by default, installs a commit whose devEngines gives a range of its package manager with corepack's default, giving its scripts the same one", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const sha = repo.commit("A package", {
      "package.json": json({
        name: "measured",
        version: "1.0.0",
        files: ["lib"],
        devEngines: { packageManager: { name: "npm", version: ">=1" } },
        scripts: { prepack: "npm run build", build: 'mkdir -p lib && command -v npm > lib/npm.txt' }
      }),
      "package-lock.json": json({ name: "measured", version: "1.0.0", lockfileVersion: 3, requires: true, packages: { "": { name: "measured", version: "1.0.0" } } })
    });
    const prepared = preparePackage({ repoRoot: repo.directory, sha, scratch: work.directory, prepare: "" });

    expect(path.basename(path.dirname(readFileSync(path.join(prepared.unpacked, "lib/npm.txt"), "utf8").trim()))).toMatch(/^package-manager-/);
    expect(error.mock.calls.flat()).toEqual([expect.stringMatching(/^package\.json pins no exact version of npm, but devEngines asks for >=1, so running corepack's default, \d+\.\d+\.\d+$/)]);
    error.mockRestore();
    prepared.remove();
  });

  it("makes the package with the prepare hook, which writes its tarball where it's told", () => {
    const sha = repo.commit("A package", { "package.json": json({ name: "measured", version: "1.0.0" }), "index.js": "" });
    const prepared = preparePackage({
      repoRoot: repo.directory,
      sha,
      scratch: work.directory,
      prepare: 'tar -czf "$SIMULATED_BENCHMARKS_PACK_DESTINATION/x.tgz" -C .. "$(basename "$PWD")"'
    });

    expect(JSON.parse(readFileSync(path.join(prepared.unpacked, "package.json"), "utf8")).name).toBe("measured");
    prepared.remove();
  });

  it("throws, leaving nothing behind, when the prepare hook leaves no tarball", () => {
    const sha = repo.commit("A package", { "package.json": json({ name: "measured", version: "1.0.0" }) });

    expect(() => preparePackage({ repoRoot: repo.directory, sha, scratch: work.directory, prepare: "true" })).toThrow(
      "prepare left 0 tarballs, not one"
    );
    expect(readdirSync(work.directory)).toEqual([]);
  });
});
