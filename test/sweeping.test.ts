/**
 * Simulates scenarios whose warm-up leaves V8 pages of its heap to sweep, in
 * a real simulation image, checking none are swept while measured. It runs
 * only when given a runtime or an image, as `image.ts` says.
 *
 * It finds V8's sweeper by name, so it checks Node's images only: Deno's
 * release build has no symbols, and Bun doesn't run V8.
 */
import { WARM_UP_RUNS } from "../src/simulation/protocol.ts";
import { givenImage, givenNode } from "./image.ts";
import { measuredFunctions } from "./measured-functions.ts";

const TIME_LIMIT_MS = 300_000;
/** How many strings each scenario's measured run interns: which of them runs out of swept memory depends on the V8. */
const INTERNED = [3000, 6000, 12000];

const HARNESS = `
let next = 0;
let runs = 0;
const kept = [];
// Interned strings live in old space. The warm-up interns many and keeps every other one, so the collection before the measured run leaves
// pages to sweep, and the runs after it intern fewer, too few to collect garbage themselves.
const intern = (measured) => () => {
  const count = ++runs <= ${WARM_UP_RUNS} ? 20000 : measured;
  for (let index = 0; index < count; index++) {
    const key = "a-key-to-intern-" + next++;
    ({})[key];
    if (index % 2) kept.push(key);
  }
};
export default { id: "strings", scenarios: ${JSON.stringify(INTERNED)}.map((count) => ({ name: String(count), run: intern(count) })) };
`;

describe.runIf(givenNode())("measuring in the image", () => {
  it(
    "sweeps nothing in the measured run that the collection before it left to sweep",
    async () => {
      const functions = await measuredFunctions(givenImage(), HARNESS, "strings", INTERNED.map(String));
      expect(functions.map((names) => names.filter((name) => name.startsWith("v8::internal::Sweeper::RawSweep")))).toEqual(INTERNED.map(() => []));
    },
    TIME_LIMIT_MS
  );
});
