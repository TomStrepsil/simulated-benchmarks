import { POINT_SCHEMA_VERSION, type Gap, type Key, type Point, type Result } from "../src/point.ts";
import type { CommitRecord } from "../src/records.ts";

export const KEY: Key = { image: "sha256:image", arch: "arm64", runtime: "node", harness: "harness-1", dependencies: ["tinybench@1.0.0"], prepare: "" };
export const NEW_HARNESS: Key = { ...KEY, harness: "harness-2" };

/** A 40-character SHA from a short name, so records' files are named as for real commits. */
export const sha = (name: string) => name.padEnd(40, "0");

export const result = (benchmark: string, scenario = "small", cycles = 100): Result => ({ benchmark, scenario, cycles, instructions: cycles * 2 });

export function point(
  name: string,
  position: number,
  { key = KEY, era, results = [] as Result[], gaps = [] as Gap[], image = "image-1", subject = "[1] Change (#7)", pr = 7, labels = {} as Record<string, string[]> } = {} as {
    key?: Key;
    era?: string;
    results?: Result[];
    gaps?: Gap[];
    image?: string;
    subject?: string;
    pr?: number;
    labels?: Record<string, string[]>;
  }
): Point {
  return {
    schemaVersion: POINT_SCHEMA_VERSION,
    commit: { sha: sha(name), parent: "", position, date: "2026-01-01T00:00:00Z", subject, version: "1.0.0", ...(era && { era }), pr },
    key,
    image: { version: "24.20.0", valgrind: "3.26.0-0codspeed14", id: image },
    measuredAt: "2026-12-03T00:00:00Z",
    benchmarks: Object.fromEntries([...new Set(results.map(({ benchmark }) => benchmark))].map((id) => [id, { labels: labels[id] ?? [] }])),
    entryFailures: {},
    results,
    gaps
  };
}

export const pointRecord = (name: string, key = KEY): CommitRecord => ({ kind: "point", point: point(name, 1, { key }) });
export const unchangedRecord = (name: string): CommitRecord => ({ kind: "unchanged", unchanged: { sha: sha(name), parent: sha("parent") } });
export const failedRecord = (name: string): CommitRecord => ({ kind: "failed", failure: { sha: sha(name), position: 1, subject: "Change", error: "simulating failed" } });

export const recordsOf = (entries: Record<string, CommitRecord>) => new Map(Object.entries(entries).map(([name, record]) => [sha(name), record]));
