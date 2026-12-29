# Using the action

The workflow, its inputs, the runtimes it simulates on, and what makes it start a history again. [The harness](HARNESS.md) covers writing the benchmarks.

## The workflow

The [README's quick start](../README.md#quick-start) has a workflow to copy.

The npm package isn't published yet, but the action doesn't need it: a harness's `import type` lines from `simulated-benchmarks` are erased before it runs.

The first run simulates commits newest first until `budget` minutes are spent (300 by default), then publishes what it has. Later runs carry on back to `since`, so a long history fills in over several runs. The page is at `https://<owner>.github.io/<repository>/performance/`. It links each commit to the PR its subject names: a merge commit's `Merge pull request #12`, or a squashed commit's `(#12)`.

The action needs the whole history (`fetch-depth: 0`). It installs the repository with its lockfile's package manager, and sets up Node on the runner itself, at the version simulated on where Node is one of the `runtimes`, else the release's default line, which installs and packs each commit whichever runtimes simulate it.

### One concurrency group

Every workflow that publishes to the records branch should share one `concurrency` group, as the quick start's does. Publishing is safe without one: a push that loses a race fetches the branch again, re-applies its records and retries. But one group keeps runs from simulating the same commits twice.

### Publishing without deploying

With `deploy: false` the action stops after pushing the records branch (`gh-pages` by default), and the job needs neither `pages: write`, `id-token: write` nor the environment. Pages can then be served from that branch ("Deploy from a branch"), or deployed by a later step of your own from the directory in the action's `pages` output.

## Inputs

| Input | Default | What it does |
| --- | --- | --- |
| `harness` | `benchmarks` | The harness directory, relative to the repository's root. |
| `entry` | `index.ts` | The entry module, relative to the harness directory as it is after its build. |
| `package` | the root `package.json`'s `name` | The measured package's name. |
| `harness-build` | the harness's `build` script | A shell command that builds the harness in its copy. |
| `prepare` | install and pack | A shell command, run in each commit's checkout, that writes one installable tarball into `$SIMULATED_BENCHMARKS_PACK_DESTINATION`. By default the lockfile's package manager (npm, pnpm or yarn, through corepack) installs, runs `prepublishOnly` if there is one, and packs, at the version the commit's `packageManager` names, else the one its `devEngines` names exactly, else corepack's default, whatever range `devEngines` gives. Its scripts get that version too. npm refuses to run outside a `devEngines` range, so a commit whose range leaves the default out is recorded as failed: give a hook that runs a version in it. A commit whose packed files, but its version, match its parent's gets a package-unchanged marker, not a point; one whose parent's package can't be made is measured as changed. |
| `runtimes` | `node` | The runtimes to simulate on, of `node`, `deno`, `bun`, `workerd`, `spidermonkey` and `quickjs`, separated by spaces or commas, each with any version after `@`, such as `node deno@2.9.9` (see [below](#runtimes-versions-and-architectures)). Each has a history and a page of its own, the first's at `index.html`. |
| `arch` | `arm64` | `arm64` or `x64`, which must match the runner. |
| `branch` | the default branch | The branch whose first-parent history is measured. |
| `since` | the first commit | The oldest commit to measure. |
| `release-tags` | `v*` | The tags that mark releases, which the page compares against. |
| `records-branch` | `gh-pages` | Where the records and the page are published. |
| `records-directory` | `performance` | The directory on the records branch. |
| `retry-failed` | `false` | Simulates again each commit whose simulation failed, and each with a scenario whose simulation failed. |
| `jobs` | a CPU each | Simulations to run at once on a runner. |
| `check-timeout` | `10` | Seconds a scenario's untimed setup, run and check may take before it is an invalid gap. |
| `budget` | `300` | Minutes after which no more commits are started. Keep it below the job's timeout. |
| `title` | `Performance history` | The page's title. |
| `deploy` | `true` | Deploys the records branch to GitHub Pages. |
| `token` | `github.token` | Pushes the records branch. |

The root action's outputs are `page-url`, the deployed site's address, and `pages`, a copy of the records branch as published.

## Runtimes, versions and architectures

Everything that changes a cost, such as the warm-up, the engine's flags and valgrind's, is fixed by the release, as is the image each runtime's simulation runs in.

| Runtime | Lines | Loading |
| --- | --- | --- |
| `node` | `22`, `24`, `26` (the default) | resolves the harness's copy |
| `deno` | `2` | resolves the harness's copy |
| `bun` | `1` | resolves the harness's copy |
| `workerd` | `1` | a bundle per commit, for the `workerd`, `worker` and `browser` conditions |
| `spidermonkey` | `162`, the Firefox release whose shell it is | a bundle per commit, for the `spidermonkey` and `browser` conditions |
| `quickjs` | `0`, of QuickJS-ng | a bundle per commit, for the `quickjs` condition |

Node, Deno and Bun resolve the package as the harness's copy installed it. workerd, the SpiderMonkey shell and QuickJS can't resolve `node_modules`, so at each commit the harness and the package are bundled for them, with the export conditions above: a package's `exports` for that runtime are what's measured. workerd runs with its release's compatibility date's defaults, on which `nodejs_compat` is on, and no other compatibility flags. The SpiderMonkey shell and QuickJS have no timers, so a scenario's check that never settles is ended by the simulator, not the time limit.

Give a runtime's version after `@`, such as `node@24` or `deno@2.9.9`; with none, it runs the release's default line.

- **A line** runs the prebuilt image the release pins for it, by digest.
- **Any other version**, given exactly, such as `node@25.9.0` or `bun@1.4.2`, is built on the runner from this repository's Dockerfile and kept in the Actions cache. Such an image is only as stable as Ubuntu's archive and Launchpad, which it downloads libc's debug symbols from. If either changes what it serves, a rebuilt image may cost differently. The page marks each change of image.

`arch` picks which runner's simulation is charted: points from `arm64` and `x64` never compare. GitHub's standard runners include both, `ubuntu-24.04-arm` and `ubuntu-24.04`: free for a public repository, and out of the account's included minutes for a private one.

## Rebuilds

Points compare only when everything that decides a cost is the same. That is the comparability key, and each part of it is recorded with the point:

- the image;
- the architecture;
- the runtime;
- every file in the harness directory, but its `node_modules`, as it is before any build;
- the harness's installed dependencies;
- the `prepare` hook.

The records of each key are kept in a directory of their own on the records branch. Each runtime's keys make a history of their own, so a new Bun version, say, rebuilds only Bun's. When the key changes, say because a benchmark was added, every commit is simulated again into the new key's directory, run by run, while the page goes on showing the old key's history and says how far the new one has got and why it started. Once the new key's records reach `since`, the page shows them and the old key's are removed, so the page never mixes keys.

To simulate every commit again without changing the key, delete the key's directory, `keys/<id>/`, from the records branch.

The records are documented in [docs/POINTS.md](POINTS.md).

## The CLI

The action runs the CLI that the npm package holds, which also runs the same simulation locally, from the repository with its dependencies installed, with Docker:

```bash
npx simulated-benchmarks measure --out records <sha>...
```

```bash
npx simulated-benchmarks page --records ../gh-pages/performance
```

`measure` writes each commit's record into a directory of `--out` per runtime, such as `records/node/`; `page` writes the page from a records directory, such as a key's records copied into `keys/<id>/` with its `key.json`. Both take the action's inputs as options, such as `--harness bench`, and `history`, the action's whole run, can run elsewhere on GitHub Actions.

With Docker in Colima on a Mac, set `TMPDIR` to a directory under your home folder, which Colima mounts.

## Versioning

The major tag (`v1`) moves with each release. An image changes only in a minor release, flagged as triggering a full rebuild. To avoid surprise rebuilds, pin a full commit SHA.
