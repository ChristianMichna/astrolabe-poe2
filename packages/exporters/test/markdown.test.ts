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

  it("drops citations from the text and lists the researched pages under Further reading", () => {
    const page = (id: string, url: string, title: string, topic: string): unknown => ({
      id,
      section: "playstyle",
      topic,
      claim: t("c"),
      source: { url, title, retrievedAt: "2026-11-28T00:00:00Z" },
      entities: [],
    });
    const cited = {
      ...guide,
      research: [
        page("boss-order", "https://example.test/a_(b)", "Fixture [page]", "Boss order"),
        page("boss-phases", "https://example.test/a_(b)", "Fixture [page]", "Boss phases"),
      ],
      summary: {
        ...guide.summary,
        scalingAxes: [
          { type: "text", text: "Scales." },
          { type: "source", id: "boss-order" },
          { type: "source", id: "made-up" },
        ],
      },
    } as never as PublishedGuide;
    const resolvers = { entityName: (r: { id: string }) => r.id, statValue: () => 1 };
    const md = guideToMarkdown(cited, resolvers);
    expect(md).toContain("Scales.\n");
    expect(md).not.toMatch(/\[1\]|made-up/);
    expect(md).toContain(
      "## Further reading\n\n- [Fixture \\[page\\]](https://example.test/a_%28b%29): Boss order, Boss phases\n",
    );
    expect(guideToMarkdown(guide, resolvers)).not.toContain("Further reading");
  });

  it("closes up the space a dropped citation leaves before punctuation", () => {
    const old = {
      ...guide,
      summary: {
        ...guide.summary,
        scalingAxes: [
          { type: "text", text: "Reach the fourth act " },
          { type: "source", id: "boss-order" },
          { type: "text", text: "." },
        ],
      },
    } as never as PublishedGuide;
    const md = guideToMarkdown(old, {
      entityName: (r: { id: string }) => r.id,
      statValue: () => 1,
    });
    expect(md).toContain("Reach the fourth act.\n");
  });

  it("keeps a page title or topic from breaking the list", () => {
    const odd = {
      ...guide,
      research: [
        {
          id: "odd-page",
          section: "faq",
          topic: "One `tick and *stars*",
          claim: t("c"),
          source: {
            url: "https://example.test/x",
            title: "A `title`\n\nwith <b>html</b>",
            retrievedAt: "2026-11-28T00:00:00Z",
          },
          entities: [],
        },
      ],
    } as never as PublishedGuide;
    const md = guideToMarkdown(odd, {
      entityName: (r: { id: string }) => r.id,
      statValue: () => 1,
    });
    expect(md).toContain(
      "- [A \\`title\\` with \\<b\\>html\\<\\/b\\>](https://example.test/x): One \\`tick and \\*stars\\*\n",
    );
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
      "**Respec:** refund 2 points.",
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

  describe("declined respec", () => {
    const stage = (key: string, extra: Record<string, unknown> = {}): unknown => ({
      key,
      label: `Stage ${key}`,
      levelRange: [1, 10],
      respecs: [],
      tasks: [t("Go")],
      dangers: [t("Careful")],
      calcs: { boss: { status: "ok", calcId: `calc-${key}` } },
      ...extra,
    });
    const withStages = (...stages: unknown[]): PublishedGuide =>
      ({
        ...guide,
        summary: { ...guide.summary, playstyle: t("P") },
        progression: { stages },
      }) as never as PublishedGuide;
    const okGain = {
      status: "ok",
      value: 0.0125,
      source: {
        kind: "derived",
        formula: "respec.gain",
        formulaVersion: "1",
        inputs: [
          { kind: "pob", calcId: "calc-b", pobVersion: "0.23.1", calcProfile: "boss" },
          { kind: "pob", calcId: "alt-b", pobVersion: "0.23.1", calcProfile: "boss" },
        ],
      },
    };
    const declined = (gain: unknown, refunds = ["n1", "n2"]): Record<string, unknown> => ({
      respecDeclined: {
        reasons: ["gain_below_threshold", "refund_too_large"],
        metric: "CombinedDPS",
        refunds,
        alternative: {
          calcs: {
            boss: { status: "ok", calcId: "alt-b" },
            mapping: { status: "failed", error: { code: "pob", message: "PoB crashed" } },
          },
        },
        gain,
      },
    });
    const values: Record<string, number> = { "calc-b": 1000, "alt-b": 1012.5 };
    const resolvers = {
      entityName: (r: { id: string }) => `Name of ${r.id}`,
      statValue: (r: { calcId: string }) => values[r.calcId],
    };
    const line = (md: string): string | undefined =>
      md.split("\n").find((l) => l.startsWith("Respec considered"));

    it("says why the stage keeps the previous tree, with refunds, both measurements and the derived gain", () => {
      const g = withStages(
        stage("a"),
        stage("b", {
          ...declined(okGain),
          calcs: {
            boss: { status: "ok", calcId: "calc-b" },
            mapping: { status: "ok", calcId: "calc-b" },
          },
        }),
      );
      expect(line(guideToMarkdown(g, resolvers))).toBe(
        "Respec considered but this stage keeps the previous tree: the gain stays below the threshold for this stage; the re-pick would refund more points than allowed. " +
          "The re-pick would have refunded Name of n1, Name of n2. " +
          "CombinedDPS from Path of Building: boss: this stage 1,000, re-pick 1,012.5; mapping: this stage 1,000, re-pick failed (PoB crashed). " +
          "Gain of the re-pick on CombinedDPS: +1.25% (derived, respec.gain 1).",
      );
    });

    it("shows an uncalibrated or failed gain as such", () => {
      const calcs = {
        boss: { status: "ok", calcId: "calc-b" },
        mapping: { status: "ok", calcId: "calc-b" },
      };
      const uncal = withStages(
        stage("a"),
        stage("b", { ...declined({ status: "uncalibrated", reason: "no stage calc" }), calcs }),
      );
      expect(line(guideToMarkdown(uncal, resolvers))).toMatch(
        /Gain of the re-pick on CombinedDPS: uncalibrated \(no stage calc\)\.$/,
      );
      const failed = withStages(
        stage("a"),
        stage("b", {
          ...declined({ status: "failed", error: { code: "x", message: "division by zero" } }),
          calcs,
        }),
      );
      expect(line(guideToMarkdown(failed, resolvers))).toMatch(
        /Gain of the re-pick on CombinedDPS: failed \(division by zero\)\.$/,
      );
    });

    it("names every reason, a failed calculation of the stage and a gain that rounds to zero", () => {
      const g = withStages(
        stage("a"),
        stage("b", {
          respecDeclined: {
            reasons: [
              "gain_below_threshold",
              "score_not_better",
              "adds_floor_violation",
              "refund_too_large",
            ],
            metric: "CombinedDPS",
            refunds: ["n1"],
            alternative: { calcs: { boss: { status: "ok", calcId: "alt-b" } } },
            gain: { ...okGain, value: 0.00004 },
          },
          calcs: {
            boss: { status: "failed", error: { code: "pob", message: "stage calc broke" } },
          },
        }),
      );
      expect(line(guideToMarkdown(g, resolvers))).toBe(
        "Respec considered but this stage keeps the previous tree: the gain stays below the threshold for this stage; " +
          "the re-pick does not improve the overall score; the re-pick misses a minimum the current tree meets; " +
          "the re-pick would refund more points than allowed. The re-pick would have refunded Name of n1. " +
          "CombinedDPS from Path of Building: boss: this stage failed (stage calc broke), re-pick 1,012.5. " +
          "Gain of the re-pick on CombinedDPS: < +0.1% (derived, respec.gain 1).",
      );
      const worse = withStages(
        stage("a"),
        stage("b", {
          ...declined({ ...okGain, value: -0.00004 }),
          calcs: {
            boss: { status: "ok", calcId: "calc-b" },
            mapping: { status: "ok", calcId: "calc-b" },
          },
        }),
      );
      expect(line(guideToMarkdown(worse, resolvers))).toMatch(/CombinedDPS: > -0\.1% \(derived/);
    });

    it("fails the export when the stage lacks a profile the re-pick was measured with", () => {
      // the contract forbids it; the exporter still lists it instead of printing a gap
      const g = withStages(stage("a"), stage("b", declined(okGain)));
      expect(() => guideToMarkdown(g, resolvers)).toThrow(
        /1 reference\(s\) could not be resolved: calcProfile:mapping$/,
      );
    });

    it("fails the export with an unresolved refund node or calculation listed", () => {
      const calcs = {
        boss: { status: "ok", calcId: "calc-b" },
        mapping: { status: "ok", calcId: "calc-b" },
      };
      const g = withStages(stage("a"), stage("b", { ...declined(okGain, ["n1", "gone"]), calcs }));
      expect(() =>
        guideToMarkdown(g, {
          entityName: (r) =>
            r.kind === "passiveNode" && r.id === "gone" ? undefined : `Name of ${r.id}`,
          statValue: resolvers.statValue,
        }),
      ).toThrow(/1 reference\(s\) could not be resolved: passiveNode:gone$/);
      expect(() =>
        guideToMarkdown(g, {
          entityName: resolvers.entityName,
          statValue: (r) => (r.calcId === "alt-b" ? undefined : 1),
        }),
      ).toThrow(/calc:alt-b\/CombinedDPS/);
    });

    it("leaves a guide without the field byte for byte as before", () => {
      const md = guideToMarkdown(
        withStages(
          stage("a"),
          stage("b", { respecSkipped: "evaluation_budget" }),
          stage("c", { respecs: ["n1"] }),
        ),
        { entityName: (r) => `Name of ${r.id}`, statValue: () => 7 },
      );
      expect(md).toBe(
        "# Name of g guide\n\nClass Name of c, Name of a. Revision 0, data release poe2-1.0.0+r1, PoB 0.23.1.\n\n## Summary\n\nP\n\nScales with cold.\n\n### Strengths\n\n- Fast\n\n### Weaknesses\n\n- Fragile\n\n## How it works\n\nIt works.\n\n## Progression\n\n### Stage a (levels 1–10)\n\n**Respec:** none.\n\n- Go\n\n**Dangers**\n\n- Careful\n\n### Stage b (levels 1–10)\n\n**Respec:** none, this stage only adds points to the previous tree. Respec check could not be calculated for this stage (the evaluation budget ran out).\n\n- Go\n\n**Dangers**\n\n- Careful\n\n### Stage c (levels 1–10)\n\n**Respec:** refund 1 point.\n\n- Go\n\n**Dangers**\n\n- Careful\n\n## Gear\n\n## Playstyle\n\na\n\nb\n\nc\n\nd\n\n## Atlas\n\ne\n",
      );
    });
  });
});
