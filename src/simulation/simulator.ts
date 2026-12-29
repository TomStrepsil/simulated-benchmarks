import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Unsupported } from "../contract.ts";
import type { InstalledHarness } from "../harness.ts";
import type { Adapter } from "../runtime.ts";
import { measuredCost, valgrindReport, type SimulatedCost } from "./callgrind.ts";
import {
  CONTAINER_BUNDLE,
  CONTAINER_HARNESS,
  MEASURED_RUN,
  REQUEST_VARIABLE,
  resultLines,
  checkedOf,
  type Checked,
  type CheckedScenario,
  type CheckStart,
  type Request,
  type Scenario
} from "./protocol.ts";

/** Statuses `docker run` gives where it, or the shell in the image, couldn't start the command: docker's own error, not executable, not found. */
const NOT_STARTED = new Set([125, 126, 127]);
const OUTPUT_TAIL_LINES = 12;
const PROGRESS_STEPS = 10;
const MS_PER_S = 1000;
/** How much longer than its time limit a check may go without printing a result, before the simulator ends it: loading the harness comes first. */
const CHECK_START_GRACE_MS = 60_000;
const CHECK_LINE_GRACE_MS = 5000;

/** One scenario to simulate in its own process. */
export type SimulationTask = Scenario;

export interface Simulator {
  /** The version of the image's runtime. */
  version: string;
  valgrind: string;
  /** The image's own id. */
  id: string;
  /** What the image's runtime adapter declares of itself. */
  adapter: Adapter;
  /**
   * Checks each scenario natively in the image, against the package installed
   * for the harness. A scenario whose check doesn't finish, even where the
   * runtime can't keep its time limit, is an invalid gap, and the rest are
   * checked after it. Rejects where the harness can't be loaded at all.
   */
  check(harness: InstalledHarness): Promise<Checked>;
  /**
   * Each task's cost with optimisation off, or why it couldn't be measured, in
   * the order given: an {@link Unsupported} where the scenario threw one.
   * Rejects, once every task has finished, where simulation couldn't run at
   * all: docker couldn't start its container, or the image couldn't start
   * valgrind or the runtime.
   */
  measure(harness: InstalledHarness, tasks: SimulationTask[]): Promise<(SimulatedCost | Error)[]>;
  stop(): void;
}

/** A directory of the host, seen in the container at `at`. */
export interface Mount {
  host: string;
  at: string;
  readOnly?: boolean;
}

/** One command run in a container of its own. */
export interface ContainerRun {
  mounts: Mount[];
  environment?: Record<string, string>;
  /** The image's command and its arguments. */
  command: string[];
  /** Called with each line of the command's standard output, as it's printed. */
  onLine?: (line: string) => void;
}

export interface RunningContainer {
  /** Settles once the container has gone, with its command's status and output. */
  done: Promise<{ status: number | null; stdout: string; stderr: string }>;
  /** Ends the container now. */
  kill(): void;
}

/**
 * Where the simulator runs each check and simulation: a container of its own,
 * each started the same way. Docker, but for tests.
 */
export interface Containers {
  run(run: ContainerRun): RunningContainer;
  /** The image's own id. */
  id(): string;
}

/** The CPUs Docker can use, or undefined when Docker isn't installed or running. */
export function dockerCpus(): number | undefined {
  const { status, stdout } = spawnSync("docker", ["info", "--format", "{{.NCPU}}"], { encoding: "utf8" });
  return status === 0 ? Number(stdout.trim()) : undefined;
}

/**
 * Where a simulation's own directory, for its outputs, is mounted in its
 * container: the same for every simulation, so the simulated process's
 * arguments, which hold where it writes, are the same text every time. Their
 * text lands on the process's heap, so a path that differed, such as by a
 * count of simulations run, would move what it allocates after it, and with
 * that what a garbage collection costs.
 */
const CONTAINER_SIMULATION = "/simulation";
/** The host name every container has: the same on every runner, so the simulated process sees the same environment wherever it runs. */
const CONTAINER_HOSTNAME = "simulated-benchmarks";
const CALLGRIND_OUT = "callgrind.out";

/** Docker's containers of `image`, each run as the runner's user, removed when it ends, and named so it can be ended, with any more of `docker run`'s `options`. */
export function dockerContainers(image: string, options: string[] = []): Containers {
  const { uid, gid } = os.userInfo();
  const name = randomUUID().slice(0, 8);
  let started = 0;
  return {
    run({ mounts, environment = {}, command, onLine }) {
      const container = `simulated-benchmarks-${name}-${started++}`;
      const args = [
        "run",
        "--rm",
        "--init",
        "--name",
        container,
        "--security-opt",
        "seccomp=unconfined",
        "--user",
        `${uid}:${gid}`,
        "--hostname",
        CONTAINER_HOSTNAME,
        "--workdir",
        CONTAINER_HARNESS,
        ...mounts.flatMap(({ host, at, readOnly }) => ["--volume", `${host}:${at}${readOnly ? ":ro" : ""}`]),
        ...Object.entries(environment).flatMap(([variable, value]) => ["--env", `${variable}=${value}`]),
        ...options,
        image,
        ...command
      ];
      const done = new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        let partial = "";
        child.stdout.on("data", (data: Buffer) => {
          stdout += data;
          const lines = (partial + data).split("\n");
          partial = lines.pop()!;
          for (const line of lines) onLine?.(line);
        });
        child.stderr.on("data", (data) => (stderr += data));
        child.on("error", reject);
        child.on("close", (status) => {
          if (partial) onLine?.(partial);
          resolve({ status, stdout, stderr });
        });
      });
      return { done, kill: () => void spawnSync("docker", ["kill", container], { stdio: "ignore" }) };
    },
    id: () => spawnSync("docker", ["image", "inspect", "--format", "{{.Id}}", image], { encoding: "utf8" }).stdout.trim()
  };
}

const tail = (text: string) => text.trim().split("\n").slice(-OUTPUT_TAIL_LINES).join("\n");
const same = (one: Scenario) => (other: Scenario) => one.benchmark === other.benchmark && one.scenario === other.scenario;

/** Runs at most `limit` of the work given to it at once, starting the rest in the order given as each finishes. */
function limiter(limit: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <R>(work: () => Promise<R>): Promise<R> => {
    if (running < limit) running++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

/** The image's runtime adapter and versions, as its `describe` command prints them. */
async function describe(containers: Containers): Promise<{ adapter: Adapter; version: string; valgrind: string }> {
  const { status, stdout, stderr } = await containers.run({ mounts: [], command: ["describe"] }).done;
  if (status !== 0) throw new Error(`the image couldn't describe itself, with status ${status}: ${tail(stderr)}`);
  return JSON.parse(stdout);
}

/**
 * A simulator in `image`, which must be loaded, keeping each check's and
 * simulation's outputs in `scratch`. Each check and each simulation runs in a
 * container of its own, started the same way, with the harness's copy at
 * `/harness`, the commit's package mounted where the harness resolves it, a
 * bundle of them at `/bundle` for a runtime that loads one, and a directory of
 * its own at `/simulation` for its outputs, so the simulated process has the
 * same length of process id, and the same arguments and paths, however many ran
 * before it or run beside it. The request is in the environment, and results
 * come back as lines of standard output. Each scenario's check must finish
 * within `checkTimeLimitMs`.
 */
export async function startSimulator({
  image,
  scratch,
  jobs,
  checkTimeLimitMs,
  containers = dockerContainers(image)
}: {
  image: string;
  scratch: string;
  jobs: number;
  checkTimeLimitMs: number;
  containers?: Containers;
}): Promise<Simulator> {
  mkdirSync(scratch, { recursive: true });
  const { adapter, version, valgrind } = await describe(containers);
  const alsoExcluded = adapter.excluded ? new RegExp(adapter.excluded) : undefined;
  /**
   * A new directory for one check's or simulation's outputs: never made again
   * once removed, as some Docker file shares, such as Colima's, refuse to
   * create again what a container made that was deleted on the host; and
   * simulators of other runtimes share the scratch directory, so its name is
   * this simulator's.
   */
  const name = randomUUID().slice(0, 8);
  let directories = 0;
  const ownDirectory = () => {
    const directory = path.join(scratch, `simulation-${name}-${directories++}`);
    mkdirSync(directory);
    return directory;
  };
  const harnessMounts = (harness: InstalledHarness, own: string): Mount[] => [
    { host: harness.directory, at: CONTAINER_HARNESS },
    { host: harness.installed, at: path.posix.join(CONTAINER_HARNESS, "node_modules", harness.packageName), readOnly: true },
    { host: own, at: CONTAINER_SIMULATION }
  ];
  const inJobs = limiter(jobs);

  /**
   * For a runtime that loads a bundle, the worker bundled with the harness and
   * each commit's package, for the runtime's export conditions, once a commit,
   * in a container that mounts them as a check's does: the runtime can't
   * resolve them itself. Its directory is mounted where every check and
   * simulation of the commit runs it.
   */
  const bundles = new Map<string, Promise<string>>();
  const bundleMounts = async (harness: InstalledHarness): Promise<Mount[]> => {
    if (adapter.loading !== "bundled") return [];
    let bundle = bundles.get(harness.installed);
    if (!bundle) {
      for (const last of bundles.values()) void last.then((directory) => rmSync(directory, { recursive: true, force: true }), () => {});
      bundles.clear();
      bundle = (async () => {
        const directory = ownDirectory();
        const { status, stderr } = await containers.run({ mounts: harnessMounts(harness, directory), command: ["bundle", CONTAINER_SIMULATION] }).done;
        if (status !== 0) throw new Error(`bundling the worker for this commit failed, with status ${status}: ${tail(stderr)}`);
        return directory;
      })();
      bundles.set(harness.installed, bundle);
    }
    return [{ host: await bundle, at: CONTAINER_BUNDLE, readOnly: true }];
  };

  /**
   * Runs one check in a container, from the scenario after `after`, ending it
   * once it has gone too long without printing a result, as a runtime without
   * timers can't keep a scenario's time limit itself.
   */
  async function checkFrom(harness: InstalledHarness, after: Scenario | undefined, found: (line: ReturnType<typeof resultLines>[number]) => void) {
    const own = ownDirectory();
    try {
      const request: Request = { command: "check", timeLimitMs: checkTimeLimitMs, ...(after && { after }) };
      const mounts = [...harnessMounts(harness, own), ...(await bundleMounts(harness))];
      let timer: ReturnType<typeof setTimeout> | undefined;
      let expired = false;
      let kill = () => {};
      const watch = (grace: number) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          expired = true;
          kill();
        }, checkTimeLimitMs + grace);
      };
      watch(CHECK_START_GRACE_MS);
      // A line may come before run returns, so the watch can't refer to what it returns.
      const running = containers.run({
        mounts,
        environment: { [REQUEST_VARIABLE]: JSON.stringify(request) },
        command: ["run-worker"],
        onLine(line) {
          const [result] = resultLines(line);
          if (!result) return;
          found(result);
          watch(CHECK_LINE_GRACE_MS);
        }
      });
      kill = running.kill;
      if (expired) running.kill();
      const outcome = await running.done;
      clearTimeout(timer);
      return { ...outcome, expired };
    } finally {
      rmSync(own, { recursive: true, force: true });
    }
  }

  async function check(harness: InstalledHarness): Promise<Checked> {
    let start: CheckStart | undefined;
    const checked: CheckedScenario[] = [];
    let after: Scenario | undefined;
    for (;;) {
      let ended = false;
      const { status, stderr, expired } = await checkFrom(harness, after, (result) => {
        if (result.type === "check-start") start ??= result.value;
        else if (result.type === "checked") checked.push(result.value);
        else if (result.type === "check-end") ended = true;
      });
      if (status !== null && NOT_STARTED.has(status)) throw new Error(`the check couldn't start, with status ${status}: ${tail(stderr)}`);
      if (!start) throw new Error(`the check failed, with status ${status}: ${tail(stderr)}`);
      if (ended) break;
      // The first scenario without a result is the one the check didn't get through: it's invalid, and the check starts again after it.
      const stuck = start.scenarios.find((scenario) => !checked.some(same(scenario)));
      if (!stuck) break;
      const detail = expired
        ? `its check didn't finish within ${checkTimeLimitMs / MS_PER_S} s`
        : `the check ended in it, with status ${status}${stderr.trim() ? `: ${tail(stderr)}` : ""}`;
      checked.push({ ...stuck, gap: { reason: "invalid", detail } });
      after = stuck;
    }
    return checkedOf(start, checked);
  }

  /** A finished simulation's cost, or why it has none. Throws where simulation can't run at all, rather than this one scenario failing. */
  function outcomeOf(status: number | null, stdout: string, stderr: string, directory: string): SimulatedCost | Error {
    const out = path.join(directory, CALLGRIND_OUT);
    const log = existsSync(`${out}.log`) ? readFileSync(`${out}.log`, "utf8").trim() : "";
    if (status !== null && NOT_STARTED.has(status)) throw new Error(`simulation couldn't start, with status ${status}: ${tail(`${stderr}\n${log}`)}`);
    const unsupported = resultLines(stdout).find(({ type }) => type === "unsupported");
    if (unsupported?.type === "unsupported") return new Unsupported(unsupported.value.message);
    if (status !== 0) return new Error(`exited with status ${status}: ${tail(`${stderr}\n${log}`)}`);
    try {
      const reported = valgrindReport(log, adapter.ignoredWarnings);
      if (reported) return new Error(`valgrind reported: ${tail(reported)}`);
      return measuredCost(readFileSync(out, "utf8"), MEASURED_RUN, alsoExcluded);
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
  }

  function simulate(harness: InstalledHarness, task: SimulationTask): Promise<SimulatedCost | Error> {
    return inJobs(async () => {
      const own = ownDirectory();
      try {
        const request: Request = { command: "measure", ...task };
        const { status, stdout, stderr } = await containers.run({
          mounts: [...harnessMounts(harness, own), ...(await bundleMounts(harness))],
          environment: { [REQUEST_VARIABLE]: JSON.stringify(request) },
          command: ["simulate", path.posix.join(CONTAINER_SIMULATION, CALLGRIND_OUT)]
        }).done;
        return outcomeOf(status, stdout, stderr, own);
      } finally {
        rmSync(own, { recursive: true, force: true });
      }
    });
  }

  return {
    version,
    valgrind,
    id: containers.id(),
    adapter,
    check,
    measure(harness, tasks) {
      let done = 0;
      const step = Math.max(1, Math.ceil(tasks.length / PROGRESS_STEPS));
      const simulated = tasks.map(async (task) => {
        const cost = await simulate(harness, task);
        if (++done % step === 0 || done === tasks.length) console.error(`  ${done} of ${tasks.length} simulated`);
        return cost;
      });
      // Every simulation finishes before this settles, so none still reads the package when the next commit's is installed.
      return Promise.allSettled(simulated).then((settled) => {
        const refused = settled.find((outcome) => outcome.status === "rejected");
        if (refused) throw refused.reason;
        return settled.map((outcome) => (outcome as PromiseFulfilledResult<SimulatedCost | Error>).value);
      });
    },
    stop() {
      for (const bundle of bundles.values()) void bundle.then((directory) => rmSync(directory, { recursive: true, force: true }), () => {});
      bundles.clear();
    }
  };
}
