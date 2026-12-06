import { describe, expect, it } from "vitest";
import { Gem } from "@astrolabe/contracts/catalog";
import type { RichText } from "@astrolabe/contracts/build";
import { TargetBuild } from "@astrolabe/contracts/build";
import type { PipelineContext } from "../src/pipeline.js";
import type { CatalogPort } from "../src/ports.js";
import type { PlanResearch } from "../src/stages/s5-research.js";
import {
  campaignStages,
  StageGemsSubmission,
  stageGemsCheck,
  stageSkillSetups,
  supportCapProblem,
  supportTierLevels,
} from "../src/stages/s6-gems.js";
import type { S6Config } from "../src/stages/s6-progression.js";

/** Invented gems; no game data. `from` is the character level the lowest gem level needs. */
const gem = (id: string, kind: string, from = 0) => ({
  kind: "gem" as const,
  id,
  name: `Fixture ${id}`,
  entity: Gem.parse({
    id,
    name: `Fixture ${id}`,
    kind,
    tags: [],
    levels: [1, 2].map((level) => ({
      level,
      requirements: { level: from + level - 1, attributes: {} },
      stats: {},
      statSetTexts: [],
    })),
  }),
});
const entries = [
  gem("Main", "Skill"),
  gem("Late", "Skill", 30),
  gem("Leveler", "Skill"),
  gem("Mover", "Skill"),
  gem("SupA", "Support"),
  gem("SupB", "Support"),
  gem("SupC", "Support"),
];
const ctx = {
  run: {
    runId: "r",
    interventions: [],
    request: { exclusions: [], mode: {}, budget: {}, dataReleaseId: "r", skillIdea: "x" },
  },
  catalog: { get: (ref: { id: string }) => entries.find((e) => e.id === ref.id) },
  latest: () => undefined,
  result: () => undefined,
} as unknown as PipelineContext;

const s6 = {
  stages: [
    { key: "act-1", label: "Act 1", kind: "campaign", levelRange: [1, 10], passivePoints: 9 },
    { key: "act-2", label: "Act 2", kind: "campaign", levelRange: [11, 20], passivePoints: 19 },
    { key: "endgame", label: "Endgame", kind: "endgame", levelRange: [21, 40], passivePoints: 39 },
  ],
} as unknown as S6Config;
const gemsConfig = { maxSupports: { "act-1": 1 } };
const ref = (gemId: string, level = 2) => ({ gemId, level, quality: 0 });
const target = TargetBuild.parse({
  candidateKey: "c",
  state: {
    classId: "C",
    level: 40,
    tree: { allocated: [], ascendancy: [] },
    items: [],
    skills: [
      { key: "m", role: "main", gem: ref("Main"), supports: [ref("SupA"), ref("SupB", 1)] },
      { key: "mv", role: "movement", gem: ref("Mover"), supports: [] },
      { key: "late", role: "secondary", gem: ref("Late"), supports: [] },
    ],
  },
  calcs: {},
  rationale: [],
});
const text = (t: string): RichText => [{ type: "text", text: t }];
const why = [{ reason: text("Fixture reason.") }];
const setup = (key: string, role: string, gemId: string, supports: string[] = []) => ({
  key,
  role,
  gem: { gemId },
  supports: supports.map((gemId) => ({ gemId })),
});
const submission = (act1: object[], act2: object[], requirements: object[] = []) =>
  StageGemsSubmission.parse({
    stages: [
      { key: "act-1", skills: act1, rationale: why },
      { key: "act-2", skills: act2, rationale: why },
    ],
    requirements,
  });
const check = (research?: PlanResearch) =>
  stageGemsCheck(ctx, { supportGemKinds: ["Support"] }, s6, gemsConfig, target, research);
const codes = (s: StageGemsSubmission, research?: PlanResearch) =>
  check(research)(s).map((f) => f.code);

const good = submission(
  [setup("m", "main", "Main", ["SupA"]), setup("lv", "secondary", "Leveler")],
  [setup("m", "main", "Main", ["SupA", "SupB"]), setup("mv", "movement", "Mover")],
);

describe("S6.gems stage bars", () => {
  it("names a support cap for a stage the table does not have", () => {
    expect(supportCapProblem(s6, gemsConfig)).toBeUndefined();
    expect(supportCapProblem(s6, { maxSupports: { "act-9": 2 } })).toContain("act-9");
  });

  it("plans only the campaign stages", () => {
    expect(campaignStages(s6).map((s) => s.key)).toEqual(["act-1", "act-2"]);
  });

  it("accepts a bar that grows act by act and retires a campaign-only skill", () => {
    expect(codes(good)).toEqual([]);
  });

  it("wants the campaign stages in order", () => {
    const swapped = StageGemsSubmission.parse({ ...good, stages: [...good.stages].reverse() });
    expect(codes(swapped)).toEqual(["stage_keys"]);
  });

  it("caps the supports of a stage from the config", () => {
    const s = submission(
      good.stages[0]?.skills.map((k) => ({
        ...k,
        supports: [{ gemId: "SupA" }, { gemId: "SupB" }],
      })) ?? [],
      good.stages[1]?.skills ?? [],
    );
    expect(codes(s)).toContain("too_many_supports");
  });

  it("names a gem no level of which fits the stage's character level", () => {
    const s = submission(
      [setup("m", "main", "Main"), setup("late", "secondary", "Late")],
      good.stages[1]?.skills ?? [],
    );
    expect(codes(s)).toEqual(expect.arrayContaining(["gem_not_usable_yet", "skill_lost"]));
  });

  it("keeps a target setup on the bar with its supports once it is there", () => {
    const s = submission(
      [setup("m", "main", "Main", ["SupA"]), setup("mv", "movement", "Mover")],
      [setup("m", "main", "Main", ["SupA"])],
    );
    expect(codes(s)).toEqual(["skill_lost"]);
    const fewer = submission(
      [setup("m", "main", "Main", ["SupA"])],
      [setup("m", "main", "Main", [])],
    );
    expect(codes(fewer)).toEqual(["supports_lost"]);
  });

  it("wants the target main skill as main once usable and its own key for another gem", () => {
    const s = submission([setup("m", "main", "Leveler")], good.stages[1]?.skills ?? []);
    expect(codes(s)).toEqual(expect.arrayContaining(["main_skill_not_target", "target_key_gem"]));
  });

  it("tells skills and supports apart", () => {
    const s = submission(
      [setup("m", "main", "Main", ["Mover"]), setup("x", "secondary", "SupC")],
      good.stages[1]?.skills ?? [],
    );
    expect(codes(s)).toEqual(expect.arrayContaining(["skill_as_support", "support_as_skill"]));
  });

  it("answers levelingSkill requirements and checks that a met one is played", () => {
    const research = {
      webAccess: true,
      findings: [],
      requirements: [
        {
          id: "early-leveler",
          kind: "levelingSkill",
          subject: { kind: "gem", id: "Leveler" },
          findingIds: [],
          reason: text("Fixture."),
        },
      ],
    } as unknown as PlanResearch;
    expect(codes(good, research)).toEqual(["requirement_unanswered"]);
    const met = [{ id: "early-leveler", status: "met", reason: text("Played in act one.") }];
    expect(
      codes(submission(good.stages[0]?.skills ?? [], good.stages[1]?.skills ?? [], met), research),
    ).toEqual([]);
    const without = submission(
      [setup("m", "main", "Main", ["SupA"])],
      good.stages[1]?.skills ?? [],
      met,
    );
    expect(codes(without, research)).toEqual(["requirement_not_met"]);
  });

  it("caps a target gem at its target level and any other gem at the maximum", () => {
    const stage = good.stages[1];
    if (stage === undefined) throw new Error("fixture");
    const skills = stageSkillSetups(stage, target, 20);
    expect(skills[0]?.supports.map((g) => g.level)).toEqual([2, 1]);
    expect(skills[1]?.gem.level).toBe(2);
    const leveler = good.stages[0];
    if (leveler === undefined) throw new Error("fixture");
    expect(stageSkillSetups(leveler, target, 20)[1]?.gem.level).toBe(20);
  });
});

describe("S6.gems support tiers", () => {
  /** Invented tiered supports and uncut bases; no game data. */
  const tiered = (id: string, gemTier?: number) => ({
    kind: "gem" as const,
    id,
    name: `Fixture ${id}`,
    entity: Gem.parse({
      id,
      name: `Fixture ${id}`,
      kind: "Support",
      tags: [],
      levels: [{ level: 1, requirements: { attributes: {} }, stats: {}, statSetTexts: [] }],
      ...(gemTier === undefined ? {} : { gemTier }),
    }),
  });
  const base = (id: string, itemClass: string, dropLevel?: number) => ({
    kind: "baseItem" as const,
    id,
    name: `Fixture ${id}`,
    entity: {
      id,
      name: `Fixture ${id}`,
      itemClass,
      tags: [],
      requirements: { attributes: {} },
      implicitModIds: [],
      properties: {},
      ...(dropLevel === undefined ? {} : { dropLevel }),
    },
  });
  const bases = [
    base("Uncut2", "FixtureUncut", 15),
    base("Uncut1", "FixtureUncut", 1),
    base("Other", "FixtureOther", 5),
  ];
  const tieredSkill = {
    kind: "gem" as const,
    id: "TierSkill",
    name: "Fixture TierSkill",
    entity: Gem.parse({
      id: "TierSkill",
      name: "Fixture TierSkill",
      kind: "Skill",
      tags: [],
      gemTier: 2,
      levels: [0, 15].map((need, i) => ({
        level: i + 1,
        requirements: { level: need, attributes: {} },
        stats: {},
        statSetTexts: [],
      })),
    }),
  };
  const tierEntries = [
    ...entries,
    tiered("Low", 1),
    tiered("High", 2),
    tiered("Odd", 3),
    tieredSkill,
  ];
  const catalog = {
    get: (ref: { id: string }) => tierEntries.find((e) => e.id === ref.id),
    list: (kind: string) => (kind === "baseItem" ? bases : []),
  };
  const tierCtx = { ...ctx, catalog } as unknown as PipelineContext;
  const tierConfig = {
    ...gemsConfig,
    tiers: { supportBaseItemClass: "FixtureUncut", skillGemsFromTierLevel: true },
  };
  const tierCheck = (levels?: readonly number[]) =>
    stageGemsCheck(
      tierCtx,
      { supportGemKinds: ["Support"] },
      s6,
      { ...tierConfig, maxSupports: { "act-1": 2 } },
      target,
      undefined,
      levels,
    );

  it("reads each tier's level from the drop level of its uncut base", () => {
    const kinds = ["Support"];
    const gemsOf = (tiers: number[]) => tiers.map((t, i) => tiered(`T${String(i)}`, t));
    const catalogWith = (gemList: object[], baseList: object[]) =>
      ({
        list: (kind: string) => (kind === "baseItem" ? baseList : kind === "gem" ? gemList : []),
      }) as unknown as Pick<CatalogPort, "list">;
    const two = catalogWith(gemsOf([1, 2]), bases);
    expect(supportTierLevels(two, tierConfig, kinds)).toEqual([1, 15]);
    expect(supportTierLevels(two, gemsConfig, kinds)).toBeUndefined();
    // No support of the catalog has a tier (an older release): nothing to check, nothing blocks.
    expect(supportTierLevels(catalogWith([], []), tierConfig, kinds)).toBeUndefined();
    const none = { ...tierConfig, tiers: { ...tierConfig.tiers, supportBaseItemClass: "None" } };
    expect(supportTierLevels(two, none, kinds)).toContain("None");
    const noDrop = catalogWith(gemsOf([1]), [base("Uncut9", "FixtureUncut")]);
    expect(supportTierLevels(noDrop, tierConfig, kinds)).toContain("Uncut9");
    const same = catalogWith(gemsOf([1]), [...bases, base("Uncut3", "FixtureUncut", 15)]);
    expect(supportTierLevels(same, tierConfig, kinds)).toContain("share a drop level");
    // A tier above the number of bases would shift silently; it blocks instead.
    expect(supportTierLevels(catalogWith(gemsOf([3]), bases), tierConfig, kinds)).toContain(
      "tier 3",
    );
  });

  it("sends back a support whose tier drops only after the stage", () => {
    const answer = submission(
      [setup("m", "main", "Main", ["SupA", "High"])],
      [setup("m", "main", "Main", ["SupA", "High"])],
    );
    const found = tierCheck([1, 15])(answer).filter((f) => f.code.startsWith("support_tier"));
    expect(found.map((f) => [f.code, f.path])).toEqual([
      ["support_tier_unavailable", "/stages/0/skills/0/supports/1/gemId"],
    ]);
    expect(found[0]?.message).toContain("15");
  });

  it("accepts a lower tier early and names a tier the catalog has no base for", () => {
    const answer = submission(
      [setup("m", "main", "Main", ["SupA", "Low"])],
      [setup("m", "main", "Main", ["SupA", "Odd"])],
    );
    const found = tierCheck([1, 15])(answer).filter((f) => f.code.startsWith("support_tier"));
    expect(found.map((f) => [f.code, f.path])).toEqual([
      ["support_tier_unknown", "/stages/1/skills/0/supports/1/gemId"],
    ]);
  });

  it("leaves tiers unchecked without tier levels", () => {
    const answer = submission(
      [setup("m", "main", "Main", ["SupA", "High"])],
      [setup("m", "main", "Main", ["SupA", "High"])],
    );
    expect(tierCheck()(answer).filter((f) => f.code.startsWith("support_tier"))).toEqual([]);
  });

  it("waits with a tiered skill gem until its tier's gem level fits", () => {
    const answer = submission(
      [setup("m", "main", "Main"), setup("ts", "secondary", "TierSkill")],
      [setup("m", "main", "Main"), setup("ts", "secondary", "TierSkill")],
    );
    const found = tierCheck([1, 15])(answer).filter((f) => f.code === "skill_tier_unavailable");
    expect(found.map((f) => f.path)).toEqual(["/stages/0/skills/1/gem/gemId"]);
  });

  it("does not want a tiered target main skill before its tier level fits", () => {
    const tieredTarget = TargetBuild.parse({
      ...target,
      state: {
        ...target.state,
        skills: [{ key: "m", role: "main", gem: ref("TierSkill"), supports: [] }],
      },
    });
    const answer = submission([setup("lv", "main", "Leveler")], [setup("m", "main", "TierSkill")]);
    const found = stageGemsCheck(
      tierCtx,
      { supportGemKinds: ["Support"] },
      s6,
      tierConfig,
      tieredTarget,
      undefined,
      [1, 15],
    )(answer).map((f) => f.code);
    expect(found).not.toContain("main_skill_not_target");
    expect(found).not.toContain("skill_tier_unavailable");
  });

  it("checks support tiers only on supports", () => {
    const answer = submission(
      [setup("m", "main", "Main", ["TierSkill"])],
      [setup("m", "main", "Main", ["SupA"])],
    );
    const found = tierCheck([1])(answer).map((f) => f.code);
    expect(found).toContain("skill_as_support");
    expect(found).not.toContain("support_tier_unknown");
  });
});
