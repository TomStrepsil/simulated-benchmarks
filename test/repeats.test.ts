/**
 * Checks the e2e fixture's scenarios in a real simulation image, then
 * simulates them many times over, checking each repeats to the instruction,
 * and again with memory laid out differently, as it can be on another host.
 * It runs only when given a runtime or an image, as `image.ts` says.
 *
 * With Docker in a virtual machine, such as Colima, set `TMPDIR` to a
 * directory the machine mounts, as the scratch directory is mounted into each
 * container. CI runs it on arm64 and x64.
 */
import path from "node:path";
import { buildFixture } from "../e2e/fixture.ts";
import { installPackage, prepareHarness } from "../src/harness.ts";
import { preparePackage } from "../src/prepare.ts";
import { dockerContainers, startSimulator, type SimulationTask } from "../src/simulation/simulator.ts";
import { GIVEN_IMAGE, givenImage } from "./image.ts";
import { scratch } from "./repository.ts";

const JOBS = 4;
const REPEATS = 12;
const TIME_LIMIT_MS = 1_200_000;
/** Docker's options for another layout of memory: a thread's stack is as large as this limit, usually 8 MiB, so what's mapped after one moves. */
const OTHER_LAYOUT = ["--ulimit", "stack=4194304:4194304"];

describe.runIf(GIVEN_IMAGE)("simulating in the image", () => {
  it(
    "gives each scenario the same cost every time, however many simulations ran before it or beside it",
    async () => {
      const image = givenImage();
      const work = scratch();
      const repoRoot = path.join(work.directory, "fixture");
      const shas = buildFixture(repoRoot);
      const harness = await prepareHarness({ repoRoot, harness: "bench", entry: "index.js", packageName: "e2e-greeter" }, path.join(work.directory, "harness"));
      const installed = installPackage(harness, preparePackage({ repoRoot, sha: [...shas.values()].at(-1)!, scratch: path.join(work.directory, "commits"), prepare: "" }));
      const simulator = await startSimulator({ image, scratch: work.directory, jobs: JOBS, checkTimeLimitMs: 10_000 });
      try {
        const checked = await simulator.check(installed);
        expect(checked.scenarios).toEqual(expect.arrayContaining([{ benchmark: "greeting", scenario: "greet" }, { benchmark: "greeting", scenario: "crowd" }]));
        // greet collects no garbage while measured; crowd collects it many times.
        const scenarios = ["greet", "crowd"];
        const tasks: SimulationTask[] = Array.from({ length: REPEATS }, () => scenarios.map((scenario) => ({ benchmark: "greeting", scenario }))).flat();
        const costs = await simulator.measure(installed, tasks);
        const byScenario = Object.fromEntries(
          scenarios.map((scenario) => [
            scenario,
            [
              ...new Set(
                costs.flatMap((cost, index) => {
                  if (cost instanceof Error) throw cost;
                  return tasks[index].scenario === scenario ? [cost.instructions] : [];
                })
              )
            ]
          ])
        );
        console.log(`Instructions on ${image}: ${JSON.stringify(byScenario)}`);
        expect(byScenario.greet).toHaveLength(1);
        expect(byScenario.crowd).toHaveLength(1);

        const elsewhere = await startSimulator({ image, scratch: work.directory, jobs: JOBS, checkTimeLimitMs: 10_000, containers: dockerContainers(image, OTHER_LAYOUT) });
        try {
          const moved = await elsewhere.measure(installed, scenarios.map((scenario) => ({ benchmark: "greeting", scenario })));
          expect(Object.fromEntries(moved.map((cost, index) => [scenarios[index], [cost instanceof Error ? cost.message : cost.instructions]]))).toEqual(byScenario);
        } finally {
          elsewhere.stop();
        }
      } finally {
        simulator.stop();
        work.remove();
      }
    },
    TIME_LIMIT_MS
  );
});
