import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { keyDifferences } from "./key.ts";
import { POINT_SCHEMA_VERSION, type Failure, type Key, type Point, type Unchanged } from "./point.ts";
import type { Runtime } from "./runtime.ts";

/** Holds a directory of records for each comparability key, named by {@link keyId}. */
export const KEYS = "keys";
/** When a runtime's history was last replaced by one measured with a newer key, and why. */
export const rebuildLog = (runtime: Runtime) => `rebuild-${runtime}.json`;
const KEY_FILE = "key.json";

/** A commit's one record: a point, or a marker saying why it has none. */
export type CommitRecord = { kind: "point"; point: Point } | { kind: "unchanged"; unchanged: Unchanged } | { kind: "failed"; failure: Failure };

const SUFFIXES: Record<CommitRecord["kind"], string> = { point: ".json", unchanged: ".package-unchanged.json", failed: ".measure-failed.json" };
const RECORD_FILE = /^([0-9a-f]{40}|[0-9a-f]{64})(\.package-unchanged|\.measure-failed)?\.json$/;
const KEY_ID_LENGTH = 16;

function recordOf(file: string, content: unknown): CommitRecord {
  if (file.endsWith(SUFFIXES.unchanged)) return { kind: "unchanged", unchanged: content as Unchanged };
  if (file.endsWith(SUFFIXES.failed)) return { kind: "failed", failure: content as Failure };
  return { kind: "point", point: content as Point };
}

/** Each commit's record in `directory`, by SHA: none when it doesn't exist. */
export function readRecords(directory: string): Map<string, CommitRecord> {
  if (!existsSync(directory)) return new Map();
  return new Map(
    readdirSync(directory).flatMap((file) => {
      const [, sha] = RECORD_FILE.exec(file) ?? [];
      return sha ? [[sha, recordOf(file, JSON.parse(readFileSync(path.join(directory, file), "utf8")))] as const] : [];
    })
  );
}

const writeJson = (file: string, content: unknown) => writeFileSync(file, `${JSON.stringify(content, null, 2)}\n`);

/** Writes a commit's record, replacing any other it had, so a commit has one. */
export function writeRecord(directory: string, sha: string, record: CommitRecord): void {
  mkdirSync(directory, { recursive: true });
  for (const suffix of Object.values(SUFFIXES)) rmSync(path.join(directory, `${sha}${suffix}`), { force: true });
  writeJson(path.join(directory, `${sha}${SUFFIXES[record.kind]}`), record.kind === "point" ? record.point : record.kind === "unchanged" ? record.unchanged : record.failure);
}

/** The name of a key's directory: a hash of the key and the point schema, so that records measured with another of either go elsewhere. */
export function keyId(key: Key): string {
  const identity: Record<string, unknown> = { schemaVersion: POINT_SCHEMA_VERSION, ...key };
  return createHash("sha256").update(JSON.stringify(identity, Object.keys(identity).sort())).digest("hex").slice(0, KEY_ID_LENGTH);
}

/** What a key's records were measured with: `keys/<id>/key.json`. */
export interface KeyFile {
  schemaVersion: number;
  key: Key;
  /** When the latest run to measure with the key was planned: the key planned latest is the newest. */
  planned: string;
}

export interface KeyRecords extends KeyFile {
  id: string;
  records: Map<string, CommitRecord>;
}

/** Each key's records under the records' directory, the newest key first. */
export function readKeys(directory: string): KeyRecords[] {
  const keys = path.join(directory, KEYS);
  if (!existsSync(keys)) return [];
  return readdirSync(keys)
    .filter((id) => existsSync(path.join(keys, id, KEY_FILE)))
    .map((id): KeyRecords => ({ id, ...JSON.parse(readFileSync(path.join(keys, id, KEY_FILE), "utf8")), records: readRecords(path.join(keys, id)) }))
    .toSorted((x, y) => y.planned.localeCompare(x.planned));
}

/**
 * The keys of one runtime's history, the newest first. Each runtime's keys are
 * a history of their own: a newer key replaces only older keys of its runtime.
 */
export const keysOfRuntime = (keys: KeyRecords[], runtime: Runtime) => keys.filter(({ key }) => key.runtime === runtime);

/** Whether a commit's simulation failed: the whole commit's, or one of its scenarios'. */
const simulationFailed = (record: CommitRecord) =>
  record.kind === "failed" || (record.kind === "point" && record.point.gaps.some(({ reason }) => reason === "simulation-failed"));

/** The commits, in the order given, that have no record, or one whose simulation failed, wholly or for a scenario, when `retryFailed`. */
export const unmeasured = (records: Map<string, CommitRecord>, commits: string[], retryFailed: boolean) =>
  commits.filter((sha) => {
    const record = records.get(sha);
    return record === undefined || (retryFailed && simulationFailed(record));
  });

/**
 * The history to show of one runtime's keys: the newest key whose records
 * reach `oldest`, the first commit measured, or else the newest key; and a
 * newer key still being measured, as a rebuild, when there is one. A history
 * never mixes keys, so points measured with one never compare with another's.
 */
export function shownHistory(keys: KeyRecords[], oldest: string): { shown?: KeyRecords; rebuilding?: KeyRecords } {
  const shown = keys.find(({ records }) => records.has(oldest)) ?? keys[0];
  return { shown, ...(keys[0] !== shown && { rebuilding: keys[0] }) };
}

/** Why the history measured with one key was, or is being, measured again with another. */
export function reasonsFor(from: KeyFile, to: KeyFile): string[] {
  if (from.schemaVersion !== to.schemaVersion) return ["the point schema changed"];
  return keyDifferences(from.key, to.key).map((part) => `${part} changed`);
}

/** When the history was last replaced, and why. */
export interface RebuildLog {
  at: string;
  because: string[];
}

export interface ApplyOptions {
  /** The records' directory, on the records branch. */
  directory: string;
  /** The records this run measured, by SHA. */
  measured: Map<string, CommitRecord>;
  key: Key;
  /** When this run was planned. */
  planned: string;
  /** The branch's first-parent commits back to `since`, newest first. */
  commits: string[];
}

export interface Applied {
  /** Whether the records were dropped, as a run planned later has measured with another key meanwhile. */
  superseded: boolean;
  /** Whether this key's records reached `since`, so replaced those of every older key. */
  replaced: boolean;
}

/**
 * Adds a run's records to its key's directory, as the records are now, which
 * may have moved on since the run was planned. A run overtaken by one
 * planned later with another key of its runtime adds nothing, as its key is
 * no longer the newest. Once the key's records reach the oldest commit, every
 * other key of its runtime goes, and the runtime's rebuild log says why.
 */
export function applyRecords({ directory, measured, key, planned, commits }: ApplyOptions, now = new Date()): Applied {
  const id = keyId(key);
  const keys = keysOfRuntime(readKeys(directory), key.runtime);
  const others = keys.filter((other) => other.id !== id);
  if (others.some((other) => other.planned > planned)) return { superseded: true, replaced: false };
  const own = path.join(directory, KEYS, id);
  for (const [sha, record] of measured) writeRecord(own, sha, record);
  const previous = keys.find((other) => other.id === id);
  const file: KeyFile = { schemaVersion: POINT_SCHEMA_VERSION, key, planned: previous && previous.planned > planned ? previous.planned : planned };
  writeJson(path.join(own, KEY_FILE), file);
  if (others.length === 0 || !readRecords(own).has(commits.at(-1)!)) return { superseded: false, replaced: false };
  const replaced = shownHistory(others, commits.at(-1)!).shown!;
  const log: RebuildLog = { at: now.toISOString(), because: reasonsFor(replaced, file) };
  writeJson(path.join(directory, rebuildLog(key.runtime)), log);
  for (const other of others) rmSync(path.join(directory, KEYS, other.id), { recursive: true, force: true });
  return { superseded: false, replaced: true };
}
