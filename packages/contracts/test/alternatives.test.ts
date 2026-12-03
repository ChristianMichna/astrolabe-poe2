import { describe, expect, it } from "vitest";
import {
  Alternative,
  AlternativesLookupInput,
  AlternativesLookupOutput,
  AlternativesTools,
} from "../src/index.js";

// Fantasy names only: these tests check shapes, not game facts.
describe("alternatives.lookup contract", () => {
  it("applies defaults to a minimal input", () => {
    const input = AlternativesLookupInput.parse({
      refs: [{ kind: "uniqueItem", id: "Example Unique" }],
    });
    expect(input).toMatchObject({ crossKind: false, otherBases: true, limit: 10, offset: 0 });
  });

  it("refuses kinds without alternatives, empty and oversized ref lists", () => {
    expect(
      AlternativesLookupInput.safeParse({ refs: [{ kind: "passiveNode", id: "x" }] }).success,
    ).toBe(false);
    expect(AlternativesLookupInput.safeParse({ refs: [] }).success).toBe(false);
    const many = Array.from({ length: 11 }, (_, i) => ({ kind: "gem", id: `g${String(i)}` }));
    expect(AlternativesLookupInput.safeParse({ refs: many }).success).toBe(false);
  });

  it("refuses a limit above the maximum", () => {
    const refs = [{ kind: "gem", id: "g" }];
    expect(AlternativesLookupInput.safeParse({ refs, limit: 31 }).success).toBe(false);
  });

  it("needs evidence for every alternative and a score in 0..1", () => {
    const ref = { kind: "gem", id: "Example Gem" };
    expect(Alternative.safeParse({ ref, name: "Example", score: 0.5, reasons: [] }).success).toBe(
      false,
    );
    expect(
      Alternative.safeParse({
        ref,
        name: "Example",
        score: 1.2,
        reasons: [{ type: "sameKind", kind: "example_kind" }],
      }).success,
    ).toBe(false);
    expect(
      Alternative.safeParse({
        ref,
        name: "Example",
        score: 0.4,
        reasons: [
          { type: "sharedTags", tags: ["example_tag"] },
          { type: "levelGap", delta: -3 },
        ],
      }).success,
    ).toBe(true);
  });

  it("states whether the mechanics index was used", () => {
    const base = { dataReleaseId: "poe2-0.1+r1", results: [] };
    expect(AlternativesLookupOutput.safeParse({ ...base, mechanics: "used" }).success).toBe(true);
    expect(AlternativesLookupOutput.safeParse(base).success).toBe(false);
  });

  it("is exposed as a tool with description, input and output", () => {
    expect(AlternativesTools["alternatives.lookup"].description).toMatch(/alternatives/i);
  });
});
