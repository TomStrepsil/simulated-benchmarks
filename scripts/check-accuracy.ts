// node scripts/check-accuracy.ts <evidence directory> [--scenarios | --bencher]: works out docs/ACCURACY.md's figures again from the raw timings and simulated costs in its release.
// --scenarios prints every scenario instead, and --bencher checks that the timings are the ones Bencher's public project holds.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BENCHER = "https://api.bencher.dev/v0/projects/simulated-benchmarks/reports";
const RAW_PREFIX = "raw-results ";
/** A simulated change is one over 0.5%. */
const FLOOR = 0.005;
/** The two-sided 95% point of Student's t for 7 degrees of freedom: a pair has 8 jobs. */
const JOBS = 8, STUDENT_T = 2.365;
const BANDS = [["Over 50%", 0.5], ["15% to 50%", 0.15], ["5% to 15%", 0.05], ["0.5% to 5%", FLOOR], ["None", -1]] as const;

type Side = "a" | "aPrime" | "b";
interface Timings { benchmark: string; scenario: string; a: number[]; aPrime: number[]; b: number[] }
interface Job { packages: { a: string; b: string }; optimised: boolean; processes: { timings: Timings[] }[] }
/** What a report of Bencher's holds, of what's read here. */
interface Report { results: { benchmark: { name: string }; measures: { measure: { slug: string }; metric: { value: number } }[] }[][] }
interface Interval { estimate: number; low: number; high: number }
export type Verdict = "confirmed" | "not confirmed" | "opposite" | "missed" | "no change";
/** Every change is the natural log of the newer commit's cost over the older's. */
interface Compared { pair: string; scenario: string; optimised: boolean; simulated: number; timed: Interval; noise: Interval; verdict: Verdict }

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
function median(values: number[]) {
  const sorted = values.toSorted((x, y) => x - y), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The mean's 95% confidence interval. */
export function interval(values: number[]): Interval {
  if (values.length !== JOBS) throw new Error(`${values.length} jobs, not ${JOBS}`);
  const estimate = mean(values);
  const half = STUDENT_T * Math.sqrt(values.reduce((sum, value) => sum + (value - estimate) ** 2, 0) / (JOBS - 1) / JOBS);
  return { estimate, low: estimate - half, high: estimate + half };
}

/** A timed change is real where its interval clears both zero and that of the older commit's second copy. */
export function verdictOf(simulated: number, timed: Interval, noise: Interval): Verdict {
  const change = Math.abs(Math.expm1(simulated)) > FLOOR ? Math.sign(simulated) : 0;
  const real = timed.low > Math.max(0, noise.high) ? 1 : timed.high < Math.min(0, noise.low) ? -1 : 0;
  if (change === 0) return real === 0 ? "no change" : "missed";
  return real === 0 ? "not confirmed" : real === change ? "confirmed" : "opposite";
}

/** Each scenario's change in one job, of one side over the older commit: the ratio of geometric means of its processes' medians. */
function changesIn({ processes }: Job, side: Side) {
  const logs = new Map<string, number[]>();
  for (const timing of processes.flatMap(({ timings }) => timings)) {
    const name = `${timing.benchmark} ${timing.scenario}`;
    logs.set(name, [...(logs.get(name) ?? []), Math.log(median(timing[side]) / median(timing.a))]);
  }
  return new Map([...logs].map(([name, values]) => [name, mean(values)]));
}

const readJson = (...parts: string[]) => JSON.parse(readFileSync(path.join(...parts), "utf8"));
const directoriesIn = (directory: string) => readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name).sort();

function* jobsOf(evidence: string, name: string, pair: string): Generator<{ report: string; job: Job }> {
  for (const file of readdirSync(path.join(evidence, name, "jobs", pair))) {
    const { report, output } = readJson(evidence, name, "jobs", pair, file);
    const line = output.results[0].stderr.split("\n").find((text: string) => text.startsWith(RAW_PREFIX));
    yield { report, job: JSON.parse(line.slice(RAW_PREFIX.length)) };
  }
}

function comparePair(evidence: string, name: string, pair: string): Compared[] {
  const jobs = [...jobsOf(evidence, name, pair)].map(({ job }) => job);
  const { packages, optimised } = jobs[0];
  const [older, newer] = [packages.a, packages.b].map((commit) => readJson(evidence, name, "simulated", `${commit}.json`).costs);
  const [timed, noise] = (["b", "aPrime"] as const).map((side) => jobs.map((job) => changesIn(job, side)));
  return [...timed[0].keys()].map((scenario) => {
    const simulated = Math.log(newer[scenario].cycles / older[scenario].cycles);
    const [change, copy] = [timed, noise].map((sides) => interval(sides.map((side) => side.get(scenario)!)));
    return { pair: `${packages.a} to ${packages.b}`, scenario, optimised, simulated, timed: change, noise: copy, verdict: verdictOf(simulated, change, copy) };
  });
}

const percent = (log: number) => `${(Math.expm1(log) * 100).toFixed(1)}%`;
const bandOf = ({ simulated }: Compared) => BANDS.find(([, above]) => Math.abs(Math.expm1(simulated)) > above)![0];

function summaryOf(compared: Compared[]) {
  return BANDS.map(([band]) => {
    const inBand = compared.filter((one) => bandOf(one) === band);
    const count = (verdict: Verdict) => inBand.filter((one) => one.verdict === verdict).length;
    const size = band === "None" || inBand.length === 0 ? "" : median(inBand.map(({ simulated, timed }) => timed.estimate / simulated)).toFixed(2);
    return `| ${[band, inBand.length, count("confirmed"), count("not confirmed"), count("opposite"), count("missed"), size].join(" | ")} |`;
  });
}

const scenarioRow = ({ scenario, simulated, timed, noise, verdict }: Compared) =>
  `| ${scenario} | ${percent(simulated)} | ${percent(timed.estimate)} | ${percent(timed.low)} to ${percent(timed.high)} | ${percent(noise.low)} to ${percent(noise.high)} | ${verdict} |`;

/** Bencher keeps each relative cost as the job printed it, so they match to within floating point. */
async function checkAgainstBencher(evidence: string, name: string, pair: string) {
  const counts = await Promise.all([...jobsOf(evidence, name, pair)].map(async ({ report, job }) => {
    const response = await fetch(`${BENCHER}/${report}`);
    if (!response.ok) throw new Error(`report ${report}: ${response.status}`);
    const { results } = (await response.json()) as Report;
    const changes = changesIn(job, "b");
    const held = results.flat();
    if (held.length !== changes.size) throw new Error(`${pair}: report ${report} has ${held.length} scenarios, not ${changes.size}`);
    for (const { benchmark, measures } of held) {
      const { value } = measures.find(({ measure }) => measure.slug === "relative-cost")!.metric;
      if (!(Math.abs(Math.log(value) - changes.get(benchmark.name)!) < 1e-9)) throw new Error(`${pair}: ${benchmark.name} differs in report ${report}`);
    }
    return held.length;
  }));
  return counts.reduce((sum, count) => sum + count, 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [evidence, option] = process.argv.slice(2);
  if (!evidence) throw new Error("give the directory the release's archive was extracted to");
  const packages = directoriesIn(evidence).map((name) => ({ name, pairs: directoriesIn(path.join(evidence, name, "jobs")) }));
  if (option === "--bencher") {
    for (const { name, pairs } of packages) for (const pair of pairs) console.log(`${pair}: ${await checkAgainstBencher(evidence, name, pair)} relative costs match`);
  } else {
    const all = packages.map(({ name, pairs }) => ({ name, compared: pairs.flatMap((pair) => comparePair(evidence, name, pair)) }));
    for (const { name, compared } of [...all, { name: "Together", compared: all.flatMap((one) => one.compared) }]) {
      for (const optimised of [true, false]) {
        const some = compared.filter((one) => one.optimised === optimised);
        const title = `${name}, compilers ${optimised ? "on" : "off"}`;
        if (option !== "--scenarios") {
          console.log([`## ${title}`, "", "| Simulated change | Scenarios | Confirmed | Not confirmed | Opposite | Missed | Timed over simulated |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: |", ...summaryOf(some), ""].join("\n"));
        } else if (name !== "Together") {
          for (const [pair, rows] of Map.groupBy(some, (one) => one.pair))
            console.log([`## ${title}: ${pair}`, "", "| Scenario | Simulated | Timed | 95% interval | Second copy | |", "| --- | ---: | ---: | --- | --- | --- |", ...rows.map(scenarioRow), ""].join("\n"));
        }
      }
    }
  }
}
