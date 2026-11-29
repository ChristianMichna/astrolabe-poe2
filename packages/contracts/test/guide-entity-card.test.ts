import { describe, expect, it } from "vitest";
import { GuideEntityCard, GuideItemCard, GuideView } from "../src/guide/index.js";

describe("GuideEntityCard", () => {
  it("accepts one card per entity kind", () => {
    const cards: unknown[] = [
      {
        kind: "item",
        item: {
          kind: "crafted",
          baseName: "Fixture Bow",
          itemClass: "fixture_class",
          baseProperties: { "weapon.PhysicalMin": 3, "weapon.Range": { min: 1, max: 2 } },
          baseRequirements: { level: 4, attributes: { fixture_attribute: 5 } },
          implicits: [],
          explicits: [],
        },
      },
      {
        kind: "gem",
        name: "Fixture Gem",
        gemKind: "fixture_kind",
        tags: ["fixture_tag"],
        level: 3,
        levelFromGuide: true,
        requirements: { attributes: {} },
      },
      { kind: "passiveNode", name: "Fixture Node", nodeKind: "fixture_node", lines: ["Line"] },
      { kind: "mod", lines: ["Line"], generationType: "fixture_generation", requiredLevel: 0 },
      {
        kind: "ascendancy",
        name: "Fixture Ascendancy",
        nodes: [{ name: "Fixture Node", nodeKind: "fixture_node" }],
      },
      { kind: "craftingAction", name: "Fixture Orb", actionKind: "fixture_action" },
      { kind: "characterClass", name: "Fixture Class" },
    ];
    for (const card of cards) expect(GuideEntityCard.safeParse(card).success).toBe(true);
  });

  it("names an ascendancy's nodes by catalog id when the view has their cards", () => {
    const card = {
      kind: "ascendancy",
      name: "Fixture Ascendancy",
      nodes: [
        { id: "fixture-node", name: "Fixture Node", nodeKind: "fixture_node" },
        { name: "Fixture Other", nodeKind: "fixture_node" },
      ],
    };
    expect(GuideEntityCard.safeParse(card).success).toBe(true);
    const empty = { ...card, nodes: [{ id: "", name: "Fixture Node", nodeKind: "fixture_node" }] };
    expect(GuideEntityCard.safeParse(empty).success).toBe(false);
  });

  it("defaults gem stat sets to none and counts nothing untranslated", () => {
    const gem = GuideEntityCard.parse({
      kind: "gem",
      name: "Fixture Gem",
      gemKind: "fixture_kind",
      tags: [],
      level: 1,
      levelFromGuide: false,
      requirements: { attributes: {} },
    });
    expect(gem).toMatchObject({ statSets: [], untranslated: 0 });
  });

  it("rejects an unknown card kind and a gem without a positive level", () => {
    expect(GuideEntityCard.safeParse({ kind: "fixture_unknown", name: "x" }).success).toBe(false);
    expect(
      GuideEntityCard.safeParse({
        kind: "gem",
        name: "x",
        gemKind: "fixture_kind",
        tags: [],
        level: 0,
        levelFromGuide: false,
        requirements: { attributes: {} },
      }).success,
    ).toBe(false);
  });

  it("keeps views of older releases without hover cards valid", () => {
    expect(GuideView.shape.entities.parse(undefined)).toEqual({});
  });

  it("keeps item cards of older views valid without properties or requirements", () => {
    expect(
      GuideItemCard.safeParse({
        kind: "unique",
        name: "Fixture Unique",
        baseName: "Fixture Base",
        itemClass: "fixture_class",
        implicits: [],
        explicits: [],
      }).success,
    ).toBe(true);
  });
});
