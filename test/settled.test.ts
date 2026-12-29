/**
 * Simulates short scenarios in a real simulation image, checking V8 does no
 * one-off work while measured: work a first run pays for, or a run after a
 * collection, and the next doesn't. It runs only when given a runtime or an
 * image, as `image.ts` says.
 *
 * It finds V8's functions by name, so it checks Node's images only.
 */
import { SETTLING_RUNS, WARM_UP_RUNS } from "../src/simulation/protocol.ts";
import { givenImage, givenNode } from "./image.ts";
import { measuredFunctions } from "./measured-functions.ts";

const TIME_LIMIT_MS = 300_000;

/** Each puts one chunk through a stream of the runtime's own: a lot of code, run once each time. */
const HARNESS = `
import { once } from "node:events";
import { Transform } from "node:stream";
const web = async () => {
  const source = new ReadableStream({ start(controller) { controller.enqueue("chunk"); controller.close(); } });
  const upper = new TransformStream({ transform(chunk, controller) { controller.enqueue(chunk.toUpperCase()); } });
  const reader = source.pipeThrough(upper).getReader();
  while (!(await reader.read()).done);
};
const node = async () => {
  const upper = new Transform({ transform(chunk, _, done) { done(null, String(chunk).toUpperCase()); } });
  upper.on("data", () => {});
  const ended = once(upper, "end");
  upper.end("chunk");
  await ended;
};
export default { id: "streams", scenarios: [{ name: "web", run: web }, { name: "node", run: node }] };
`;
const SCENARIOS = ["web", "node"];

/**
 * V8 filling inline caches, and compiling. Plain loads (`Runtime_LoadIC_Miss`)
 * aren't here, as every measured run misses one, for 1,300 instructions.
 */
const ONE_OFF = /^v8::internal::(Runtime_(KeyedLoadIC|StoreIC|KeyedStoreIC)_Miss|baseline::BaselineCompiler::GenerateCode|interpreter::BytecodeGenerator::GenerateBytecode)\(/;

/**
 * Calls WebAssembly that only the measured run makes hot, then waits, so V8,
 * which optimises on a thread of its own, does so there if it ever does.
 * `sum` adds up the numbers from n down to 1.
 */
const HOT_WEBASSEMBLY = `
const { sum } = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([
  0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 6, 1, 0x60, 1, 0x7f, 1, 0x7f, 3, 2, 1, 0, 7, 7, 1, 3, 0x73, 0x75, 0x6d, 0, 0,
  10, 27, 1, 25, 1, 1, 0x7f, 3, 0x40, 0x20, 1, 0x20, 0, 0x6a, 0x21, 1, 0x20, 0, 0x41, 1, 0x6b, 0x22, 0, 0x0d, 0, 0x0b, 0x20, 1, 0x0b
]))).exports;
let runs = 0;
const run = async () => {
  const size = ++runs > ${WARM_UP_RUNS + SETTLING_RUNS} ? 100_000 : 100;
  for (let call = 0; call < 40; call++) sum(size);
  await new Promise((resolve) => setTimeout(resolve, 100));
};
export default { id: "webassembly", scenarios: [{ name: "hot", run }] };
`;

describe.runIf(givenNode())("measuring in the image", () => {
  it(
    "neither fills inline caches again nor compiles in the measured run",
    async () => {
      const functions = await measuredFunctions(givenImage(), HARNESS, "streams", SCENARIOS);
      expect(functions.map((names) => names.filter((name) => ONE_OFF.test(name)))).toEqual(SCENARIOS.map(() => []));
    },
    TIME_LIMIT_MS
  );

  it(
    "doesn't optimise WebAssembly in the measured run",
    async () => {
      const [functions] = await measuredFunctions(givenImage(), HOT_WEBASSEMBLY, "webassembly", ["hot"]);
      expect(functions.filter((name) => name.startsWith("v8::internal::compiler::"))).toEqual([]);
    },
    TIME_LIMIT_MS
  );
});
