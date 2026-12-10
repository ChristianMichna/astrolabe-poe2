import { describe, expect, it } from "vitest";
import { TargetBuild } from "@astrolabe/contracts/build";
import { Gem } from "@astrolabe/contracts/catalog";
import type { StageConfig } from "../src/config.js";
import type { PipelineContext } from "../src/pipeline.js";
import { skillStatSets, statSetFindings, statSetOptions } from "../src/stat-sets.js";
import { candidateSkillIds, gemTask } from "../src/stages/s5-target.js";
import {
  StageGemsSubmission,
  stageGemsCheck,
  stageSkillSetups,
  stageGemsTask,
} from "../src/stages/s6-gems.js";
import type { S6Config } from "../src/stages/s6-progression.js";

/** Invented gems; no game data. `sets` are the stat set labels (undefined = unlabelled set). */
const gemEntry = (id: string, kind: string, sets: (string | undefined)[]) => ({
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
      requirements: { level: 0, attributes: {} },
      stats: {},
      statSetTexts: sets.map((label) => ({ ...(label === undefined ? {} : { label }), lines: [] })),
    })),
  }),
});
const entries = [
  gemEntry("Burst", "Skill", ["Hit", "Burst"]),
  gemEntry("Cloud", "Skill", ["Hit", "Cloud", "Explosion"]),
  gemEntry("Single", "Skill", [undefined]),
  gemEntry("Untexted", "Skill", []),
  gemEntry("Sup", "Support", []),
];
const catalog = {
  get: (ref: { id: string }) => entries.find((e) => e.id === ref.id),
  list: () => entries,
};

describe("stat sets from the catalog", () => {
  it("lists a gem's stat sets 1-based with the gem's name for an unlabelled set", () => {
    const gem = (id: string) => Gem.parse(entries.find((e) => e.id === id)?.entity);
    expect(statSetOptions(gem("Cloud"))).toEqual([
      { statSet: 1, label: "Hit" },
      { statSet: 2, label: "Cloud" },
      { statSet: 3, label: "Explosion" },
    ]);
    expect(statSetOptions(gem("Single"))).toEqual([{ statSet: 1, label: "Fixture Single" }]);
    expect(statSetOptions(gem("Untexted"))).toEqual([]);
  });

  it("puts only skills with a choice into the context, each once", () => {
    const listed = skillStatSets(catalog, ["Burst", "Single", "Burst", "Unknown", "Cloud", "Sup"]);
    expect(listed.map((s) => s.gemId)).toEqual(["Burst", "Cloud"]);
    expect(listed[0]?.statSets.map((s) => s.label)).toEqual(["Hit", "Burst"]);
  });

  it("names a stat set the skill lacks and leaves unknown counts to the engine", () => {
    const skills = [
      { gem: { gemId: "Burst", level: 2 }, statSet: 2 },
      { gem: { gemId: "Burst", level: 2 }, statSet: 3 },
      { gem: { gemId: "Single" }, statSet: 2 },
      { gem: { gemId: "Untexted" }, statSet: 4 },
      { gem: { gemId: "Unknown" }, statSet: 9 },
      { gem: { gemId: "Cloud" } },
    ];
    const findings = statSetFindings(catalog, skills, (i) => `/skills/${String(i)}/statSet`);
    expect(findings.map((f) => [f.code, f.path])).toEqual([
      ["stat_set_unknown", "/skills/1/statSet"],
      ["stat_set_unknown", "/skills/2/statSet"],
    ]);
    expect(findings[0]?.message).toMatch(/1 = Hit, 2 = Burst/);
    expect(findings[0]?.entity).toEqual({ kind: "gem", id: "Burst" });
  });
});

describe("S5.gems chooses the stat set", () => {
  const states: { skills: { key: string; statSet?: number }[] }[] = [];
  const ctx = {
    run: {
      interventions: [],
      request: {
        exclusions: [],
        mode: {},
        budget: {},
        dataReleaseId: "r",
        skillIdea: "x",
        mainSkillId: "Burst",
      },
    },
    catalog,
    calc: {
      engine: "fake",
      calculate: ({ state, profiles }: { state: (typeof states)[number]; profiles: string[] }) => {
        states.push(state);
        return Promise.resolve(
          Object.fromEntries(profiles.map((p) => [p, { status: "ok", calcId: "c1" }])),
        );
      },
      getResult: () => Promise.resolve({ stats: { CombinedDPS: 1 } }),
    },
    result: () => undefined,
    latest: () => undefined,
  } as unknown as PipelineContext;
  const s5 = { level: 20, calcProfiles: ["mapping"] } as never;
  const config = { promptVersion: "t", maxGemLevel: 2 } as unknown as StageConfig;
  const chosen = {
    keyEntities: [
      { kind: "gem", id: "Cloud" },
      { kind: "passiveNode", id: "1" },
    ],
  } as never;
  const evaluation = {
    skeleton: {
      skills: [{ key: "s", role: "main", gem: { gemId: "Single" }, supports: [] }],
      items: [],
      tree: { allocated: [], ascendancy: [] },
    },
  } as never;
  const spec = gemTask(ctx, config, s5, chosen, evaluation);
  const answer = (statSet?: number) => ({
    skills: [
      {
        key: "main",
        role: "main",
        gem: { gemId: "Burst", level: 2, quality: 0 },
        supports: [],
        ...(statSet === undefined ? {} : { statSet }),
      },
    ],
    rationale: [{ reason: [{ type: "text", text: "Fixture." }] }],
    requirements: [],
    roleGaps: [],
  });

  it("lists the candidate skills' stat sets in the context", () => {
    expect(candidateSkillIds(ctx, chosen, evaluation)).toEqual(["Burst", "Cloud", "Single"]);
    const context = spec.context as { statSets: { gemId: string; statSets: unknown[] }[] };
    expect(context.statSets.map((s) => [s.gemId, s.statSets.length])).toEqual([
      ["Burst", 2],
      ["Cloud", 3],
    ]);
  });

  it("accepts the chosen set, measures it, and sends back one the skill lacks", async () => {
    states.length = 0;
    expect(spec.schema.safeParse(answer(2)).success).toBe(true);
    expect(await spec.check?.(spec.schema.parse(answer(2)) as never, ctx)).toEqual([]);
    expect(states[0]?.skills[0]?.statSet).toBe(2);
    const back = await spec.check?.(spec.schema.parse(answer(3)) as never, ctx);
    expect(back?.map((f) => [f.code, f.path])).toEqual([["stat_set_unknown", "/skills/0/statSet"]]);
    expect(spec.schema.safeParse(answer(0)).success).toBe(false);
  });

  it("keeps a setup without a stat set as it was", async () => {
    states.length = 0;
    expect(await spec.check?.(spec.schema.parse(answer()) as never, ctx)).toEqual([]);
    expect(states[0]?.skills[0]).not.toHaveProperty("statSet");
  });
});

describe("S6.gems carries the stat set to the campaign bars", () => {
  const ref = (gemId: string) => ({ gemId, level: 2, quality: 0 });
  const target = TargetBuild.parse({
    candidateKey: "c",
    state: {
      classId: "C",
      level: 40,
      tree: { allocated: [], ascendancy: [] },
      items: [],
      skills: [{ key: "m", role: "main", gem: ref("Burst"), supports: [], statSet: 2 }],
    },
    calcs: {},
    rationale: [],
  });
  const s6 = {
    stages: [
      { key: "act-1", label: "Act 1", kind: "campaign", levelRange: [1, 10], passivePoints: 9 },
      { key: "endgame", label: "Endgame", kind: "endgame", levelRange: [11, 40] },
    ],
  } as unknown as S6Config;
  const ctx = {
    run: {
      runId: "r",
      interventions: [],
      request: { exclusions: [], mode: {}, budget: {}, dataReleaseId: "r", skillIdea: "x" },
    },
    catalog,
    latest: () => undefined,
    result: () => undefined,
  } as unknown as PipelineContext;
  const stage = (skills: unknown[]) =>
    StageGemsSubmission.parse({
      stages: [{ key: "act-1", skills, rationale: [{ reason: [{ type: "text", text: "F." }] }] }],
    });

  it("plays a target setup on its target stat set unless the stage names another", () => {
    const submission = stage([
      { key: "m", role: "main", gem: { gemId: "Burst" }, supports: [] },
      { key: "early", role: "secondary", gem: { gemId: "Cloud" }, supports: [], statSet: 3 },
      { key: "other", role: "utility", gem: { gemId: "Single" }, supports: [] },
    ]);
    const [first] = submission.stages;
    if (first === undefined) throw new Error("fixture");
    const setups = stageSkillSetups(first, target, 20);
    expect(setups.map((s) => s.statSet)).toEqual([2, 3, undefined]);
    const own = stage([
      { key: "m", role: "main", gem: { gemId: "Burst" }, supports: [], statSet: 1 },
    ]).stages[0];
    if (own === undefined) throw new Error("fixture");
    expect(stageSkillSetups(own, target, 20)[0]?.statSet).toBe(1);
  });

  it("sends back a stat set the campaign skill lacks and lists the bar's choices", () => {
    const check = stageGemsCheck(
      ctx,
      { supportGemKinds: ["Support"] },
      s6,
      { maxSupports: {} },
      target,
      undefined,
    );
    const bad = stage([
      { key: "m", role: "main", gem: { gemId: "Burst" }, supports: [] },
      { key: "early", role: "secondary", gem: { gemId: "Cloud" }, supports: [], statSet: 4 },
    ]);
    expect(check(bad).map((f) => [f.code, f.path, f.returnTo])).toEqual([
      ["stat_set_unknown", "/stages/0/skills/1/statSet", "S6.gems"],
    ]);
    const spec = stageGemsTask(
      ctx,
      { promptVersion: "t", supportGemKinds: ["Support"] } as unknown as StageConfig,
      s6,
      { maxSupports: {} },
      { keyEntities: [{ kind: "gem", id: "Cloud" }] } as never,
      target,
      undefined,
    );
    const context = spec.context as { statSets: { gemId: string }[] };
    expect(context.statSets.map((s) => s.gemId)).toEqual(["Burst", "Cloud"]);
  });
});
