import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "./repository.ts";

const SOURCE = fileURLToPath(new URL("../image/clock.c", import.meta.url));
const REALTIME_START = "2000-01-01T00:00:00";
const STEP_MS = 0.001;

/** Compiles the image's clock, as its Dockerfile does. */
function compileClock(): string {
  const library = path.join(scratch().directory, "clock.so");
  execFileSync("gcc", ["-O2", "-shared", "-fPIC", "-Wall", "-Wextra", "-Werror", "-o", library, SOURCE]);
  return library;
}

/**
 * Waits on a futex as Rust does, by calling the kernel itself: for 250 ms,
 * until 250 ms from now, and for as long as tokio keeps an idle thread, which
 * is woken once that has passed. Prints how far each moved the thread's
 * clock, and how long each really took, in ms, and the last's result.
 */
const FUTEX_WAITS = `
#define _GNU_SOURCE
#include <linux/futex.h>
#include <pthread.h>
#include <stdio.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>
static int word;
static double ms(struct timespec t) { return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
static double simulated(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return ms(t); }
static double real(void) { struct timespec t; syscall(SYS_clock_gettime, CLOCK_MONOTONIC, &t); return ms(t); }
static long wait_on(int op, struct timespec *timeout) {
  double s = simulated(), r = real();
  long result = syscall(SYS_futex, &word, op | FUTEX_PRIVATE_FLAG, 0, timeout, NULL, FUTEX_BITSET_MATCH_ANY);
  printf("%.3f %.0f ", simulated() - s, real() - r);
  return result;
}
static void *idle(void *unused) {
  struct timespec keep_alive = {10, 0};
  printf("%ld\\n", wait_on(FUTEX_WAIT, &keep_alive));
  return unused;
}
int main(void) {
  struct timespec length = {0, 250000000}, deadline;
  wait_on(FUTEX_WAIT, &length);
  clock_gettime(CLOCK_MONOTONIC, &deadline);
  deadline.tv_nsec += 250000000;
  if (deadline.tv_nsec >= 1000000000) { deadline.tv_sec++; deadline.tv_nsec -= 1000000000; }
  wait_on(FUTEX_WAIT_BITSET, &deadline);
  pthread_t thread;
  pthread_create(&thread, NULL, idle, NULL);
  sleep(11);
  syscall(SYS_futex, &word, FUTEX_WAKE_PRIVATE, 1, NULL, NULL, 0);
  pthread_join(thread, NULL);
}
`;
const FUTEX_TEST_LIMIT_MS = 30_000;

const RUNS_WHERE_THE_IMAGE_DOES = process.platform === "linux";

describe.runIf(RUNS_WHERE_THE_IMAGE_DOES)("the simulation's clock", () => {
  let library = "";
  beforeAll(() => {
    library = compileClock();
  });

  /** What `script` prints when node runs it with the clock preloaded. */
  const underClock = (script: string) => execFileSync(process.execPath, ["-e", script], { encoding: "utf8", env: { ...process.env, LD_PRELOAD: library } }).trim();

  it("gives the same readings to every run of the same code, advancing a step per read from fixed starts", () => {
    const script = "console.log(JSON.stringify([new Date().toISOString(), performance.timeOrigin, performance.now(), performance.now()]))";
    const [date, origin, first, second] = JSON.parse(underClock(script));
    expect(underClock(script)).toBe(JSON.stringify([date, origin, first, second]));
    expect(date.startsWith(REALTIME_START)).toBe(true);
    expect(Math.floor(origin / 1000)).toBe(Math.floor(Date.parse(`${REALTIME_START}Z`) / 1000));
    expect(second - first).toBeCloseTo(STEP_MS, 6);
  });

  it("moves a thread's clock on by a timer's delay when it waits the timer out", () => {
    const elapsed = Number(underClock("const start = performance.now(); setTimeout(() => console.log(performance.now() - start), 250)"));
    expect(elapsed).toBeGreaterThanOrEqual(250);
    expect(elapsed).toBeLessThan(251);
  });

  it("keeps I/O, a worker's messages and timers in the order they complete", () => {
    const script = `
      const order = [];
      setTimeout(() => order.push("timer"), 1000);
      require("node:fs").readFile(require("node:os").devNull, () => order.push("file"));
      new (require("node:worker_threads").Worker)("require('node:worker_threads').parentPort.postMessage(0)", { eval: true }).on("message", () => order.push("worker"));
      setTimeout(() => console.log(order.join()), 2000);`;
    expect(underClock(script)).toBe("file,worker,timer");
  });

  it("moves a thread's clock on by a futex's timeout, but leaves a wait as long as the adapter's setting until it's woken", () => {
    const { directory } = scratch();
    const [source, program] = [path.join(directory, "waits.c"), path.join(directory, "waits")];
    writeFileSync(source, FUTEX_WAITS);
    execFileSync("gcc", ["-O2", "-pthread", "-o", program, source]);
    const printed = execFileSync(program, { encoding: "utf8", env: { ...process.env, LD_PRELOAD: library, SIMULATED_BENCHMARKS_ENDLESS_WAIT_NS: "9000000000" } });
    const [length, lengthReal, deadline, deadlineReal, idle, idleReal, idleResult] = printed.trim().split(/\s+/).map(Number);
    for (const simulated of [length, deadline]) {
      expect(simulated).toBeGreaterThanOrEqual(249);
      expect(simulated).toBeLessThan(251);
    }
    for (const real of [lengthReal, deadlineReal]) expect(real).toBeGreaterThanOrEqual(249);
    expect(idle).toBeLessThan(1);
    expect(idleReal).toBeGreaterThan(10_500);
    expect(idleResult).toBe(0);
  }, FUTEX_TEST_LIMIT_MS);
});
