// Bundles the worker with the harness and the commit's package, for a runtime
// that loads a bundle, whose adapter.json gives the export conditions, and
// whose main.mjs starts the worker on it, into a directory of its own with
// any files the runtime reads beside it.
//
// bundle <out directory>
//
// The harness's copy is at /harness, with the commit's package where it
// resolves it. Its harness module is imported here, on Node, only for the
// entries the harness names, each resolved for the runtime: one that doesn't
// resolve at this commit rejects when loaded, as an import would on a
// runtime that resolves the harness's copy itself.
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

const HOME = "/opt/simulated-benchmarks";
const RUNTIME = `${HOME}/runtime`;
const HARNESS = "/harness";
const [out] = process.argv.slice(2);
const { bundle: settings } = JSON.parse(readFileSync(`${RUNTIME}/adapter.json`, "utf8"));
const { module, packageName, entry } = await import(`${HARNESS}/simulated-benchmarks-harness.mjs`);
const specifierOf = (subpath) => (subpath === "." ? packageName : `${packageName}${subpath.slice(1)}`);

const NAMESPACE = "simulated-benchmarks";
const harness = {
  name: NAMESPACE,
  setup(bundler) {
    bundler.onResolve({ filter: /^simulated-benchmarks-worker$/ }, () => ({ path: `${HOME}/worker.mjs` }));
    bundler.onResolve({ filter: /^simulated-benchmarks-harness$/ }, () => ({ path: "harness", namespace: NAMESPACE }));
    bundler.onLoad({ filter: /.*/, namespace: NAMESPACE }, async () => {
      const loaders = [];
      for (const subpath of module.entries ?? ["."]) {
        const specifier = specifierOf(subpath);
        const { errors } = await bundler.resolve(specifier, { kind: "dynamic-import", resolveDir: HARNESS });
        const loader = errors.length === 0 ? `import(${JSON.stringify(specifier)})` : `Promise.reject(new Error(${JSON.stringify(errors[0].text)}))`;
        loaders.push(`${JSON.stringify(specifier)}: () => ${loader}`);
      }
      return {
        resolveDir: HARNESS,
        contents: [
          `export * as module from ${JSON.stringify(path.join(HARNESS, entry))};`,
          `export const packageName = ${JSON.stringify(packageName)};`,
          `const loaders = { ${loaders.join(", ")} };`,
          `export const load = (specifier) => loaders[specifier]();`
        ].join("\n")
      };
    });
  }
};

mkdirSync(out, { recursive: true });
await build({
  entryPoints: [`${RUNTIME}/main.mjs`],
  outfile: path.join(out, "worker.mjs"),
  bundle: true,
  format: "esm",
  platform: settings.platform ?? "neutral",
  conditions: settings.conditions,
  mainFields: ["module", "main"],
  external: settings.external ?? [],
  target: "es2022",
  plugins: [harness],
  logLevel: "warning"
});
for (const file of settings.copy ?? []) copyFileSync(path.join(RUNTIME, file), path.join(out, file));
