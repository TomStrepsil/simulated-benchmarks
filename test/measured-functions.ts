/** Runs the worker's `measure` in a real simulation image, for the tests that read what a measured run did. */
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { harnessModule } from "../src/harness.ts";
import { CONTAINER_HARNESS, HARNESS_MODULE, MEASURED_RUN, REQUEST_VARIABLE, type Request } from "../src/simulation/protocol.ts";
import { scratch } from "./repository.ts";

/** The functions of the measured run, from its part of a callgrind output. */
function functionsIn(callgrind: string): string[] {
  const part = callgrind.split(/^part: /m).find((text) => text.includes(`Client Request: ${MEASURED_RUN}`));
  if (!part) throw new Error("callgrind output has no measured run");
  return part.split("\n").filter((line) => line.startsWith("fn=")).map((line) => line.slice("fn=".length));
}

/** Simulates each scenario of a harness's one benchmark, given as its entry's source, giving the functions its measured run called. */
export async function measuredFunctions(image: string, entry: string, benchmark: string, scenarios: string[]): Promise<string[][]> {
  const work = scratch();
  try {
    const write = (file: string, content: string) => {
      mkdirSync(path.dirname(path.join(work.directory, file)), { recursive: true });
      writeFileSync(path.join(work.directory, file), content);
    };
    write("harness/package.json", JSON.stringify({ name: "bench", type: "module" }));
    write("harness/index.js", entry);
    write(`harness/${HARNESS_MODULE}`, harnessModule("index.js", "subject"));
    write("harness/node_modules/subject/package.json", JSON.stringify({ name: "subject", type: "module", main: "index.js" }));
    write("harness/node_modules/subject/index.js", "export {};\n");
    const { uid, gid } = os.userInfo();
    return await Promise.all(
      scenarios.map(async (scenario) => {
        const mounts = ["--volume", `${work.directory}/harness:${CONTAINER_HARNESS}:ro`, "--volume", `${work.directory}:/work`, "--workdir", "/work"];
        const request: Request = { command: "measure", benchmark, scenario };
        const environment = ["--env", `${REQUEST_VARIABLE}=${JSON.stringify(request)}`];
        await promisify(execFile)("docker", ["run", "--rm", "--init", "--user", `${uid}:${gid}`, "--security-opt", "seccomp=unconfined", ...mounts, ...environment, image, "simulate", `/work/${scenario}.out`]);
        const functions = functionsIn(readFileSync(path.join(work.directory, `${scenario}.out`), "utf8"));
        expect(functions.some((name) => name.startsWith("v8::internal::"))).toBe(true);
        return functions;
      })
    );
  } finally {
    work.remove();
  }
}
