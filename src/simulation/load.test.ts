import { json, scratch, writeFiles } from "../../test/repository.ts";
import { Unsupported } from "../contract.ts";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { harnessModule } from "../harness.ts";
import { checkScenario, checkStartOf, harnessOf, scenarioOf, specifierOf, unsupportedWhereUndefined, type LoadedHarness } from "./load.ts";
import { checkedOf, HARNESS_MODULE } from "./protocol.ts";

const TIME_LIMIT_MS = 1000;

const PACKAGE = {
  "node_modules/measured/package.json": json({ name: "measured", type: "module", exports: { ".": "./index.js", "./web": "./web.js" } }),
  "node_modules/measured/index.js": "export const greet = (name) => `Hello, ${name}`;\n",
  "node_modules/measured/web.js": "export const shout = (text) => text.toUpperCase();\n",
  "package.json": json({ name: "bench", type: "module" })
};

/** Checks every scenario, as the worker does. */
async function checkHarness(loaded: LoadedHarness, timeLimitMs: number) {
  const start = checkStartOf(loaded);
  const checked = [];
  for (const scenario of start.scenarios) checked.push(await checkScenario(loaded, scenario, timeLimitMs));
  return checkedOf(start, checked);
}

let imports = 0;

describe("harnessOf, through the harness module", () => {
  let harness: ReturnType<typeof scratch>;
  const load = (entry: string, files: Record<string, string>) => {
    writeFiles(harness.directory, { ...PACKAGE, [entry]: files[entry], ...files, [HARNESS_MODULE]: harnessModule(entry, "measured") });
    // Each import of the module afresh, as the same path's would be cached.
    return import(`${pathToFileURL(path.join(harness.directory, HARNESS_MODULE)).href}?${++imports}`).then(({ module, load, packageName }) => harnessOf(module, load, packageName));
  };
  beforeEach(() => (harness = scratch()));
  afterEach(() => harness.remove());

  it("passes the entries themselves as the Api where the harness has no eras, recording each that fails to load", async () => {
    const loaded = await load("index.js", {
      "index.js": 'export const entries = [".", "./web", "./node"];\nexport default { id: "greet", scenarios: [] };\n'
    });
    const api = loaded.api as Record<string, Record<string, unknown>>;

    expect(Object.keys(api["."])).toEqual(["greet"]);
    expect(Object.keys(api["./web"])).toEqual(["shout"]);
    expect(loaded.entryFailures).toEqual({ "./node": expect.stringContaining("./node") });
    expect(loaded.era).toBeUndefined();
  });

  it("loads only the root entry where the harness declares none", async () => {
    const loaded = await load("index.js", { "index.js": 'export default [{ id: "greet", scenarios: [] }];\n' });

    expect(Object.keys(loaded.api as object)).toEqual(["."]);
  });

  it("binds with the first era whose detect matches, newest first", async () => {
    const loaded = await load("index.js", {
      "index.js": `export const eras = [
  { name: "v3", detect: (entries) => "welcome" in entries["."], bind: () => ({ greet: "v3" }) },
  { name: "v2", detect: (entries) => "greet" in entries["."], bind: (entries) => ({ greet: entries["."].greet }) },
  { name: "v1", detect: () => true, bind: () => ({ greet: "v1" }) }
];
export default { id: "greet", scenarios: [] };
`
    });

    expect(loaded.era).toBe("v2");
    expect((loaded.api as { greet(name: string): string }).greet("Ada")).toBe("Hello, Ada");
  });

  it("throws when no era's detect matches", async () => {
    await expect(
      load("index.js", { "index.js": 'export const eras = [{ name: "v9", detect: () => false, bind: () => ({}) }];\nexport default [];\n' })
    ).rejects.toThrow("no era's detect matches this commit's entries (v9)");
  });

  it("throws for two benchmarks with one id, or two scenarios with one name", async () => {
    await expect(load("index.js", { "index.js": 'export default [{ id: "a", scenarios: [] }, { id: "a", scenarios: [] }];\n' })).rejects.toThrow(
      "two benchmarks with the id a"
    );
    await expect(
      load("two.js", { "two.js": 'export default { id: "a", scenarios: [{ name: "x", run() {} }, { name: "x", run() {} }] };\n' })
    ).rejects.toThrow("benchmark a has two scenarios named x");
  });

  it("throws when the entry has no default export", async () => {
    await expect(load("index.js", { "index.js": "export const entries = ['.'];\n" })).rejects.toThrow("no default export of its benchmarks");
  });
});

describe("unsupportedWhereUndefined", () => {
  it("throws Unsupported on reading a member bound as undefined, but not one never bound, or a defined one", () => {
    const api = unsupportedWhereUndefined({ present: 1, absent: undefined as unknown });

    expect(() => api.absent).toThrow(Unsupported);
    expect((api as Record<string, unknown>).then).toBeUndefined();
    expect(api.present).toBe(1);
  });
});

describe("specifierOf", () => {
  it("names the root entry by the package's name, and a subpath under it", () => {
    expect(specifierOf("measured", ".")).toBe("measured");
    expect(specifierOf("@scope/measured", "./web")).toBe("@scope/measured/web");
  });
});

describe("checkHarness", () => {
  const benchmark = (scenarios: object[]) => ({ entryFailures: {}, api: unsupportedWhereUndefined({ greet: (name: string) => `Hello, ${name}`, shout: undefined }), benchmarks: [{ id: "greet", labels: ["text"], scenarios }] }) as never;

  it("keeps a scenario whose check passes on what run gave, after setup", async () => {
    const checked = await checkHarness(
      benchmark([{ name: "ok", setup: () => "Ada", run: (api: { greet(name: string): string }, name: string) => api.greet(name), check: (output: string) => { if (output !== "Hello, Ada") throw new Error(output); } }]),
      TIME_LIMIT_MS
    );

    expect(checked.scenarios).toEqual([{ benchmark: "greet", scenario: "ok" }]);
    expect(checked.benchmarks).toEqual({ greet: { labels: ["text"] } });
    expect(checked.gaps).toEqual([]);
  });

  it("gives an unsupported gap to a scenario that reads an undefined member, or throws Unsupported", async () => {
    const checked = await checkHarness(
      benchmark([
        { name: "reads", run: (api: { shout(text: string): string }) => api.shout("a") },
        { name: "throws", setup: () => { throw new Unsupported("needs streams"); }, run() {} }
      ]),
      TIME_LIMIT_MS
    );

    expect(checked.gaps).toEqual([
      { benchmark: "greet", scenario: "reads", reason: "unsupported", detail: "shout is undefined at this commit" },
      { benchmark: "greet", scenario: "throws", reason: "unsupported", detail: "needs streams" }
    ]);
  });

  it("gives an invalid gap to a scenario whose check fails, or that throws anything else", async () => {
    const checked = await checkHarness(
      benchmark([
        { name: "wrong", run: () => "Hi", check: (output: string) => { throw new Error(`expected Hello, got ${output}`); } },
        { name: "broken", run: () => { throw new TypeError("not a function"); } }
      ]),
      TIME_LIMIT_MS
    );

    expect(checked.gaps).toEqual([
      { benchmark: "greet", scenario: "wrong", reason: "invalid", detail: "expected Hello, got Hi" },
      { benchmark: "greet", scenario: "broken", reason: "invalid", detail: "not a function" }
    ]);
  });
});

describe("scenarioOf", () => {
  it("runs the scenario on the state it was last set up with", async () => {
    let next = 1;
    const setup = async (api: number) => api * next++;
    const { setUp, run } = scenarioOf({ entryFailures: {}, api: 3, benchmarks: [{ id: "b", scenarios: [{ name: "s", setup, run: (api: number, state: number) => [api, state] }] }] } as never, "b", "s");

    await setUp();
    expect([run(), run()]).toEqual([[3, 3], [3, 3]]);
    await setUp();
    expect(run()).toEqual([3, 6]);
  });

  it("throws for a scenario the harness doesn't have", () => {
    expect(() => scenarioOf({ entryFailures: {}, api: {}, benchmarks: [] } as never, "b", "s")).toThrow("no scenario s in benchmark b");
  });
});
