import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { GuideView } from "@astrolabe/contracts/guide";
import { publishedGuide } from "../fixtures/guide-fixture";
import { mentionCard } from "./entity-card";
import { EntityMention } from "./EntityMention";
import { ENTITY_CARDS } from "./entity-cards-config";
import { propertyViews, requirementViews, unshownPropertyCount } from "./item-properties";
import { RichTextView } from "./RichTextView";
import { toItemView } from "./gear-item";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/* Fantasy cards; only the shape matters. */
const view = GuideView.parse({
  guide: publishedGuide,
  catalogReleaseId: publishedGuide.metadata.dataReleaseId,
  current: true,
  gear: [],
  names: {
    "gem:Fixture/Gems/Main": "Main Skill",
    "baseItem:Fixture/Bow": "Fixture Bow",
    "passiveNode:fixture-node": "Fixture Notable",
    "mod:fixture-mod": "Fixture mod line",
    "ascendancy:fixture_asc": "Fixture Ascendancy",
    "gem:Fixture/Gems/NoCard": "No Card Gem",
    "gem:Fixture/Gems/Sets": "Set Skill",
  },
  entities: {
    "gem:Fixture/Gems/Sets": {
      kind: "gem",
      name: "Set Skill",
      gemKind: "Fixture",
      tags: [],
      level: 1,
      levelFromGuide: false,
      requirements: { level: 1, attributes: {} },
      description: "Fixture description",
      statSets: [
        { label: "Fixture Set A", lines: ["Fixture set line"] },
        { lines: ["Fixture shared line"] },
        { label: "Fixture Empty", lines: [] },
      ],
      untranslated: 1,
    },
    "gem:Fixture/Gems/Main": {
      kind: "gem",
      name: "Main Skill",
      gemKind: "Fixture",
      tags: ["fixture_tag"],
      level: 7,
      levelFromGuide: true,
      requirements: { level: 12, attributes: { dex: 20, str: 0 } },
      untranslated: 3,
      icon: "assets/items/Fixture_Gem.png",
    },
    "baseItem:Fixture/Bow": {
      kind: "item",
      item: {
        kind: "crafted",
        rarityId: "normal",
        rarityName: "Normal",
        baseName: "Fixture Bow",
        itemClass: "Fixture Class",
        baseProperties: {
          "weapon.PhysicalMin": 3,
          "weapon.PhysicalMax": 9,
          "weapon.CritChanceBase": 5,
          "weapon.AttackRateBase": 1.2,
          "armour.Armour": 0,
          "fixture.unknown": 4,
        },
        baseRequirements: { level: 4, attributes: { dex: 11 } },
        implicits: [],
        explicits: [],
      },
    },
    "passiveNode:fixture-node": {
      kind: "passiveNode",
      name: "Fixture Notable",
      nodeKind: "notable",
      lines: ["Fixture node line"],
    },
    "mod:fixture-mod": {
      kind: "mod",
      lines: ["Fixture mod line"],
      generationType: "prefix",
      tier: 2,
      requiredLevel: 30,
    },
    "ascendancy:fixture_asc": {
      kind: "ascendancy",
      name: "Fixture Ascendancy",
      className: "Fixture Class",
      nodes: [
        { id: "fixture-node", name: "Fixture Notable", nodeKind: "notable" },
        { name: "Fixture Small", nodeKind: "small" },
        { id: "fixture-node-without-card", name: "Fixture Plain Notable", nodeKind: "notable" },
      ],
    },
  },
  results: {},
  unresolved: [],
});

describe("item properties", () => {
  it("shows configured base values in config order and leaves out values the base does not have", () => {
    const card = view.entities["baseItem:Fixture/Bow"];
    if (card?.kind !== "item") throw new Error("fixture");
    expect(propertyViews(card.item.baseProperties)).toEqual([
      { label: "Physical Damage", value: "3–9" },
      { label: "Critical Hit Chance", value: "5%" },
      { label: "Attacks per Second", value: "1.2" },
    ]);
    expect(unshownPropertyCount(card.item.baseProperties)).toBe(1);
    expect(
      propertyViews({ "weapon.FireMin": 0, "weapon.FireMax": 5, "weapon.ColdMin": 0 }),
    ).toEqual([{ label: "Fire Damage", value: "0–5" }]);
    expect(requirementViews(card.item.baseRequirements)).toEqual([
      { label: "Level", value: "4", met: true },
      { label: "Dex", value: "11", met: true },
    ]);
  });

  it("labels base values of an item with modifiers and drops base requirements there", () => {
    const card = view.entities["baseItem:Fixture/Bow"];
    if (card?.kind !== "item") throw new Error("fixture");
    const crafted = toItemView(
      { ...card.item, explicits: [{ modId: "m", text: "Fixture line" }] },
      "x",
      "r",
    );
    expect(crafted.propertiesCaption).toBe("Base values");
    expect(crafted.requirements).toEqual([]);
    expect(toItemView(card.item, "x", "r").propertiesCaption).toBeUndefined();
  });

  it("names the variant of a unique or says that variant lines are left out", () => {
    const card = view.entities["baseItem:Fixture/Bow"];
    if (card?.kind !== "item") throw new Error("fixture");
    expect(toItemView({ ...card.item, variantName: "Old" }, "x", "r").note).toBe(
      "Variant: Old. 1 base value is not shown.",
    );
    expect(
      toItemView({ ...card.item, baseProperties: {}, variantName: "Old" }, "x", "r").note,
    ).toBe("Variant: Old.");
    expect(toItemView({ ...card.item, variantLinesOmitted: true }, "x", "r").note).toMatch(
      /variants/,
    );
  });
});

describe("mention cards", () => {
  it("shows a gem at the guide's level with its requirements and says what has no text", () => {
    const card = mentionCard(view, { kind: "gem", id: "Fixture/Gems/Main" });
    expect(card).toMatchObject({
      kind: "entity",
      entity: {
        tone: "gem",
        title: "Main Skill",
        subtitle: "Level 7 in this guide",
        tags: ["fixture tag"],
        requirements: [
          { label: "Level", value: "12" },
          { label: "Dex", value: "20" },
        ],
        art: "/api/release-assets/assets/items/Fixture_Gem.png",
        artCredit: ENTITY_CARDS.artCredit,
      },
    });
    expect(card?.kind === "entity" && card.entity.note).toMatch(/no texts/);
  });

  it("shows a gem's stat sets as captioned groups and its description", () => {
    const card = mentionCard(view, { kind: "gem", id: "Fixture/Gems/Sets" });
    expect(card).toMatchObject({
      kind: "entity",
      entity: {
        subtitle: "Level 1",
        description: "Fixture description",
        lineGroups: [
          { label: "Fixture Set A", lines: ["Fixture set line"] },
          { lines: ["Fixture shared line"] },
        ],
      },
    });
    expect(card?.kind === "entity" ? card.entity.note : "not an entity").toMatch(
      /Some of the gem's stats/,
    );
  });

  it("says when a passive has no text in the data release", () => {
    const bare = {
      ...view,
      entities: {
        "passiveNode:Fixture/Bare": {
          kind: "passiveNode" as const,
          name: "Bare Node",
          nodeKind: "notable",
          lines: [],
        },
      },
    };
    const card = mentionCard(bare, { kind: "passiveNode", id: "Fixture/Bare" });
    expect(card?.kind === "entity" ? card.entity.note : undefined).toMatch(/no text/);
  });

  it("colours a notable and lists only an ascendancy's configured node kinds", () => {
    expect(mentionCard(view, { kind: "passiveNode", id: "fixture-node" })).toMatchObject({
      entity: { tone: "notable", kicker: ["Passive", "Notable"], lines: ["Fixture node line"] },
    });
    expect(mentionCard(view, { kind: "ascendancy", id: "fixture_asc" })).toMatchObject({
      entity: {
        kicker: ["Ascendancy", "Fixture Class"],
        lines: ["Fixture Notable", "Fixture Plain Notable"],
      },
      // only a node the server sent a card for opens one; the other stays text
      lineRefs: [{ kind: "passiveNode", id: "fixture-node" }, undefined],
    });
  });

  it("shows a modifier with its kind, tier and level", () => {
    expect(mentionCard(view, { kind: "mod", id: "fixture-mod" })).toMatchObject({
      entity: {
        tone: "mod",
        kicker: ["Modifier", "Tier 2"],
        title: "Prefix modifier",
        lines: ["Fixture mod line"],
        requirements: [{ label: "Level", value: "30" }],
      },
    });
  });

  it("has no card where the server sent none", () => {
    expect(mentionCard(view, { kind: "gem", id: "Fixture/Gems/NoCard" })).toBeUndefined();
  });
});

describe("entity mentions in guide text", () => {
  it("opens the item card with the weapon's values when hovering its name in running text", () => {
    vi.useFakeTimers();
    render(
      <p>
        <RichTextView
          view={view}
          text={[
            { type: "text", text: "Use a " },
            { type: "entity", ref: { kind: "baseItem", id: "Fixture/Bow" } },
            { type: "text", text: " early." },
          ]}
        />
      </p>,
    );
    const name = screen.getByText("Fixture Bow");
    fireEvent.pointerOver(name, { pointerType: "mouse" });
    act(() => void vi.runAllTimers());
    const tip = screen.getByRole("tooltip");
    expect(tip.textContent).toContain("Physical Damage");
    expect(tip.textContent).toContain("3–9");
  });

  it("keeps a name without a card plain and an unknown entity marked", () => {
    render(
      <>
        <EntityMention view={view} entity={{ kind: "gem", id: "Fixture/Gems/NoCard" }} />
        <EntityMention view={view} entity={{ kind: "gem", id: "Fixture/Unknown" }} />
      </>,
    );
    expect(screen.getByText("No Card Gem").closest(".ef-hovercard")).toBeNull();
    expect(screen.getByText("Fixture/Unknown").className).toBe("guide-unresolved");
  });

  it("opens a node's card from the pinned card of its ascendancy, keeping both open", () => {
    vi.useFakeTimers();
    render(<EntityMention view={view} entity={{ kind: "ascendancy", id: "fixture_asc" }} />);
    fireEvent.click(screen.getByText("Fixture Ascendancy"));
    act(() => void vi.runAllTimers());
    const asc = screen.getByRole("dialog", { name: "Fixture Ascendancy" });
    const node = within(asc).getByText("Fixture Notable");
    fireEvent.click(node);
    act(() => void vi.runAllTimers());
    expect(screen.getAllByRole("dialog")).toHaveLength(2);
    expect(screen.getByRole("dialog", { name: "Fixture Notable" }).textContent).toContain(
      "Fixture node line",
    );
    const plain = within(asc).getByText("Fixture Plain Notable");
    expect(plain.closest(".ef-hovercard")).toBeNull();
  });

  it("gives no card inside an interactive element such as a question's summary", () => {
    render(
      <RichTextView
        view={view}
        cards={false}
        text={[{ type: "entity", ref: { kind: "baseItem", id: "Fixture/Bow" } }]}
      />,
    );
    expect(screen.getByText("Fixture Bow").closest(".ef-hovercard")).toBeNull();
  });
});
