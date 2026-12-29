/** What callgrind counted in one measured region: instructions, and CodSpeed's estimate of the cycles they take, in its own scaled units. */
export interface SimulatedCost {
  instructions: number;
  cycles: number;
}

const TRIGGER = "desc: Trigger: ";
const CLIENT_REQUEST = "Client Request: ";
const POSITIONS = "positions: ";
const EVENTS = "events: ";
const TOTALS = "totals: ";
const FUNCTION = "fn=";
const CALLED_FUNCTION = "cfn=";
const CALLS = "calls=";
const COST_LINE = /^[0-9+\-*]/;
/** The public entry points of glibc's allocator and of its formatted output, as callgrind names them, with or without a symbol version. */
const GLIBC_EXCLUDED_ENTRY =
  /^(malloc|free|calloc|realloc|posix_memalign|aligned_alloc|memalign|valloc|pvalloc|(__)?v?(s|sn|f|as)?printf(_chk)?)(@@?GLIBC_[\d.]+)?$/;

const fields = (line: string, prefix: string) => line.slice(prefix.length).trim().split(/\s+/);

function reachableFrom(starts: Iterable<string>, calls: Map<string, Set<string>>): Set<string> {
  const reached = new Set(starts);
  for (const caller of reached) for (const called of calls.get(caller) ?? []) reached.add(called);
  return reached;
}

/**
 * The cost of each part of a callgrind output that a client request named
 * `label` dumped, in order, without what glibc's allocator and its formatted
 * output spent inside them.
 * Callgrind writes a part per dump, each naming what triggered it, its events,
 * each function's costs and its calls' inclusive costs, and at its end their
 * totals, leaving out trailing zeros.
 *
 * What `malloc` and `free` do inside depends on the state of their free lists,
 * which what the process did before the measured region leaves different from
 * one run to the next. So each call into one of the allocator's public entry
 * points from outside the allocator is taken out of the totals with everything
 * it did, while what calls it, and so how often, still counts. The allocator
 * is its entry points and every function the part shows them reaching, so
 * glibc's internal names don't matter, and a call an internal function makes
 * back into an entry point, already in the cost of the call into the
 * allocator, isn't taken out again.
 *
 * glibc's formatted output (`snprintf` and the like) is taken out the same
 * way, as what it costs depends on the digits of what it formats. JavaScript
 * doesn't reach it, as engines turn numbers into text themselves; what does
 * is V8 formatting each garbage collection's line into its trace buffer,
 * whose time since the process started, on Deno, depends on how many turns
 * its event loop took before the scenario ran.
 */
function partCosts(callgrind: string, label: string, alsoExcluded?: RegExp): SimulatedCost[] {
  const isExcluded = (name: string) => GLIBC_EXCLUDED_ENTRY.test(name) || (alsoExcluded?.test(name) ?? false);
  const costs: SimulatedCost[] = [];
  let inPart = false;
  let positions = 1;
  let events: string[] = [];
  let caller = "";
  let called = "";
  let callCost = false;
  let calls = new Map<string, Set<string>>();
  let entryCalls: { caller: string; called: string; cost: number[] }[] = [];
  for (const line of callgrind.split("\n")) {
    if (line.startsWith(TRIGGER)) {
      inPart = line.slice(TRIGGER.length).trim() === `${CLIENT_REQUEST}${label}`;
      calls = new Map();
      entryCalls = [];
    } else if (!inPart) continue;
    else if (line.startsWith(POSITIONS)) positions = fields(line, POSITIONS).length;
    else if (line.startsWith(EVENTS)) events = fields(line, EVENTS);
    else if (line.startsWith(FUNCTION)) caller = line.slice(FUNCTION.length);
    else if (line.startsWith(CALLED_FUNCTION)) {
      called = line.slice(CALLED_FUNCTION.length);
      calls.set(caller, (calls.get(caller) ?? new Set()).add(called));
    } else if (line.startsWith(CALLS)) callCost = true;
    else if (callCost && COST_LINE.test(line)) {
      callCost = false;
      if (isExcluded(called)) entryCalls.push({ caller, called, cost: line.trim().split(/\s+/).slice(positions).map(Number) });
    } else if (line.startsWith(TOTALS)) {
      inPart = false;
      const excluded = reachableFrom(
        [...calls.keys(), ...entryCalls.map(({ called }) => called)].filter(isExcluded),
        calls
      );
      const totals = fields(line, TOTALS).map(Number);
      const count = (event: string) => {
        const index = events.indexOf(event);
        if (index === -1) throw new Error(`callgrind output has no ${event} event`);
        const outside = entryCalls.filter(({ caller }) => !excluded.has(caller)).reduce((sum, { cost }) => sum + (cost[index] ?? 0), 0);
        return (totals[index] ?? 0) - outside;
      };
      costs.push({ instructions: count("Ir"), cycles: count("Ct") });
    }
  }
  return costs;
}

/**
 * The cost of the first part of a callgrind output that a client request named `label` dumped, as {@link partCosts} counts it,
 * leaving out too the entry points `alsoExcluded` matches, as a runtime with an allocator of its own, such as workerd's tcmalloc, names them.
 */
export function measuredCost(callgrind: string, label: string, alsoExcluded?: RegExp): SimulatedCost {
  const [cost] = partCosts(callgrind, label, alsoExcluded);
  if (!cost) throw new Error(`callgrind output has no part dumped by ${label}`);
  return cost;
}

const HOST_CACHE_WARNING = /^--\d+-- warning: (specified|simulated) LL cache: /;

/** Text that matches itself exactly in a regular expression. */
const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * What valgrind's log reports that makes a simulation untrustworthy: all of
 * it, but its warnings about the host's own last-level cache, which some
 * runners' CPUs give, as the simulated caches are set on the command line,
 * and the warnings a runtime adapter names as harmless, such as workerd's
 * query of its signal mask, which the kernel answers but valgrind warns of.
 */
export function valgrindReport(log: string, ignored: string[] = []): string {
  const harmless = ignored.map((warning) => new RegExp(`^--\\d+-- ${literally(warning)}$`));
  return log
    .split("\n")
    .filter((line) => line.trim() && !HOST_CACHE_WARNING.test(line) && !harmless.some((warning) => warning.test(line)))
    .join("\n");
}
