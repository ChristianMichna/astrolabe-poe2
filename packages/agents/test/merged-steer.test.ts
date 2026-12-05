import { describe, expect, it } from "vitest";
import { mergedSteer } from "../src/pipeline-forge.js";
import type { TreeSteer } from "../src/stages/s5-target.js";

const rationale = [{ reason: [{ type: "text" as const, text: "Fixture." }] }];
const steer = (required: string[], forbidden: string[]) =>
  ({
    requiredNodeIds: required,
    forbiddenNodeIds: forbidden,
    priorityNodeIds: [],
    rationale,
  }) as unknown as TreeSteer;

describe("research node requirements in the tree search", () => {
  it("adds the research nodes to the player's and lets the player win a conflict", () => {
    const out = mergedSteer(
      steer(["A"], ["B"]),
      { required: ["B", "C"], forbidden: ["A", "D"] },
      rationale,
    );
    expect(out).toMatchObject({ requiredNodeIds: ["A", "C"], forbiddenNodeIds: ["B", "D"] });
  });

  it("names a node the research both requires and avoids", () => {
    expect(mergedSteer(undefined, { required: ["A"], forbidden: ["A"] }, rationale)).toContain("A");
  });

  it("names a steer too large for one search instead of throwing", () => {
    const many = Array.from({ length: 40 }, (_, i) => `N${String(i)}`);
    expect(typeof mergedSteer(undefined, { required: many, forbidden: [] }, rationale)).toBe(
      "string",
    );
  });
});
