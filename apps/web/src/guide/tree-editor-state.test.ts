import { describe, expect, it } from "vitest";
import { TreeState } from "@astrolabe/contracts/build";
import { passiveIds, sameIds, treeOfIds } from "./tree-editor-state";

// Made-up ids; only the shape matters here.
const known = TreeState.parse({
  allocated: [
    { nodeId: "20", weaponSet: 1 },
    { nodeId: "3", weaponSet: 0, attribute: "dex" },
  ],
  ascendancy: ["900"],
});

describe("tree editor state", () => {
  it("lists main and ascendancy passives", () => {
    expect([...passiveIds(known)].sort()).toEqual(["20", "3", "900"]);
  });

  it("keeps the known choices, sorts by id and splits off the ascendancy", () => {
    const tree = treeOfIds(new Set(["900", "20", "3", "100", "901"]), known, (id) => id >= "900");
    expect(tree).toEqual({
      allocated: [
        { nodeId: "3", weaponSet: 0, attribute: "dex" },
        { nodeId: "20", weaponSet: 1 },
        { nodeId: "100" },
      ],
      ascendancy: ["900", "901"],
    });
  });

  it("compares sets", () => {
    expect(sameIds(new Set(["1", "2"]), new Set(["2", "1"]))).toBe(true);
    expect(sameIds(new Set(["1"]), new Set(["1", "2"]))).toBe(false);
  });
});
