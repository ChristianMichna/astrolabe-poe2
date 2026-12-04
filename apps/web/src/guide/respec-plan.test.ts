import { describe, expect, it } from "vitest";
import { gainText, pointsOf, respecProgressText, stepTitle } from "./respec-plan";

describe("respec plan wording", () => {
  it("writes a gain with its sign and never rounds a real change to zero", () => {
    expect(gainText(0.042)).toBe("+4.2 %");
    expect(gainText(-0.01)).toBe("−1.0 %");
    expect(gainText(0.0001)).toBe("less than +0.1 %");
    expect(gainText(-0.0001)).toBe("less than −0.1 %");
  });

  it("names a step by what it gives up and takes", () => {
    expect(stepTitle(3, 3)).toBe("Give up 3 passives, take 3");
    expect(stepTitle(0, 1)).toBe("Take 1 passive");
    expect(stepTitle(1, 0)).toBe("Give up 1 passive");
  });

  it("counts the points of the steps", () => {
    const step = (remove: number, add: number) => ({
      remove: Array.from({ length: remove }, (_, i) => `r${String(i)}`),
      add: Array.from({ length: add }, (_, i) => `a${String(i)}`),
    });
    expect(pointsOf({ steps: [step(2, 1), step(1, 3)] } as never)).toEqual({
      refunded: 3,
      spent: 4,
    });
  });

  it("says the phase", () => {
    expect(
      respecProgressText({
        jobId: "respec-1",
        status: "running",
        phase: "plan",
        done: 12,
        total: 12,
      }),
    ).toContain("12 possible steps");
  });
});
