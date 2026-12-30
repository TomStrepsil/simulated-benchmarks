# simulated-benchmarks

Deterministic performance history for JavaScript packages, on Node, Deno, Bun, workerd, the SpiderMonkey shell and QuickJS.

A GitHub Action that runs your benchmarks at every commit under [valgrind](https://valgrind.org/), which counts the work done rather than the time taken. The counts repeat on any runner of the same architecture, exactly or to within a few instructions in a million, so commits measured months apart compare. The history is charted on GitHub Pages.

## Quick start

1. Add a benchmark in `benchmarks/index.ts`, beside a `package.json` for its dependencies. Your package's exports arrive as an argument, so don't import it:

   ```ts
   export default {
     id: "parse",
     scenarios: [
       {
         name: "one line",
         run: (entries) => entries["."].parse("a = 1"),
         check: (output) => {
           if (output.a !== "1") throw new Error("wrong answer");
         }
       }
     ]
   };
   ```

2. In the repository's settings, under Pages, set the source to GitHub Actions.
3. Add a workflow:

   ```yaml
   name: Performance history

   on:
     push:
       branches: [main]
     workflow_dispatch:

   concurrency:
     group: simulated-benchmarks
     cancel-in-progress: false

   jobs:
     history:
       runs-on: ubuntu-24.04-arm
       timeout-minutes: 360
       permissions:
         contents: write
         pages: write
         id-token: write
       environment:
         name: github-pages
         url: ${{ steps.history.outputs.page-url }}
       steps:
         - uses: actions/checkout@v7
           with:
             fetch-depth: 0
             persist-credentials: false
         - id: history
           uses: TomStrepsil/simulated-benchmarks@v1
   ```

The page appears at `https://<owner>.github.io/<repository>/performance/`. A long history fills in over several runs, newest commits first.

## How far to trust a point

A step in the history means the work your code does changed, not that users will notice. Benchmarks run unoptimised, and the optimising compilers used in production often shrink or remove the difference. Timed on bare metal in production's optimised code, [66 of 67 simulated changes over 15% were real, and 56 of 111 smaller ones](docs/ACCURACY.md). A slowdown that only optimised code has won't show at all.

So use a step to find the commit, then [time that commit and the one before it](docs/TIMING.md) to decide whether it matters. [More on trusting a point](docs/MEASUREMENT.md#how-far-to-trust-a-point).

## Documentation

- [Using the action](docs/USAGE.md): inputs, runtimes and versions, rebuilds, the CLI
- [The harness](docs/HARNESS.md): writing benchmarks, and following a package as its exports change
- [What a point measures](docs/MEASUREMENT.md): why costs repeat, and what they leave out
- [Timing a step](docs/TIMING.md): checking whether it matters, on Bencher or your own machine
- [Accuracy](docs/ACCURACY.md): simulated changes checked against timed ones, with the evidence to check it yourself
- [Records](docs/POINTS.md) and [glossary](docs/GLOSSARY.md)
