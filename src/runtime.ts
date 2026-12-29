/**
 * The runtimes simulated. Each is a runtime adapter, the directory
 * `image/runtimes/<runtime>/`: `adapter.json` declares what the simulator and
 * the page need to know of it, `install.sh` installs a version of it in the
 * image, `runtime.sh` says how to run the worker on it, natively and
 * simulated, so that a cost repeats, and `main.mjs` starts the worker on it.
 * Nothing else names a runtime.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { packageRoot } from "./files.ts";

/** A runtime, by its adapter's directory's name, such as `node`. */
export type Runtime = string;

/** How a runtime gets the harness and the package: it resolves the harness's copy itself, or runs a bundle made for it at each commit. */
export type Loading = "resolved" | "bundled";

/** What a runtime adapter declares of itself, in its `adapter.json`. */
export interface Adapter {
  /** The runtime's name, as the page and messages give it. */
  name: string;
  loading: Loading;
  /** For a runtime that loads a bundle: the export conditions and esbuild's settings it's bundled with. */
  bundle?: { conditions: string[]; platform?: string; external?: string[]; copy?: string[] };
  /** A pattern of functions left out of a point with all they call, as glibc's allocator is: the runtime's own allocator, or a lookup whose cost depends on where memory lands. */
  excluded?: string;
  /** Warnings valgrind gives for the runtime that don't make a simulation untrustworthy. */
  ignoredWarnings?: string[];
}

const ADAPTERS = path.join("image", "runtimes");
const DECLARATION = "adapter.json";

let declared: Map<Runtime, Adapter> | undefined;

/** Every runtime adapter, by runtime: Node's first, as the runner's own runtime, then the rest by name. */
export function adapters(root = packageRoot()): Map<Runtime, Adapter> {
  if (root !== packageRoot()) return readAdapters(root);
  declared ??= readAdapters(root);
  return declared;
}

function readAdapters(root: string): Map<Runtime, Adapter> {
  const directory = path.join(root, ADAPTERS);
  return new Map(
    readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .sort((one, other) => Number(other.name === "node") - Number(one.name === "node") || one.name.localeCompare(other.name))
      .map(({ name }) => [name, JSON.parse(readFileSync(path.join(directory, name, DECLARATION), "utf8")) as Adapter])
  );
}

/** Every runtime simulated. */
export const runtimes = (): Runtime[] => [...adapters().keys()];

/** A runtime's name, as the page and messages give it. */
export const nameOf = (runtime: Runtime) => adapters().get(runtime)?.name ?? runtime;

export const isRuntime = (name: string): name is Runtime => adapters().has(name);

/** A runtime to simulate on, and the version asked for: empty for the release's default line. */
export interface RuntimeVersion {
  runtime: Runtime;
  version: string;
}

/**
 * The runtimes a list names, separated by spaces or commas, each with any
 * version after `@`, such as `node deno@2.9.9`, in the order given, each
 * once. Throws on one that isn't simulated, on one named twice, or on none.
 */
export function runtimesOf(list: string): RuntimeVersion[] {
  const named = list
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((item) => {
      const at = item.indexOf("@");
      return at === -1 ? { runtime: item, version: "" } : { runtime: item.slice(0, at), version: item.slice(at + 1) };
    });
  const known = runtimes().join(", ");
  const unknown = named.filter(({ runtime }) => !isRuntime(runtime)).map(({ runtime }) => runtime);
  if (unknown.length > 0) throw new Error(`${unknown.join(", ")} isn't a runtime simulated: ${known}`);
  if (named.length === 0) throw new Error(`no runtime given: name one or more of ${known}`);
  const twice = named.find(({ runtime }, index) => named.findIndex((other) => other.runtime === runtime) !== index);
  if (twice) throw new Error(`${twice.runtime} is named twice in the runtimes`);
  return named;
}
