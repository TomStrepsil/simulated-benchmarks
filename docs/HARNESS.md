# The harness

The harness is a directory with its own `package.json`, which may be a workspace member. At each commit the action copies it out of the repository, with the dependencies HEAD's lockfile installed for it, and installs the commit's packed package into the copy's `node_modules/<name>`. The package's own dependencies are installed at the versions that commit's lockfile resolved (the log says where a version falls back to the declared range).

The harness is built in its copy by `harness-build` or, without one, by its `build` script, if it has one; otherwise `entry` runs as it is, with Node's type stripping for TypeScript. The build runs before any commit's package is installed, so it must not need the package.

The entry module default-exports a benchmark, or an array of them:

```ts
// benchmarks/index.ts
import type { Benchmark, Entries } from "simulated-benchmarks";

const parse: Benchmark<Entries> = {
  id: "parse",
  labels: ["parsing", "small inputs"],
  scenarios: [
    {
      name: "one line",
      setup: () => "a = 1",
      run: (entries, text) => (entries["."]!.parse as (text: string) => unknown)(text),
      check: (output) => {
        if (JSON.stringify(output) !== '{"a":1}') throw new Error(`parsed ${JSON.stringify(output)}`);
      }
    }
  ]
};

export default parse;
```

- `run` is the only part measured. It runs 12 times to warm up, then four more after a garbage collection, then once under measurement, each scenario in a process of its own, so it must repeat.
- So that a cost repeats to the instruction, a simulation on Node, Deno or workerd collects young garbage with V8's minor mark-sweep collector, not the scavenger they use by default, and every simulation gives each thread a clock that starts at 2000-01-01 and moves on a microsecond per read. A `run` that waits on real I/O, such as files or the network, won't repeat exactly, as when that I/O completes is real.
- `setup` runs before each of those runs, unmeasured, and gives that run its state, so `run` may change it: empty a queue, fill a cache. Build what's slow to make and never changes outside `setup`, at the top of the module, as each scenario's process would otherwise build it 17 times under valgrind.
- `check` runs once, untimed, on what `run` returned. A scenario whose check throws gets an *invalid* gap at that commit, not a point, so a wrong answer never charts as a fast one.
- A scenario that throws `Unsupported` gets an *unsupported* gap.
- A scenario that passes its check but whose simulation fails gets a *simulation-failed* gap with the error, and the commit's other scenarios still chart. The commit is recorded as failed instead only when every scenario's simulation fails, or simulation can't run at all.
- `labels` group the charts: the first is the group, the rest title the chart.
- Benchmark ids and scenario names are series on the page, so keep them stable.

The harness must not import the package statically: the action fails before simulating anything if it does. Each commit's exports reach the benchmarks as arguments instead.

## Entries

By default the benchmarks get `{ ".": <the package's main exports> }`. A package with several entry points lists the subpaths to load:

```ts
export const entries = [".", "./web", "./node"];
```

A subpath that fails to load at a commit is `undefined`, and the point records why.

## Eras

Packages change shape: exports get renamed, signatures change. Rather than branching inside benchmarks, a harness can define one `Api` and bind each shape onto it with `eras`, newest first:

```ts
import type { Benchmark, Entries, Era } from "simulated-benchmarks";

export interface Api {
  parse(text: string): unknown;
  parseStream?(chunks: string[]): unknown;
}

export const eras: Era<Api, Entries>[] = [
  {
    name: "v2",
    detect: (entries) => typeof entries["."]?.parse === "function",
    bind: (entries) => entries["."] as unknown as Api
  },
  {
    name: "v1",
    detect: (entries) => typeof entries["."]?.load === "function",
    bind: (entries) => ({ parse: entries["."]!.load as Api["parse"], parseStream: undefined })
  }
];
```

At each commit the first era whose `detect` matches binds the commit's exports, and its name is the band on the page. A commit no era matches is recorded as failed. A member bound as `undefined` throws `Unsupported` when a scenario reads it, so a feature added later needs no era of its own: earlier commits just show gaps.

## Typing old shapes

Old versions can be typed through type-only aliased devDependencies of the harness:

```json
{
  "devDependencies": {
    "my-parser-v1": "npm:my-parser@^1"
  }
}
```

```ts
import type { Era } from "simulated-benchmarks";
import type * as Current from "my-parser";

const v2: Era<Api, { ".": typeof Current }> = {
  name: "v2",
  detect: (entries) => typeof entries["."].parse === "function",
  bind: (entries) => entries["."]
};

const v1: Era<Api, { ".": typeof import("my-parser-v1") }> = {
  name: "v1",
  detect: (entries) => typeof entries["."].load === "function",
  bind: (entries) => ({ parse: entries["."].load })
};

export const eras = [v2, v1];
```

Type-only imports (`import type`, `typeof import()`) are erased, so they aren't static imports of the package. Aliases of the measured package are left out of the harness's copy. A shape never published has no package to alias: type its entries as `unknown` and cast.
