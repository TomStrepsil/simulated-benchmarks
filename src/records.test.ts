import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { failedRecord, KEY, NEW_HARNESS, point, pointRecord, recordsOf, sha, unchangedRecord } from "../test/records.ts";
import type { Gap, Key } from "./point.ts";
import { scratch } from "../test/repository.ts";
import { applyRecords, keyId, KEYS, readKeys, shownHistory, unmeasured, type ApplyOptions } from "./records.ts";

const commits = ["c", "b", "a"].map(sha);
const NOW = new Date("2026-12-18T00:00:00Z");

describe("keyId", () => {
  it("names a key's directory the same however its parts are ordered, and another key's differently", () => {
    const reordered = Object.fromEntries(Object.entries(KEY).reverse()) as typeof KEY;

    expect(keyId(reordered)).toBe(keyId(KEY));
    expect(keyId(NEW_HARNESS)).not.toBe(keyId(KEY));
  });
});

describe("unmeasured", () => {
  const records = recordsOf({ a: pointRecord("a"), b: failedRecord("b") });
  const gap = (reason: Gap["reason"]): Gap => ({ benchmark: "regex", scenario: "small", reason, detail: "why" });

  it("gives the commits with no record, in the order given", () => {
    expect(unmeasured(records, commits, false)).toEqual([sha("c")]);
  });

  it("gives those whose simulation failed too, when retrying them", () => {
    expect(unmeasured(records, commits, true)).toEqual([sha("c"), sha("b")]);
  });

  it("gives those with a scenario whose simulation failed too, when retrying, but not those with only other gaps", () => {
    const withGaps = recordsOf({
      a: { kind: "point", point: point("a", 1, { gaps: [gap("unsupported"), gap("simulation-failed")] }) },
      b: { kind: "point", point: point("b", 2, { gaps: [gap("invalid"), gap("unsupported")] }) },
      c: pointRecord("c")
    });

    expect(unmeasured(withGaps, commits, false)).toEqual([]);
    expect(unmeasured(withGaps, commits, true)).toEqual([sha("a")]);
  });
});

describe("applyRecords and shownHistory", () => {
  let records: ReturnType<typeof scratch>;
  const apply = (options: Partial<ApplyOptions>) =>
    applyRecords({ directory: records.directory, measured: new Map(), key: KEY, planned: "2026-12-02T00:00:00Z", commits, ...options }, NOW);
  const shown = () => shownHistory(readKeys(records.directory), sha("a"));
  beforeEach(() => (records = scratch()));
  afterEach(() => records.remove());

  it("adds records to their key's directory, and shows them", () => {
    expect(apply({ measured: recordsOf({ c: pointRecord("c"), b: unchangedRecord("b") }) })).toEqual({ superseded: false, replaced: false });
    const { shown: history, rebuilding } = shown();

    expect(history).toMatchObject({ id: keyId(KEY), key: KEY, planned: "2026-12-02T00:00:00Z" });
    expect([...history!.records.keys()].sort()).toEqual([sha("b"), sha("c")]);
    expect(rebuilding).toBeUndefined();
  });

  it("keeps showing an older key's history, which reaches the first commit, while a newer key's doesn't yet", () => {
    apply({ measured: recordsOf({ c: pointRecord("c"), b: pointRecord("b"), a: pointRecord("a") }), planned: "2026-12-01T00:00:00Z" });
    apply({ key: NEW_HARNESS, measured: recordsOf({ c: pointRecord("c", NEW_HARNESS) }) });
    const { shown: history, rebuilding } = shown();

    expect(history?.key).toEqual(KEY);
    expect(rebuilding?.key).toEqual(NEW_HARNESS);
  });

  it("replaces every older key's records once the newer key's reach the first commit, and logs why", () => {
    apply({ measured: recordsOf({ c: pointRecord("c"), b: pointRecord("b"), a: pointRecord("a") }), planned: "2026-12-01T00:00:00Z" });
    apply({ key: NEW_HARNESS, measured: recordsOf({ c: pointRecord("c", NEW_HARNESS) }) });

    expect(apply({ key: NEW_HARNESS, measured: recordsOf({ b: pointRecord("b", NEW_HARNESS), a: pointRecord("a", NEW_HARNESS) }) })).toEqual({ superseded: false, replaced: true });
    expect(readKeys(records.directory).map(({ id }) => id)).toEqual([keyId(NEW_HARNESS)]);
    expect(existsSync(path.join(records.directory, KEYS, keyId(KEY)))).toBe(false);
    expect(JSON.parse(readFileSync(path.join(records.directory, "rebuild-node.json"), "utf8"))).toEqual({ at: NOW.toISOString(), because: ["the harness changed"] });
  });

  it("keeps each runtime's history apart: one runtime's newer key replaces none of another's records", () => {
    const deno: Key = { ...KEY, runtime: "deno", image: "sha256:deno" };
    apply({ measured: recordsOf({ c: pointRecord("c"), b: pointRecord("b"), a: pointRecord("a") }), planned: "2026-12-01T00:00:00Z" });

    expect(apply({ key: deno, measured: recordsOf({ c: pointRecord("c", deno), b: pointRecord("b", deno), a: pointRecord("a", deno) }) })).toEqual({ superseded: false, replaced: false });
    expect(apply({ measured: recordsOf({ c: pointRecord("c") }), planned: "2026-12-01T00:00:00Z" })).toEqual({ superseded: false, replaced: false });
    expect(readKeys(records.directory).map(({ key }) => key.runtime).sort()).toEqual(["deno", "node"]);
    expect(existsSync(path.join(records.directory, "rebuild-deno.json"))).toBe(false);
  });

  it("adds nothing when a run planned later has measured with another key, as this run's key is no longer the newest", () => {
    apply({ key: NEW_HARNESS, measured: recordsOf({ c: pointRecord("c", NEW_HARNESS) }), planned: "2026-12-03T00:00:00Z" });

    expect(apply({ measured: recordsOf({ b: pointRecord("b") }) })).toEqual({ superseded: true, replaced: false });
    expect(readKeys(records.directory).map(({ id }) => id)).toEqual([keyId(NEW_HARNESS)]);
  });

  it("makes a key newest again when a run planned later measures with it, as when a harness change is reverted", () => {
    apply({ measured: recordsOf({ c: pointRecord("c") }), planned: "2026-12-01T00:00:00Z" });
    apply({ key: NEW_HARNESS, measured: recordsOf({ c: pointRecord("c", NEW_HARNESS) }), planned: "2026-12-02T00:00:00Z" });
    apply({ measured: recordsOf({ b: pointRecord("b") }), planned: "2026-12-03T00:00:00Z" });

    expect(readKeys(records.directory).map(({ key }) => key)).toEqual([KEY, NEW_HARNESS]);
  });
});
