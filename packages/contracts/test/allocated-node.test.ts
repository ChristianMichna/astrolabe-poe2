import { describe, expect, it } from "vitest";
import { AllocatedNode, NodeAttribute } from "../src/index.js";

describe("AllocatedNode.attribute (0.45.0)", () => {
  it("stays valid without a choice (stored states from before 0.45.0)", () => {
    const n = AllocatedNode.parse({ nodeId: "fixture_node_1" });
    expect(n.attribute).toBeUndefined();
    expect(n.weaponSet).toBe(0);
  });

  it("takes str, dex and int", () => {
    for (const attribute of NodeAttribute.options) {
      expect(AllocatedNode.parse({ nodeId: "fixture_node_1", attribute }).attribute).toBe(
        attribute,
      );
    }
    expect(NodeAttribute.options).toEqual(["str", "dex", "int"]);
  });

  it("rejects any other attribute", () => {
    expect(AllocatedNode.safeParse({ nodeId: "fixture_node_1", attribute: "luck" }).success).toBe(
      false,
    );
  });
});
