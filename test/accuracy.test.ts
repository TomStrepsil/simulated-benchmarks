import { interval, verdictOf } from "../scripts/check-accuracy.ts";

const around = (estimate: number, half = 0.01) => ({ estimate, low: estimate - half, high: estimate + half });
const quiet = around(0);

describe("the accuracy evidence's rules", () => {
  it.each([
    ["confirmed", 0.1, around(0.05)],
    ["confirmed", -0.1, around(-0.05)],
    ["opposite", 0.1, around(-0.05)],
    ["not confirmed", 0.1, around(0.005)],
    ["missed", 0.004, around(0.05)],
    ["no change", 0.004, around(0.005)]
  ])("gives %s for %d simulated, timed at $estimate", (verdict, simulated, timed) => {
    expect(verdictOf(simulated, timed, quiet)).toBe(verdict);
  });

  it("doesn't count a timed change the older commit's second copy also shows", () => {
    expect(verdictOf(0.1, around(0.05), around(0.04))).toBe("not confirmed");
  });

  it("gives the mean's 95% confidence interval over 8 jobs, and takes no other number", () => {
    const { estimate, low, high } = interval([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(estimate).toBe(4.5);
    expect(high - low).toBeCloseTo(2 * 2.365 * Math.sqrt(6 / 8), 10);
    expect(() => interval([1, 2])).toThrow("2 jobs, not 8");
  });
});
