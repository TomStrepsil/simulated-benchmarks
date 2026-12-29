import { existsSync, readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import { json, scratch, writeFiles } from "../test/repository.ts";
import { DependencyTree, resolvePackage } from "./dependencies.ts";

const manifest = (name: string, version: string, dependencies: Record<string, string> = {}) => json({ name, version, dependencies });
const versionAt = (directory: string) => JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")).version;

describe("DependencyTree", () => {
  let from: ReturnType<typeof scratch>;
  let into: ReturnType<typeof scratch>;
  beforeEach(() => {
    from = scratch();
    into = scratch();
  });
  afterEach(() => {
    from.remove();
    into.remove();
  });

  it("copies a package and what it depends on, flat where nothing conflicts", () => {
    writeFiles(from.directory, {
      "node_modules/a/package.json": manifest("a", "1.0.0", { b: "^2" }),
      "node_modules/a/index.js": "export default 1;\n",
      "node_modules/b/package.json": manifest("b", "2.0.0"),
      "node_modules/unused/package.json": manifest("unused", "1.0.0")
    });
    const tree = new DependencyTree(into.directory);

    expect(tree.place("a", from.directory)).toBe(true);
    expect(tree.copied()).toEqual(["a@1.0.0", "b@2.0.0"]);
    expect(existsSync(path.join(into.directory, "node_modules/a/index.js"))).toBe(true);
    expect(existsSync(path.join(into.directory, "node_modules/unused"))).toBe(false);
  });

  it("nests a version that conflicts with one already found from there, as the install resolved it", () => {
    writeFiles(from.directory, {
      "node_modules/a/package.json": manifest("a", "1.0.0", { c: "^1" }),
      "node_modules/b/package.json": manifest("b", "1.0.0", { c: "^2" }),
      "node_modules/b/node_modules/c/package.json": manifest("c", "2.0.0"),
      "node_modules/c/package.json": manifest("c", "1.0.0")
    });
    const tree = new DependencyTree(into.directory);
    tree.place("a", from.directory);
    tree.place("b", from.directory);

    expect(versionAt(path.join(into.directory, "node_modules/c"))).toBe("1.0.0");
    expect(versionAt(path.join(into.directory, "node_modules/b/node_modules/c"))).toBe("2.0.0");
  });

  it("copies what a link resolves to, as pnpm's store lays packages out", () => {
    writeFiles(from.directory, {
      "node_modules/.pnpm/a@1.0.0/node_modules/a/package.json": manifest("a", "1.0.0", { b: "^1" }),
      "node_modules/.pnpm/a@1.0.0/node_modules/b/package.json": manifest("b", "1.0.0")
    });
    symlinkSync(path.join(from.directory, "node_modules/.pnpm/a@1.0.0/node_modules/a"), path.join(from.directory, "node_modules/a"));
    const tree = new DependencyTree(into.directory);
    tree.place("a", from.directory);

    expect(tree.copied()).toEqual(["a@1.0.0", "b@1.0.0"]);
  });

  it("never copies a reserved name, so what needs it finds the copy at the root", () => {
    writeFiles(from.directory, {
      "node_modules/plugin/package.json": manifest("plugin", "1.0.0", { measured: "*" }),
      "node_modules/measured/package.json": manifest("measured", "9.9.9")
    });
    const tree = new DependencyTree(into.directory, ["measured"]);
    tree.place("plugin", from.directory);

    expect(tree.copied()).toEqual(["plugin@1.0.0"]);
  });

  it("gives false for a package the install doesn't have", () => {
    expect(new DependencyTree(into.directory).place("missing", from.directory)).toBe(false);
  });
});

describe("resolvePackage", () => {
  it("finds the nearest node_modules up the tree", () => {
    const directory = scratch();
    writeFiles(directory.directory, { "node_modules/a/package.json": manifest("a", "1.0.0"), "deep/er/file.txt": "" });

    expect(resolvePackage("a", path.join(directory.directory, "deep/er"))).toBe(path.join(directory.directory, "node_modules/a"));
    directory.remove();
  });
});
