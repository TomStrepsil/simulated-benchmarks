// node scripts/cost-diff.ts <a> <b>: each function's self instructions in the measured run, where two callgrind outputs differ, largest first. For finding why a cost varies.
import { readFileSync } from "node:fs";
function selfCosts(file: string) {
  const costs = new Map<string, number>();
  const names = new Map<string, string>();
  let inPart = false, fn = "", call = false;
  const nameOf = (raw: string) => {
    const m = raw.match(/^\((\d+)\)(?: (.*))?$/);
    if (!m) return raw;
    if (m[2]) names.set(m[1], m[2]);
    return names.get(m[1]) ?? raw;
  };
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("desc: Trigger: ")) inPart = line.includes("simulated-benchmarks-measured-run");
    if (!inPart) continue;
    if (line.startsWith("fn=")) fn = nameOf(line.slice(3));
    else if (line.startsWith("cfn=")) nameOf(line.slice(4));
    else if (line.startsWith("calls=")) call = true;
    else if (/^[0-9+\-*]/.test(line)) {
      if (call) { call = false; continue; }
      const ir = Number(line.trim().split(/\s+/)[1] ?? 0);
      costs.set(fn, (costs.get(fn) ?? 0) + ir);
    }
  }
  return costs;
}
const [a, b] = process.argv.slice(2).map(selfCosts);
const rows = [...new Set([...a.keys(), ...b.keys()])].map((fn) => [fn, (b.get(fn) ?? 0) - (a.get(fn) ?? 0)] as const).filter(([, d]) => d !== 0);
rows.sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]));
for (const [fn, d] of rows.slice(0, 25)) console.log(`${d}\t${fn.slice(0, 160)}`);
