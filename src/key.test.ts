import { keyDifferences, sameKey } from "./key.ts";
import type { Key } from "./point.ts";

const key: Key = { image: "sha256:1", arch: "arm64", runtime: "node", harness: "h1", dependencies: ["a@1.0.0", "b@2.0.0"], prepare: "" };

describe("keyDifferences", () => {
  it("names each part that differs, in the key's order", () => {
    expect(keyDifferences(key, { ...key, harness: "h2", image: "sha256:2" })).toEqual(["the simulation image", "the harness"]);
  });

  it("lists the dependencies removed and added", () => {
    expect(keyDifferences(key, { ...key, dependencies: ["a@1.1.0", "b@2.0.0"] })).toEqual(["the harness's dependencies (-a@1.0.0, +a@1.1.0)"]);
  });

  it("is empty for keys that are comparable", () => {
    expect(keyDifferences(key, { ...key, dependencies: [...key.dependencies] })).toEqual([]);
    expect(sameKey(key, { ...key })).toBe(true);
  });
});
