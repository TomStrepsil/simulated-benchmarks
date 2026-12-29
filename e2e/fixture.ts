/**
 * The e2e fixture: a tiny package's history, built as a git repository.
 *
 * `node e2e/fixture.ts <directory>` builds it in an empty directory.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const manifest = (version: string) => json({ name: "e2e-greeter", version, type: "module", main: "index.js", files: ["index.js"] });

const HARNESS = `export const eras = [
  { name: "greet", detect: (entries) => typeof entries["."].greet === "function", bind: (entries) => ({ greet: entries["."].greet, shout: entries["."].shout }) },
  { name: "hello", detect: (entries) => typeof entries["."].hello === "function", bind: (entries) => ({ greet: entries["."].hello, shout: undefined }) }
];

const expect = (wanted) => (output) => {
  if (output !== wanted) throw new Error(\`expected \${wanted}, got \${output}\`);
};

const CROWD = 50000;

const greetCrowd = (api) => {
  const greetings = [];
  for (let index = 0; index < CROWD; index++) greetings.push(api.greet("Ada"));
  return greetings.join("\\n");
};

export default {
  id: "greeting",
  labels: ["text"],
  scenarios: [
    { name: "greet", run: (api) => api.greet("Ada"), check: expect("Hello, Ada") },
    { name: "shout", run: (api) => api.shout("Ada"), check: expect("HELLO, ADA") },
    { name: "crowd", run: greetCrowd, check: (output) => expect("Hello, Ada")(output.split("\\n")[0]) }
  ]
};
`;

/** Each commit's subject and the files it writes. */
export const FIXTURE_COMMITS: { subject: string; files: Record<string, string> }[] = [
  {
    subject: "Add hello",
    files: {
      "package.json": manifest("1.0.0"),
      "index.js": "export const hello = (name) => `Hello, ${name}`;\n",
      "bench/package.json": json({ name: "bench", private: true, type: "module" }),
      "bench/index.js": HARNESS
    }
  },
  { subject: "Note how hello greets", files: { "docs/notes.md": "hello greets by name.\n" } },
  { subject: "Rename hello to greet", files: { "package.json": manifest("2.0.0"), "index.js": "export const greet = (name) => `Hello, ${name}`;\n" } },
  { subject: "Greet less formally", files: { "package.json": manifest("2.1.0"), "index.js": "export const greet = (name) => `Hi, ${name}`;\n" } },
  {
    subject: "Greet formally again, and shout",
    files: {
      "package.json": manifest("2.2.0"),
      "index.js": "export const greet = (name) => `Hello, ${name}`;\nexport const shout = (name) => greet(name).toUpperCase();\n"
    }
  }
];

/** Builds the fixture's history on `branch` in `directory`, giving each commit's SHA by subject. */
export function buildFixture(directory: string, branch = "main"): Map<string, string> {
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.test", "-c", "commit.gpgsign=false", ...args], { cwd: directory, encoding: "utf8" }).trim();
  mkdirSync(directory, { recursive: true });
  git("init", "--quiet", `--initial-branch=${branch}`);
  const shas = new Map<string, string>();
  for (const { subject, files } of FIXTURE_COMMITS) {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
      writeFileSync(path.join(directory, file), content);
    }
    git("add", "--all");
    git("commit", "--quiet", "--message", subject);
    shas.set(subject, git("rev-parse", "HEAD"));
  }
  return shas;
}

if (import.meta.main) {
  const [directory] = process.argv.slice(2);
  if (!directory) throw new Error("give the directory to build the fixture in");
  buildFixture(path.resolve(directory));
}
