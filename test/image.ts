/**
 * The simulation image that the tests which need one run in. They need Docker
 * too, so they run only when given a runtime, with any version after `@`,
 * whose image is pulled or built, or an image:
 *
 * `SIMULATED_BENCHMARKS_RUNTIME=quickjs npx vitest run test/repeats.test.ts`
 * `SIMULATED_BENCHMARKS_IMAGE=simulated-benchmarks:<tag> npx vitest run test/repeats.test.ts`
 */
import { execFileSync } from "node:child_process";
import { archOf, ensureImages, resolveImage } from "../src/image.ts";
import { runtimesOf } from "../src/runtime.ts";

const { SIMULATED_BENCHMARKS_IMAGE: IMAGE, SIMULATED_BENCHMARKS_RUNTIME: RUNTIME } = process.env;

/** Whether the run was given an image, or a runtime to get one for. */
export const GIVEN_IMAGE = Boolean(IMAGE || RUNTIME);

/** The image given, or the runtime's, pulled or built. */
export function givenImage(): string {
  if (IMAGE) return IMAGE;
  const [{ runtime, version }] = runtimesOf(RUNTIME!);
  const image = resolveImage(runtime, version, archOf(process.arch));
  ensureImages([image]);
  return image.ref;
}

/** Whether the image given is Node's. */
export function givenNode(): boolean {
  if (IMAGE) return execFileSync("docker", ["run", "--rm", IMAGE, "bash", "-c", "command -v node || true"], { encoding: "utf8" }).trim() !== "";
  return Boolean(RUNTIME) && runtimesOf(RUNTIME!)[0].runtime === "node";
}
