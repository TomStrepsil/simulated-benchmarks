import { readFileSync } from "node:fs";
import path from "node:path";
import { packageRoot } from "../files.ts";
import { Unsupported } from "../contract.ts";
import { LINE_TAG, MEASURED_RUN, resultLine, resultLines, SETTLING_RUNS, START_LINE, STOP_LINE, WARM_UP_RUNS } from "./protocol.ts";
import { runWorker, type Harness, type Platform } from "./worker.ts";

/** A platform that keeps what's printed, and logs each of its calls in order with each run of the scenario. */
function fakePlatform(request: object, marks = false) {
  const log: string[] = [];
  const platform: Platform = {
    request: JSON.stringify(request),
    print: (line) => log.push(line),
    collectGarbage: () => log.push("gc"),
    collectYoungGarbage: () => log.push("young gc"),
    tick: async () => void log.push("tick"),
    ...(marks && { mark: { start: () => log.push("mark start"), stop: () => log.push("mark stop") } })
  };
  return { platform, log };
}

const harness = (run: () => unknown): Harness => ({
  module: {
    default: {
      id: "b",
      scenarios: [
        { name: "one", run, check: (output: unknown) => { if (output !== "ran") throw new Error(`got ${String(output)}`); } },
        { name: "two", run }
      ]
    }
  } as never,
  packageName: "measured",
  load: async () => ({})
});

/** What a measurement does before the measured run. */
const SETTLED = [...Array(WARM_UP_RUNS).fill("run"), "tick", "gc", ...Array(SETTLING_RUNS).fill("run"), "tick", "young gc"];

describe("runWorker", () => {
  it("checks each scenario, after the one asked for, between a start and an end", async () => {
    const { platform, log } = fakePlatform({ command: "check", timeLimitMs: 1000, after: { benchmark: "b", scenario: "one" } });

    await runWorker(platform, harness(() => "ran"));

    expect(log.map((line) => resultLines(line)[0]?.type)).toEqual(["check-start", "checked", "check-end"]);
    expect(resultLines(log.join("\n"))[1]).toEqual({ type: "checked", value: { benchmark: "b", scenario: "two" } });
  });

  it("measures one run after warming up and settling, from a timer of its own and with young garbage collected, between marker lines", async () => {
    const { platform, log } = fakePlatform({ command: "measure", benchmark: "b", scenario: "one" });

    await runWorker(platform, harness(() => log.push("run")));

    expect(log).toEqual([...SETTLED, START_LINE, "run", STOP_LINE]);
  });

  it("sets the scenario up afresh, unmeasured, before each run, so a run that uses its state up is measured on a whole one", async () => {
    const { platform, log } = fakePlatform({ command: "measure", benchmark: "b", scenario: "drains" });
    const drains = {
      name: "drains",
      setup: async () => (log.push("setup"), ["item"]),
      run: (_: unknown, queue: string[]) => log.push(`run on ${queue.splice(0).length}`)
    };

    await runWorker(platform, { ...harness(() => {}), module: { default: { id: "b", scenarios: [drains] } } as never });

    const eachTime = (times: number) => Array(times).fill(["setup", "run on 1"]).flat();
    expect(log).toEqual([...eachTime(WARM_UP_RUNS), "tick", "gc", ...eachTime(SETTLING_RUNS), "setup", "tick", "young gc", START_LINE, "run on 1", STOP_LINE]);
  });

  it("settles without collecting young garbage where the platform can't", async () => {
    const { platform, log } = fakePlatform({ command: "measure", benchmark: "b", scenario: "one" });

    await runWorker({ ...platform, collectYoungGarbage: undefined }, harness(() => log.push("run")));

    expect(log).toEqual([...SETTLED.slice(0, -1), START_LINE, "run", STOP_LINE]);
  });

  it("marks with the platform's own marks where it has them", async () => {
    const { platform, log } = fakePlatform({ command: "measure", benchmark: "b", scenario: "one" }, true);

    await runWorker(platform, harness(() => log.push("run")));

    expect(log).toEqual([...SETTLED, "mark start", "run", "mark stop"]);
  });

  it("prints an unsupported line where the scenario throws Unsupported, and rejects on anything else", async () => {
    const unsupported = fakePlatform({ command: "measure", benchmark: "b", scenario: "one" });
    await runWorker(unsupported.platform, harness(() => { throw new Unsupported("needs streams"); }));
    expect(unsupported.log).toEqual([resultLine("unsupported", { message: "needs streams" })]);

    const broken = fakePlatform({ command: "measure", benchmark: "b", scenario: "one" });
    await expect(runWorker(broken.platform, harness(() => { throw new TypeError("boom"); }))).rejects.toThrow("boom");
  });
});

describe("mark.so", () => {
  const source = readFileSync(path.join(packageRoot(), "image", "mark.c"), "utf8");
  const defined = (name: string) => JSON.parse(source.match(new RegExp(`^#define ${name} (".*")$`, "m"))![1].replace(/\\x1e/g, "\\u001e"));

  it("looks for the protocol's marker lines and labels the measured run as the simulator reads it", () => {
    expect(defined("START")).toBe(START_LINE);
    expect(defined("STOP")).toBe(STOP_LINE);
    expect(defined("START").startsWith(LINE_TAG)).toBe(true);
    expect(defined("LABEL")).toBe(MEASURED_RUN);
  });
});
