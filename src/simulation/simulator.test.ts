import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { scratch } from "../../test/repository.ts";
import { isUnsupported } from "../contract.ts";
import type { InstalledHarness } from "../harness.ts";
import type { Adapter } from "../runtime.ts";
import { MEASURED_RUN, REQUEST_VARIABLE, resultLine, type CheckStart, type Request } from "./protocol.ts";
import { startSimulator, type ContainerRun, type Containers } from "./simulator.ts";

const TIME_LIMIT_MS = 1000;
const START: CheckStart = {
  entryFailures: {},
  benchmarks: { b: { labels: [] } },
  scenarios: [
    { benchmark: "b", scenario: "one" },
    { benchmark: "b", scenario: "two" },
    { benchmark: "b", scenario: "three" }
  ]
};
const CALLGRIND = ["events: Ir Ct", `desc: Trigger: Client Request: ${MEASURED_RUN}`, "positions: line", "events: Ir Ct", "fn=run", "0 42 50", "totals: 42 50", ""].join("\n");

interface Answer {
  status?: number;
  lines?: string[];
  stderr?: string;
  /** Files written into the run's own directory, by name. */
  files?: Record<string, string>;
  /** Never ends of itself: only when killed, as a container whose check hangs. */
  hangs?: boolean;
}

/**
 * Containers that answer each run as `answer` says, recording each, and
 * describing the image as `adapter`'s.
 */
function fakeContainers(adapter: Adapter, answer: (run: ContainerRun, request?: Request) => Answer) {
  const runs: ContainerRun[] = [];
  const containers: Containers = {
    run(run) {
      runs.push(run);
      const request = run.environment?.[REQUEST_VARIABLE] ? (JSON.parse(run.environment[REQUEST_VARIABLE]) as Request) : undefined;
      const given: Answer =
        run.command[0] === "describe" ? { lines: [JSON.stringify({ adapter, version: "26.15.1", valgrind: "3.26.0-0codspeed14" })] } : answer(run, request);
      const own = run.mounts.find(({ at }) => at === "/simulation")?.host;
      for (const [name, content] of Object.entries(given.files ?? {})) writeFileSync(path.join(own!, name), content);
      const stdout = (given.lines ?? []).map((line) => `${line}\n`).join("");
      for (const line of given.lines ?? []) run.onLine?.(line);
      let kill = () => {};
      const done = given.hangs
        ? new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => (kill = () => resolve({ status: 137, stdout, stderr: "" })))
        : Promise.resolve({ status: given.status ?? 0, stdout, stderr: given.stderr ?? "" });
      return { done, kill: () => kill() };
    },
    id: () => "sha256:image"
  };
  return { containers, runs };
}

/** A check's answer: its start, then each scenario's result, then its end. */
const checkAnswer = (after?: string): Answer => {
  const from = after ? START.scenarios.findIndex(({ scenario }) => scenario === after) + 1 : 0;
  return {
    lines: [resultLine("check-start", START), ...START.scenarios.slice(from).map((scenario) => resultLine("checked", scenario)), resultLine("check-end", {})]
  };
};
const simulated: Answer = { files: { "callgrind.out": CALLGRIND, "callgrind.out.log": "" } };

describe("startSimulator", () => {
  let work: ReturnType<typeof scratch>;
  let harness: InstalledHarness;
  beforeEach(() => {
    work = scratch();
    harness = {
      directory: path.join(work.directory, "harness"),
      entry: "index.js",
      packageName: "package",
      key: { harness: "", dependencies: [] },
      installed: path.join(work.directory, "harness", ".packages", "package-1")
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    work.remove();
  });
  const start = (containers: Containers) => startSimulator({ image: "image", scratch: path.join(work.directory, "scratch"), jobs: 2, checkTimeLimitMs: TIME_LIMIT_MS, containers });

  it("checks and simulates each scenario in a container of its own, with the harness, the commit's package and the request where every run has them", async () => {
    const { containers, runs } = fakeContainers({ name: "Node", loading: "resolved" }, ({ command }) => (command[0] === "run-worker" ? checkAnswer() : simulated));

    const simulator = await start(containers);
    const checked = await simulator.check(harness);
    const costs = await simulator.measure(harness, [START.scenarios[0], START.scenarios[1], START.scenarios[0]]);
    simulator.stop();

    expect(simulator.version).toBe("26.15.1");
    expect(simulator.id).toBe("sha256:image");
    expect(checked).toEqual({ entryFailures: {}, benchmarks: { b: { labels: [] } }, scenarios: START.scenarios, gaps: [] });
    expect(costs).toEqual(Array(3).fill({ instructions: 42, cycles: 50 }));
    const simulations = runs.filter(({ command }) => command[0] === "simulate");
    for (const { mounts } of [...simulations, runs.find(({ command }) => command[0] === "run-worker")!]) {
      expect(mounts.map(({ at, readOnly }) => [at, Boolean(readOnly)])).toEqual([
        ["/harness", false],
        ["/harness/node_modules/package", true],
        ["/simulation", false]
      ]);
      expect(mounts[1].host).toBe(harness.installed);
    }
    const asSeen = ({ mounts, environment, command }: ContainerRun) => ({ at: mounts.map(({ at }) => at), environment, command });
    expect(asSeen(simulations[2])).toEqual(asSeen(simulations[0]));
    expect(simulations[0].environment).toEqual({ [REQUEST_VARIABLE]: JSON.stringify({ command: "measure", benchmark: "b", scenario: "one" }) });
    expect(readdirSync(path.join(work.directory, "scratch"))).toEqual([]);
  });

  it("bundles once a commit for a runtime that loads a bundle, and mounts it for every check and simulation of the commit", async () => {
    const { containers, runs } = fakeContainers({ name: "QuickJS", loading: "bundled" }, ({ command }) =>
      command[0] === "bundle" ? {} : command[0] === "run-worker" ? checkAnswer() : simulated
    );

    const simulator = await start(containers);
    await simulator.check(harness);
    await simulator.measure(harness, START.scenarios);
    const next = { ...harness, installed: path.join(work.directory, "harness", ".packages", "package-2") };
    await simulator.check(next);
    simulator.stop();

    const bundled = runs.filter(({ command }) => command[0] === "bundle");
    expect(bundled.map(({ mounts }) => mounts[1].host)).toEqual([harness.installed, next.installed]);
    const bundleOf = (run: ContainerRun) => run.mounts.find(({ at }) => at === "/bundle");
    const ofFirst = runs.filter(({ command }) => command[0] === "simulate" || command[0] === "run-worker").slice(0, 4);
    expect(ofFirst.map(bundleOf)).toEqual(Array(4).fill({ host: bundled[0].mounts[2].host, at: "/bundle", readOnly: true }));
  });

  it("fails the commit where its bundle can't be made", async () => {
    const { containers } = fakeContainers({ name: "QuickJS", loading: "bundled" }, ({ command }) => (command[0] === "bundle" ? { status: 1, stderr: "esbuild failed" } : checkAnswer()));

    const simulator = await start(containers);

    await expect(simulator.check(harness)).rejects.toThrow("bundling the worker for this commit failed, with status 1: esbuild failed");
  });

  it("ends a check that goes too long without a result, gives the scenario it was in an invalid gap, and checks the rest after it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { containers, runs } = fakeContainers({ name: "SpiderMonkey", loading: "bundled" }, ({ command }, request) => {
      if (command[0] !== "run-worker") return {};
      if (request?.command === "check" && request.after) return checkAnswer(request.after.scenario);
      return { lines: [resultLine("check-start", START), resultLine("checked", START.scenarios[0])], hangs: true };
    });
    const simulator = await start(containers);

    const checking = simulator.check(harness);
    await vi.advanceTimersByTimeAsync(TIME_LIMIT_MS + 60_000);
    const checked = await checking;

    expect(checked.scenarios).toEqual([START.scenarios[0], START.scenarios[2]]);
    expect(checked.gaps).toEqual([{ benchmark: "b", scenario: "two", reason: "invalid", detail: "its check didn't finish within 1 s" }]);
    const requests = runs.filter(({ command }) => command[0] === "run-worker").map(({ environment }) => JSON.parse(environment![REQUEST_VARIABLE]));
    expect(requests).toEqual([
      { command: "check", timeLimitMs: TIME_LIMIT_MS },
      { command: "check", timeLimitMs: TIME_LIMIT_MS, after: START.scenarios[1] }
    ]);
  });

  it("gives an invalid gap to the scenario a check ended in, and checks the rest after it", async () => {
    const { containers } = fakeContainers({ name: "SpiderMonkey", loading: "bundled" }, ({ command }, request) => {
      if (command[0] !== "run-worker") return {};
      if (request?.command === "check" && request.after) return checkAnswer(request.after.scenario);
      return { lines: [resultLine("check-start", START)], status: 0 };
    });
    const simulator = await start(containers);

    const checked = await simulator.check(harness);

    expect(checked.scenarios).toEqual(START.scenarios.slice(1));
    expect(checked.gaps).toEqual([{ benchmark: "b", scenario: "one", reason: "invalid", detail: "the check ended in it, with status 0" }]);
  });

  it("fails the commit where the check can't load the harness", async () => {
    const { containers } = fakeContainers({ name: "Node", loading: "resolved" }, () => ({ status: 1, stderr: "Error: no era's detect matches" }));
    const simulator = await start(containers);

    await expect(simulator.check(harness)).rejects.toThrow("the check failed, with status 1: Error: no era's detect matches");
  });

  it("gives each simulation's outcome: Unsupported where the scenario threw it, an error where it failed, and rejects where simulation can't run at all", async () => {
    const answers: Record<string, Answer> = {
      one: { lines: [resultLine("unsupported", { message: "needs streams" })], status: 0 },
      two: { status: 1, stderr: "TypeError: boom", files: { "callgrind.out.log": "" } },
      three: { files: { "callgrind.out": CALLGRIND, "callgrind.out.log": "==8== Invalid read of size 8\n--8-- sigprocmask: unknown 'how' field -1" } }
    };
    const { containers } = fakeContainers({ name: "workerd", loading: "resolved", ignoredWarnings: ["sigprocmask: unknown 'how' field -1"] }, (_run, request) =>
      request?.command === "measure" ? answers[request.scenario] : {}
    );
    const simulator = await start(containers);

    const [unsupported, failed, reported] = await simulator.measure(harness, START.scenarios);

    expect(isUnsupported(unsupported)).toBe(true);
    expect((unsupported as Error).message).toBe("needs streams");
    expect((failed as Error).message).toBe("exited with status 1: TypeError: boom");
    expect((reported as Error).message).toBe("valgrind reported: ==8== Invalid read of size 8");

    answers.one = { status: 125, stderr: "docker: no such image" };
    await expect(simulator.measure(harness, START.scenarios)).rejects.toThrow("simulation couldn't start, with status 125: docker: no such image");
  });
});
