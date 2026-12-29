// src/contract.ts
var UNSUPPORTED = /* @__PURE__ */ Symbol.for("simulated-benchmarks.unsupported");
var Unsupported = class extends Error {
  constructor(message = "not supported at this commit") {
    super(message);
    this.name = "Unsupported";
  }
  get [UNSUPPORTED]() {
    return true;
  }
};
var isUnsupported = (error) => typeof error === "object" && error !== null && error[UNSUPPORTED] === true;

// src/simulation/time-limit.ts
var MS_PER_S = 1e3;
async function withinTimeLimit(work, limitMs) {
  let timer;
  const expiry = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`didn't finish within ${limitMs / MS_PER_S} s`)), limitMs);
  });
  try {
    return await Promise.race([work, expiry]);
  } finally {
    clearTimeout(timer);
  }
}

// src/simulation/load.ts
var ROOT_ENTRY = ".";
var messageOf = (error) => error instanceof Error ? error.message : String(error);
var specifierOf = (packageName, subpath) => subpath === ROOT_ENTRY ? packageName : `${packageName}${subpath.slice(1)}`;
function unsupportedWhereUndefined(api) {
  if (typeof api !== "object" || api === null) return api;
  return new Proxy(api, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (value === void 0 && typeof property === "string" && Object.hasOwn(target, property)) {
        throw new Unsupported(`${property} is undefined at this commit`);
      }
      return value;
    }
  });
}
function benchmarksOf(module) {
  if (module.default === void 0) throw new Error("the harness's entry has no default export of its benchmarks");
  const benchmarks = [module.default].flat();
  const ids = /* @__PURE__ */ new Set();
  for (const { id, scenarios } of benchmarks) {
    if (ids.has(id)) throw new Error(`the harness has two benchmarks with the id ${id}`);
    ids.add(id);
    const names = scenarios.map(({ name }) => name);
    const repeated = names.find((name, index) => names.indexOf(name) !== index);
    if (repeated !== void 0) throw new Error(`benchmark ${id} has two scenarios named ${repeated}`);
  }
  return benchmarks;
}
async function harnessOf(module, load, packageName) {
  const entries = {};
  const entryFailures = {};
  for (const subpath of module.entries ?? [ROOT_ENTRY]) {
    try {
      entries[subpath] = await load(specifierOf(packageName, subpath));
    } catch (error) {
      entries[subpath] = void 0;
      entryFailures[subpath] = messageOf(error);
    }
  }
  const benchmarks = benchmarksOf(module);
  if (!module.eras) return { entryFailures, benchmarks, api: unsupportedWhereUndefined(entries) };
  const era = module.eras.find(({ detect }) => detect(entries));
  if (!era) {
    const failures = Object.entries(entryFailures).map(([subpath, message]) => `; ${subpath} failed to load: ${message}`).join("");
    throw new Error(`no era's detect matches this commit's entries (${module.eras.map(({ name }) => name).join(", ")})${failures}`);
  }
  return { era: era.name, entryFailures, benchmarks, api: unsupportedWhereUndefined(era.bind(entries)) };
}
function checkStartOf(loaded) {
  return {
    ...loaded.era && { era: loaded.era },
    entryFailures: loaded.entryFailures,
    benchmarks: Object.fromEntries(loaded.benchmarks.map(({ id, labels }) => [id, { labels: labels ?? [] }])),
    scenarios: loaded.benchmarks.flatMap(({ id, scenarios }) => scenarios.map(({ name }) => ({ benchmark: id, scenario: name })))
  };
}
async function checkScenario(loaded, { benchmark, scenario }, timeLimitMs) {
  const found = loaded.benchmarks.find(({ id }) => id === benchmark).scenarios.find(({ name }) => name === scenario);
  try {
    await withinTimeLimit(
      (async () => {
        const state = await found.setup?.(loaded.api);
        const output = await found.run(loaded.api, state);
        await found.check?.(output, state);
      })(),
      timeLimitMs
    );
    return { benchmark, scenario };
  } catch (error) {
    return { benchmark, scenario, gap: { reason: isUnsupported(error) ? "unsupported" : "invalid", detail: messageOf(error) } };
  }
}
function scenarioOf(loaded, benchmarkId, scenarioName) {
  const scenario = loaded.benchmarks.find(({ id }) => id === benchmarkId)?.scenarios.find(({ name }) => name === scenarioName);
  if (!scenario) throw new Error(`the harness has no scenario ${scenarioName} in benchmark ${benchmarkId}`);
  let state;
  return {
    setUp: async () => {
      state = await scenario.setup?.(loaded.api);
    },
    run: () => scenario.run(loaded.api, state)
  };
}

// src/simulation/protocol.ts
var WARM_UP_RUNS = 12;
var SETTLING_RUNS = 4;
var MEASURED_RUN = "simulated-benchmarks-measured-run";
var LINE_TAG = "simulated-benchmarks:";
var START_LINE = `${LINE_TAG}start`;
var STOP_LINE = `${LINE_TAG}stop`;
var resultLine = (type, value) => `${LINE_TAG}${type} ${JSON.stringify(value)}`;

// src/simulation/worker.ts
async function runOnce(run) {
  const pending = run();
  if (pending instanceof Promise) await pending;
}
async function runTimes({ setUp, run }, times) {
  for (let index = 0; index < times; index++) {
    await setUp();
    await runOnce(run);
  }
}
async function runWorker(platform, { module, packageName, load }) {
  if (!platform.request) throw new Error("no request: the simulator gives one in the environment");
  const request = JSON.parse(platform.request);
  const loaded = await harnessOf(module, load, packageName);
  switch (request.command) {
    case "check": {
      const start = checkStartOf(loaded);
      platform.print(resultLine("check-start", start));
      const { after } = request;
      const from = after ? start.scenarios.findIndex(({ benchmark, scenario }) => benchmark === after.benchmark && scenario === after.scenario) + 1 : 0;
      for (const scenario of start.scenarios.slice(from)) platform.print(resultLine("checked", await checkScenario(loaded, scenario, request.timeLimitMs)));
      platform.print(resultLine("check-end", {}));
      break;
    }
    case "measure":
      try {
        const scenario = scenarioOf(loaded, request.benchmark, request.scenario);
        await runTimes(scenario, WARM_UP_RUNS);
        await platform.tick();
        platform.collectGarbage();
        await runTimes(scenario, SETTLING_RUNS);
        await scenario.setUp();
        await platform.tick();
        platform.collectYoungGarbage?.();
        if (platform.mark) platform.mark.start();
        else platform.print(START_LINE);
        await runOnce(scenario.run);
        if (platform.mark) platform.mark.stop();
        else platform.print(STOP_LINE);
      } catch (error) {
        if (!isUnsupported(error)) throw error;
        platform.print(resultLine("unsupported", { message: error.message }));
      }
      break;
    default:
      throw new Error(`${request.command ?? "no command"} isn't check or measure`);
  }
}
export {
  MEASURED_RUN,
  runWorker
};
