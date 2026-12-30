# Records and the point schema

The history lives on the records branch (default `gh-pages`) under the records directory (default `performance/`), in a directory per comparability key:

| Path | What it is |
| --- | --- |
| `keys/<id>/key.json` | The key the directory's records were measured with |
| `keys/<id>/<sha>.json` | A point: one commit's simulated costs |
| `keys/<id>/<sha>.package-unchanged.json` | A marker: the commit's package doesn't differ from its parent's, so it has no point |
| `keys/<id>/<sha>.measure-failed.json` | A marker: the commit's measurement failed, with why: the commit couldn't be prepared or loaded, every scenario's simulation failed, or simulation couldn't run at all |
| `rebuild-<runtime>.json` | When the runtime's history was last replaced by one measured with a newer key, and why |
| `index.html` | The first runtime's page, generated from its history shown |
| `<runtime>.html` | Each other runtime's page, such as `deno.html` |

`<id>` is the first 16 hex digits of a SHA-256 of the key and the point schema's version. Each runtime's keys are a history of their own. A runtime's page shows its newest key whose records reach `since`, or its newest key while none does; once that newest key's records reach `since`, the runtime's other keys' directories are removed. A commit has one record in each key's directory. Records are JSON.

## Key file

```ts
interface KeyFile {
  schemaVersion: number;  // the point schema the records were written in
  key: Point["key"];
  planned: string;        // when the latest run to measure with the key was planned, ISO 8601: the latest is the newest key
}
```

## Point, schema version 1

```ts
interface Point {
  schemaVersion: 1;
  commit: {
    sha: string;
    parent: string;          // first parent, "" for a root commit
    position: number;        // place in the branch's first-parent history, from 1
    date: string;            // committer date, ISO 8601
    subject: string;
    version: string;         // the version the commit's package declares
    era?: string;            // the era whose detect matched, when the harness has eras
    pr?: number;             // the PR its subject says merged it
  };
  key: {                     // points compare only where every part is equal
    image: string;           // the image's pinned digest, or its build context's hash when built on the runner
    arch: string;            // "arm64" or "x64"
    runtime: "node" | "deno" | "bun";
    harness: string;         // hash of every file in the harness directory but node_modules, before any build
    dependencies: string[];  // each package installed for the harness, "name@version", sorted
    prepare: string;         // the prepare hook, "" for the default
  };
  image: { version: string; valgrind: string; id: string };  // the image as run: the runtime's version, valgrind's, and the image id
  measuredAt: string;
  benchmarks: Record<string, { labels: string[] }>;
  entryFailures: Record<string, string>;  // each entry that failed to load, by subpath
  results: { benchmark: string; scenario: string; cycles: number; instructions: number }[];
  gaps: { benchmark: string; scenario: string; reason: "unsupported" | "invalid" | "simulation-failed"; detail: string }[];
}
```

A gap is a scenario with no result at the commit, and `detail` says why:

- `unsupported`: the scenario threw `Unsupported` in its check, so the commit can't express it.
- `invalid`: its untimed check threw, failed, or didn't finish in time, so its output is wrong at this commit.
- `simulation-failed`: it passed its check, but its simulation failed, such as a process that exited with an error, that valgrind reported on, or that threw `Unsupported` though its check didn't. The commit's other scenarios keep their results. As this is more likely the runner than the commit, `retry-failed` simulates such a commit again. It was added without raising `schemaVersion`, as an additive change.

`cycles` is CodSpeed's estimate of the cycles one run takes with optimisation off, in its own scaled units, leaving out what glibc's allocator and formatted output do inside each call; `instructions` is what callgrind counted. Compare them only between points with equal keys.

## Markers

```ts
interface PackageUnchanged {
  sha: string;
  parent: string;
}

interface MeasureFailed {
  sha: string;
  position: number;
  subject: string;
  pr?: number;
  error: string;
}
```

A commit gets a `measure-failed` marker, not a point with a gap for every scenario, where every scenario that passed its check failed in simulation, or where simulation couldn't run at all (docker couldn't start the simulation's container, or the image couldn't start valgrind or the runtime), as the cause is then the runner, not the commit.

## Versioning

An additive change keeps `schemaVersion`, and readers take records as they are. A breaking change raises it, in a major release, which gives every key a new directory, so the next run rebuilds the history.
