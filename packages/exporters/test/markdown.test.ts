import { describe, expect, it } from "vitest";
import type { PublishedGuide } from "@astrolabe/contracts/guide";
import { guideToMarkdown } from "../src/markdown.js";

const t = (text: string) => [{ type: "text" as const, text }];
const guide = {
  metadata: { revision: 0, dataReleaseId: "poe2-1.0.0+r1", pobVersion: "0.23.1" },
  summary: {
    classId: "c",
    ascendancyId: "a",
    mainSkillId: "g",
    scalingAxes: t("Scales with cold."),
    playstyle: [
      { type: "text", text: "Deals " },
      { type: "calc", ref: { calcId: "x", stat: "CombinedDPS" } },
      { type: "text", text: " with " },
      { type: "entity", ref: { kind: "gem", id: "g" } },
    ],
    strengths: [t("Fast")],
    weaknesses: [t("Fragile")],
  },
  mechanics: { explanation: t("It works."), decisions: [] },
  progression: { stages: [] },
  gear: { tiers: [] },
  crafting: [],
  playstyle: { rotation: t("a"), mapping: t("b"), bossing: t("c"), positioning: t("d") },
  atlas: { strategy: t("e"), avoidMods: [] },
  variants: [],
  faq: [],
  research: [],
} as never as PublishedGuide;

describe("guideToMarkdown", () => {
  it("fills names and numbers from the resolvers", () => {
    const md = guideToMarkdown(guide, {
      entityName: (r) => `Name of ${r.id}`,
      statValue: () => 12345.678,
    });
    expect(md).toContain("# Name of g guide");
    expect(md).toContain("Deals 12,345.68 with Name of g");
  });

  it("writes the chance of the whole plan, and says so for an older guide", () => {
    const m = (value: number) => ({
      status: "ok",
      value,
      source: {
        kind: "gamedata",
        dataReleaseId: "poe2-1.0.0+r1",
        entity: { kind: "mod", id: "M" },
        field: "/w",
      },
    });
    const uncal = { status: "uncalibrated", reason: "x" };
    const plan = {
      slot: "Weapon 1",
      steps: [{ order: 0, goal: t("Add a mod"), successChance: m(1) }],
      expectedTotal: uncal,
    };
    const resolvers = { entityName: () => "n", statValue: () => 1 };
    const withPlan = {
      ...guide,
      crafting: [{ ...plan, successChance: m(0.015), expectedAttempts: m(65) }],
    } as never as PublishedGuide;
    const md = guideToMarkdown(withPlan, resolvers);
    expect(md).toContain("step check passed 100%");
    expect(md).toContain(
      "Chance of the whole plan (derived from the simulation): 1.5%; expected attempts: 65",
    );
    const tiny = {
      ...guide,
      crafting: [{ ...plan, successChance: m(0.00001), expectedAttempts: m(100000) }],
    } as never as PublishedGuide;
    expect(guideToMarkdown(tiny, resolvers)).toContain(": < 0.1%;");
    const older = { ...guide, crafting: [plan] } as never as PublishedGuide;
    expect(guideToMarkdown(older, resolvers)).toContain("not available (older guide)");
  });

  it("fails with every unresolved reference instead of printing gaps", () => {
    expect(() =>
      guideToMarkdown(guide, { entityName: () => undefined, statValue: () => undefined }),
    ).toThrow(/gem:g.*calc:x\/CombinedDPS|calc:x\/CombinedDPS.*gem:g/s);
  });

  it("numbers citations by the order of the guide's research and reports unknown ones", () => {
    const cited = {
      ...guide,
      research: [
        {
          id: "boss-order",
          section: "playstyle",
          topic: "Boss order",
          claim: t("c"),
          source: { url: "https://example.test/", title: "T", retrievedAt: "2026-11-28T00:00:00Z" },
          entities: [],
        },
      ],
      summary: {
        ...guide.summary,
        scalingAxes: [
          { type: "text", text: "Scales." },
          { type: "source", id: "boss-order" },
        ],
      },
    } as never as PublishedGuide;
    const resolvers = { entityName: (r: { id: string }) => r.id, statValue: () => 1 };
    expect(guideToMarkdown(cited, resolvers)).toContain("Scales.[1]");
    const dangling = {
      ...cited,
      research: [],
    } as never as PublishedGuide;
    expect(() => guideToMarkdown(dangling, resolvers)).toThrow(/source:boss-order/);
  });

  it("states per stage whether the tree is respecced", () => {
    const stage = (key: string, respecs: string[], respecCost?: unknown): unknown => ({
      key,
      label: `Stage ${key}`,
      levelRange: [1, 10],
      respecs,
      ...(respecCost === undefined ? {} : { respecCost }),
      tasks: [t("Go")],
      dangers: [],
    });
    const cost = {
      status: "ok",
      value: { amount: 3, currencyItemId: "Orb" },
      source: {
        kind: "market",
        provider: "p",
        league: "l",
        fetchedAt: "2026-11-28T00:00:00Z",
        confidence: "high",
      },
    };
    const withStages = {
      ...guide,
      progression: {
        stages: [
          stage("a", []),
          stage("b", []),
          stage("c", ["n1", "n2"]),
          stage("d", ["n3"], cost),
        ],
      },
    } as never as PublishedGuide;
    const md = guideToMarkdown(withStages, {
      entityName: (r) => `Name of ${r.id}`,
      statValue: () => 1,
    });
    const respecLines = md.split("\n").filter((l) => l.startsWith("**Respec:**"));
    expect(respecLines).toEqual([
      "**Respec:** none.",
      "**Respec:** none, this stage only adds points to the previous tree.",
      "**Respec:** refund 2 points, cost not measured.",
      "**Respec:** refund 1 point, cost 3 Name of Orb.",
    ]);
  });

  it("says in the respec line when the respec check could not be calculated", () => {
    const stage = (key: string, respecSkipped?: string): unknown => ({
      key,
      label: `Stage ${key}`,
      levelRange: [1, 10],
      respecs: [],
      ...(respecSkipped === undefined ? {} : { respecSkipped }),
      tasks: [t("Go")],
      dangers: [],
    });
    const withStages = {
      ...guide,
      progression: {
        stages: [stage("a"), stage("b", "evaluation_budget"), stage("c", "evaluation_failed")],
      },
    } as never as PublishedGuide;
    const md = guideToMarkdown(withStages, {
      entityName: (r) => `Name of ${r.id}`,
      statValue: () => 1,
    });
    expect(md.split("\n").filter((l) => l.startsWith("**Respec:**"))).toEqual([
      "**Respec:** none.",
      "**Respec:** none, this stage only adds points to the previous tree. Respec check could not be calculated for this stage (the evaluation budget ran out).",
      "**Respec:** none, this stage only adds points to the previous tree. Respec check could not be calculated for this stage (Path of Building could not calculate the re-pick).",
    ]);
  });

  it("lists what to improve next per tier, with uncalibrated prices said as such", () => {
    const derived = { kind: "derived", formula: "f", formulaVersion: "1", inputs: [] };
    const uncal = { status: "uncalibrated", reason: "no market price" };
    const slot = {
      slot: "Helmet",
      priority: "core",
      acquisition: "trade",
      target: { kind: "unique", uniqueId: "U1" },
      cost: uncal,
    };
    const withNext = {
      ...guide,
      gear: {
        tiers: [
          {
            budgetTier: "start",
            slots: [slot],
            nextUpgrades: {
              status: "ok",
              calcProfile: "mapping",
              metrics: ["CombinedDPS", "TotalEHP"],
              entries: [
                {
                  slot: "Helmet",
                  candidate: {
                    kind: "item",
                    item: { kind: "unique", uniqueId: "U2" },
                    fromTier: "mid",
                    with: [{ slot: "Off Hand" }],
                  },
                  deltas: {
                    status: "ok",
                    value: { CombinedDPS: 1500, TotalEHP: -20 },
                    source: derived,
                  },
                  unsupportedLines: [],
                  gain: { status: "ok", value: 0.25, source: derived },
                  price: {
                    status: "ok",
                    value: { amount: 400, currencyItemId: "Cur" },
                    source: derived,
                  },
                  gainPerCost: { status: "ok", value: 0.000625, source: derived },
                },
                {
                  slot: "Boots",
                  candidate: {
                    kind: "item",
                    item: { kind: "unique", uniqueId: "U3" },
                    fromTier: "mid",
                    with: [],
                  },
                  deltas: {
                    status: "ok",
                    value: { CombinedDPS: 10, TotalEHP: 0.004 },
                    source: derived,
                  },
                  unsupportedLines: ["Some line"],
                  gain: { status: "ok", value: 0.1, source: derived },
                  price: uncal,
                  gainPerCost: { status: "uncalibrated", reason: "needs a price" },
                },
                {
                  slot: "Belt",
                  candidate: {
                    kind: "item",
                    item: { kind: "unique", uniqueId: "U4" },
                    fromTier: "mid",
                    with: [],
                  },
                  deltas: {
                    status: "ok",
                    value: { CombinedDPS: -3, TotalEHP: 0 },
                    source: derived,
                  },
                  unsupportedLines: [],
                  gain: { status: "ok", value: -0.01, source: derived },
                  notAnUpgrade: true,
                  price: uncal,
                  gainPerCost: { status: "uncalibrated", reason: "not an upgrade" },
                },
                {
                  slot: "Weapon",
                  candidate: { kind: "item", fromTier: "mid", with: [{ slot: "Off Hand" }] },
                  deltas: { status: "uncalibrated", reason: "mid leaves Weapon empty" },
                  unsupportedLines: [],
                  gain: { status: "uncalibrated", reason: "mid leaves Weapon empty" },
                  notAnUpgrade: false,
                  price: uncal,
                  gainPerCost: { status: "uncalibrated", reason: "mid leaves Weapon empty" },
                },
              ],
              notMeasured: 2,
            },
          },
          {
            budgetTier: "mid",
            slots: [slot],
            nextUpgrades: { status: "unavailable", reason: "This is the highest budget tier." },
          },
        ],
      },
    } as never as PublishedGuide;
    const md = guideToMarkdown(withNext, {
      entityName: (r) => `Name of ${r.id}`,
      statValue: () => 1,
    });
    expect(md).toContain("**What to improve next**");
    expect(md).toContain(
      "1. **Helmet**: Name of U2 together with Off Hand left empty (from mid); gain per cost 0.000625; gain 0.25; change CombinedDPS +1,500, TotalEHP -20; cost 400 Name of Cur",
    );
    expect(md).toContain(
      "2. **Boots**: Name of U3 (from mid); gain per cost uncalibrated (needs a price); gain 0.1; change CombinedDPS +10, TotalEHP +0.004; cost uncalibrated (no market price); not calculated by Path of Building: Some line",
    );
    expect(md).toContain(
      "3. **Belt**: Name of U4 (from mid), not an upgrade for this tier; gain per cost uncalibrated (not an upgrade); gain -0.01; change CombinedDPS -3, TotalEHP 0;",
    );
    expect(md).toContain(
      "4. **Weapon**: left empty together with Off Hand left empty (from mid); gain per cost uncalibrated (mid leaves Weapon empty);",
    );
    expect(md).toContain("2 more candidate(s) ranked lower in the screen and were not measured.");
    expect(md).toContain("No list for this tier: This is the highest budget tier.");
    // a guide written before the list existed has no such heading
    expect(guideToMarkdown(guide, { entityName: () => "n", statValue: () => 1 })).not.toContain(
      "improve next",
    );
  });
});
