import { isUnsupported, Unsupported } from "./contract.ts";

describe("isUnsupported", () => {
  it("recognises an Unsupported thrown by any copy of the package, by its brand rather than its class", () => {
    const fromAnotherCopy = Object.assign(new Error("no web adapter"), { [Symbol.for("simulated-benchmarks.unsupported")]: true });

    expect(isUnsupported(new Unsupported())).toBe(true);
    expect(isUnsupported(fromAnotherCopy)).toBe(true);
  });

  it("doesn't take another error, or a thrown value that isn't an object, for one", () => {
    expect(isUnsupported(new Error("wrong output"))).toBe(false);
    expect(isUnsupported("unsupported")).toBe(false);
  });
});
