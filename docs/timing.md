# Timing a step

A step says the work changed. To learn whether users will notice, time that commit and the one before it in optimised code, on [Bencher](https://bencher.dev/docs/tutorial/bare-metal/)'s bare metal or any quiet machine.

**It's worth doing** before you act on a step, above all one under 15%, and when something feels slower and the history shows nothing. It isn't for every commit.

## Time both commits together

Pack each commit with `npm pack`, and install both, with a second copy of the older to show the machine's own noise:

```sh
npm install older@file:older.tgz copy@file:older.tgz newer@file:newer.tgz
```

Put what the scenario runs in `run.js`:

```js
export default (entries) => entries.parse("a = 1");
```

and time the three by turns, in `time.js`, in a package with `"type": "module"`:

```js
const SIDES = ["older", "copy", "newer"], SLICE_MS = 20, SECONDS = Number(process.argv[2] ?? 200);
const runs = {}, slices = { older: [], copy: [], newer: [] };
for (const side of SIDES) {
  const entries = await import(side);
  const { default: run } = await import(`./run.js?${side}`); // A copy each, so V8 optimises each apart
  runs[side] = () => run(entries);
}
async function time(run, times) {
  const start = performance.now();
  for (let i = 0; i < times; i++) await run();
  return (performance.now() - start) / times;
}
let times = 1;
for (const side of SIDES) while ((await time(runs[side], times)) * times < SLICE_MS) times *= 2;
for (let round = 0; performance.now() < SECONDS * 1000; round++) {
  for (let i = 0; i < SIDES.length; i++) {
    const side = SIDES[(round + i) % SIDES.length];
    slices[side].push(await time(runs[side], times));
  }
}
const median = (values) => values.sort((a, b) => a - b)[values.length >> 1];
const over = (side) => ({ value: median(slices[side]) / median(slices.older) });
console.log(JSON.stringify({ "one line": [{ measures: { newer: over("newer"), "second-copy": over("copy") } }] }));
```

`node time.js 30` tries it on your own machine. It prints each side's time relative to the older commit's, so 1.1 is 10% slower.

## On Bencher

Copy the package into an image, with a `Dockerfile` of `FROM node:26` and `COPY . /bench`. With the Bencher CLI and Docker signed in to Bencher, push it to your project's registry and run it as a job:

```sh
docker build --platform linux/amd64 --provenance=false -t registry.bencher.dev/<project>:step .
docker push registry.bencher.dev/<project>:step
bencher run --project <project> --branch step --testbed bare-metal --spec intel-v1 \
  --image <project>:step --adapter json_v1 --job-timeout 300 --exec node /bench/time.js
```

Treat the image as public. In December 2026 the free tier ran one job at a time, of up to 5 minutes.

## Read the result

- **Repeat it.** Run several jobs: the [accuracy check](accuracy.md) used 8 for each pair. The change is real if `newer` is clear of both 1 and `second-copy` across them.
- **Real, and in the step's direction:** the step matters. Go by the timed size, not the simulated one.
- **Not real:** the optimiser probably removed the difference, or it's too small for your jobs to tell.
- **To see which**, run it again with `node --no-opt --no-maglev --always-sparkplug`, close to how it's simulated. If the change comes back, it was the optimiser.
