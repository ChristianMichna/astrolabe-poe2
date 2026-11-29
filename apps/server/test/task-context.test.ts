import { describe, expect, it } from "vitest";
import { compactProvenance } from "../src/engine/task-context.js";

describe("compactProvenance", () => {
  it("drops derived inputs but keeps the rest of the source", () => {
    const input = {
      cost: {
        value: 3,
        source: {
          kind: "derived",
          formula: "crafting.expected-cost",
          formulaVersion: "1",
          inputs: [
            { kind: "market", provider: "p", league: "l" },
            { kind: "pob", calcId: "c9", pobVersion: "v", calcProfile: "x" },
          ],
        },
      },
      list: [{ kind: "pob", calcId: "c1" }],
    };
    const out = compactProvenance(input) as typeof input;
    expect(out.cost.source).toEqual({
      kind: "derived",
      formula: "crafting.expected-cost",
      formulaVersion: "1",
      inputs: [{ kind: "pob", calcId: "c9" }],
    });
    expect(out.list).toEqual(input.list);
    expect(input.cost.source.inputs).toHaveLength(2);
  });

  it("leaves unrelated inputs fields alone", () => {
    const input = { inputs: [1, 2], kind: "other" };
    expect(compactProvenance(input)).toEqual(input);
  });
});
