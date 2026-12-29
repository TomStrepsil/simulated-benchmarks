import type { Key } from "./point.ts";

const SCALAR_PARTS = ["image", "arch", "runtime", "harness", "prepare"] as const;

const PART_NAMES: Record<(typeof SCALAR_PARTS)[number], string> = {
  image: "the simulation image",
  arch: "the architecture",
  runtime: "the runtime",
  harness: "the harness",
  prepare: "the prepare hook"
};

function dependencyChanges(before: string[], after: string[]): string | undefined {
  const removed = before.filter((entry) => !after.includes(entry));
  const added = after.filter((entry) => !before.includes(entry));
  if (removed.length === 0 && added.length === 0) return undefined;
  return `the harness's dependencies (${[...removed.map((entry) => `-${entry}`), ...added.map((entry) => `+${entry}`)].join(", ")})`;
}

/** What differs from one key to the other, in words, in the order the key lists its parts: empty when they're comparable. */
export function keyDifferences(before: Key, after: Key): string[] {
  const dependencies = dependencyChanges(before.dependencies, after.dependencies);
  return [...SCALAR_PARTS.filter((part) => before[part] !== after[part]).map((part) => PART_NAMES[part]), ...(dependencies ? [dependencies] : [])];
}

export const sameKey = (x: Key, y: Key) => keyDifferences(x, y).length === 0;
