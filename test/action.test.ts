import { readFileSync } from "node:fs";
import { parse } from "yaml";

interface Action {
  inputs: Record<string, unknown>;
  runs: { steps: { id?: string; env?: Record<string, string> }[] };
}

const source = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const action: Action = parse(source("action.yml"));
const options = [...source("src/cli.ts").matchAll(/^ {4}"?([\w-]+)"?: (?:text|flag)\("\1"/gm)].map((match) => match[1]);
const ACTION_ONLY = ["deploy"];

describe("the action", () => {
  it("gives the CLI's history step each of its inputs, but those it uses itself", () => {
    const env = action.runs.steps.find(({ id }) => id === "history")!.env!;
    const inputs = Object.keys(action.inputs).filter((name) => !ACTION_ONLY.includes(name));

    expect(inputs.filter((name) => env[`INPUT_${name.toUpperCase().replaceAll("-", "_")}`] !== `\${{ inputs.${name} }}`)).toEqual([]);
  });

  it("has an input for each of the CLI's options but those only run locally", () => {
    expect(options.filter((name) => !(name in action.inputs))).toEqual(["out", "records"]);
  });
});
