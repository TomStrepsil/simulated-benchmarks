/**
 * Prepares the e2e fixture's harness, installs each commit's package, and
 * checks and measures it in a simulation image through the real simulator,
 * printing what each commit's check found and each scenario's cost.
 *
 * `TMPDIR=~/.cache/sb node scripts/check-fixture.ts <image>`
 */
import path from "node:path";
import { buildFixture } from "../e2e/fixture.ts";
import { installPackage, prepareHarness } from "../src/harness.ts";
import { preparePackage } from "../src/prepare.ts";
import { startSimulator } from "../src/simulation/simulator.ts";
import { scratch } from "../test/repository.ts";

const [image] = process.argv.slice(2);
const work = scratch();
try {
  const repoRoot = path.join(work.directory, "fixture");
  const shas = buildFixture(repoRoot);
  const harness = await prepareHarness({ repoRoot, harness: "bench", entry: "index.js", packageName: "e2e-greeter" }, path.join(work.directory, "harness"));
  const simulator = await startSimulator({ image, scratch: work.directory, jobs: 4, checkTimeLimitMs: 10_000 });
  console.log(`${image}: runtime ${simulator.version}`);
  for (const [subject, sha] of shas) {
    const installed = installPackage(harness, preparePackage({ repoRoot, sha, scratch: path.join(work.directory, "commits"), prepare: "" }));
    const checked = await simulator.check(installed);
    const costs = await simulator.measure(installed, checked.scenarios);
    const measured = checked.scenarios.map(({ scenario }, index) => {
      const cost = costs[index];
      return `${scenario} ${cost instanceof Error ? `(${cost.name}: ${cost.message})` : cost.instructions}`;
    });
    const gaps = checked.gaps.map(({ scenario, reason, detail }) => `${scenario} ${reason}${process.env.DETAIL ? ` (${detail})` : ""}`);
    console.log(`${subject.padEnd(32)} era ${checked.era ?? "-"}; ${[...measured, ...gaps].join("; ")}`);
  }
  simulator.stop();
} finally {
  work.remove();
}
