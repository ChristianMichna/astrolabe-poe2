import { describe, expect, it } from "vitest";
import type { DataRelease } from "@astrolabe/contracts/catalog";
import type { ArchetypeCandidate } from "@astrolabe/contracts/build";
import type { StageConfig } from "../src/config.js";
import type { PipelineContext } from "../src/pipeline.js";
import {
  gemTask,
  steerTask,
  targetSize,
  type GemSetupSubmission,
} from "../src/stages/s5-target.js";
import { Gem } from "@astrolabe/contracts/catalog";

const release = (over: object = {}) =>
  ({
    id: "poe2-fix+r1",
    maxCharacterLevel: { value: 20, origin: "pob-code" },
    passivePoints: {
      mainTree: { perLevel: 1, fromLevel: 2, origin: "pob-code" },
      weaponSetByAct: {
        acts: [
          { act: 1, areaLevel: 5, points: 1 },
          { act: 2, areaLevel: 10, points: 1 },
        ],
        origin: "pob-code",
      },
    },
    ...over,
  }) as unknown as DataRelease;

describe("targetSize", () => {
  it("adds the level points from fromLevel to the maximum and every weapon set point", () => {
    expect(targetSize(release())).toEqual({ level: 20, passivePoints: 19 + 2 });
  });

  it("names what is missing instead of guessing", () => {
    expect(targetSize(undefined)).toMatch(/release record/);
    expect(targetSize(release({ maxCharacterLevel: undefined }))).toMatch(/maxCharacterLevel/);
    expect(targetSize(release({ passivePoints: undefined }))).toMatch(/passivePoints/);
  });

  it("rejects inconsistent facts", () => {
    expect(
      targetSize(
        release({
          passivePoints: {
            mainTree: { perLevel: 1, fromLevel: 30, origin: "pob-code" },
            weaponSetByAct: { acts: [{ act: 1, areaLevel: 5, points: 1 }], origin: "pob-code" },
          },
        }),
      ),
    ).toMatch(/inconsistent/);
  });
});

describe("steerTask", () => {
  const nodes: Record<string, object> = {
    "n-main": { classStartFor: [] },
    "n-asc": { classStartFor: [], ascendancyId: "a1" },
  };
  const ctx = {
    run: { interventions: [], request: { exclusions: [] } },
    catalog: {
      get: (ref: { id: string }) =>
        nodes[ref.id] === undefined ? undefined : { entity: nodes[ref.id] },
    },
    result: () => undefined,
    latest: () => undefined,
  } as unknown as PipelineContext;
  const spec = steerTask(
    ctx,
    { promptVersion: "t" } as unknown as StageConfig,
    {} as unknown as ArchetypeCandidate,
    { skills: [], rationale: [] } as unknown as GemSetupSubmission,
    ["More life"],
  );
  const body = (over: object) => ({
    requiredNodeIds: [],
    forbiddenNodeIds: [],
    priorityNodeIds: [],
    rationale: [{ reason: [{ type: "text", text: "Because." }] }],
    ...over,
  });

  it("keeps the comments in the task context", () => {
    expect(spec.context).toMatchObject({ playerComments: ["More life"] });
  });

  it("refuses a node that is required and forbidden, and nodes outside the main tree", async () => {
    const conflict = await spec.check?.(
      body({ requiredNodeIds: ["n-main"], forbiddenNodeIds: ["n-main"] }),
      ctx,
    );
    expect(conflict?.map((f) => f.code)).toContain("steer_conflict");
    const ascendancy = await spec.check?.(body({ priorityNodeIds: ["n-asc"] }), ctx);
    expect(ascendancy?.map((f) => f.code)).toEqual(["steer_not_main_tree"]);
    expect(await spec.check?.(body({ requiredNodeIds: ["n-main"] }), ctx)).toEqual([]);
  });
});

describe("gemTask support check", () => {
  const gemEntry = (id: string, name: string) => ({
    kind: "gem" as const,
    id,
    name,
    entity: Gem.parse({
      id,
      name,
      kind: "Support",
      tags: [],
      description: "A fantasy support.",
      levels: [
        {
          level: 1,
          requirements: { level: 0, attributes: { str: 0, dex: 0, int: 0 } },
          stats: {},
          statSetTexts: [],
        },
      ],
    }),
  });
  const main = {
    kind: "gem" as const,
    id: "Main",
    name: "Main",
    entity: { ...gemEntry("Main", "Main").entity, kind: "Skill" },
  };
  const entries = [main, gemEntry("S1", "Fury I"), gemEntry("S2", "Fury II")];
  const results = new Map<string, Record<string, number>>();
  const ctx = {
    run: {
      interventions: [],
      request: { exclusions: [], mode: {}, budget: {}, dataReleaseId: "r", skillIdea: "x" },
    },
    catalog: {
      get: (ref: { id: string }) => entries.find((e) => e.id === ref.id),
      list: () => entries,
    },
    calc: {
      engine: "fake",
      calculate: ({ state, profiles }: { state: never; profiles: string[] }) => {
        const ids: string[] = (
          state as { skills: { supports: { gemId: string }[] }[] }
        ).skills.flatMap((x) => x.supports.map((g) => g.gemId));
        const out: Record<string, unknown> = {};
        for (const p of profiles) {
          const id = `c${String(results.size + 1)}`;
          results.set(id, {
            Dps: 100 + (ids.includes("S1") ? 50 : 0) + (ids.includes("S2") ? 100 : 0),
          });
          out[p] = { status: "ok", calcId: id };
        }
        return Promise.resolve(out);
      },
      getResult: (id: string) => Promise.resolve({ stats: results.get(id) }),
    },
    result: () => undefined,
    latest: () => undefined,
  } as unknown as PipelineContext;
  const s5 = {
    level: 20,
    calcProfiles: ["map"],
    supportCheck: {
      metrics: ["Dps"],
      minRelativeChange: 0.001,
      roles: ["main"],
      tiers: { namePattern: "^(.*\\S)\\s+(?:I|II)$", minRelativeChange: 0.02 },
    },
  } as never;
  const config = { promptVersion: "t", maxGemLevel: 20 } as unknown as StageConfig;
  const submit = (support: string): GemSetupSubmission =>
    ({
      skills: [
        {
          key: "main",
          role: "main",
          gem: { gemId: "Main", level: 1, quality: 0 },
          supports: [{ gemId: support, level: 1, quality: 0 }],
        },
      ],
      rationale: [],
    }) as never;
  const spec = gemTask(
    ctx,
    config,
    s5,
    {} as never,
    { skeleton: { skills: [], items: [], tree: { allocated: [], ascendancy: [] } } } as never,
  );

  it("sends the setup back for a measurably better tier and accepts the better one", async () => {
    const back = await spec.check?.(submit("S1") as never, ctx);
    expect(back?.map((f) => f.code)).toEqual(["support_tier_better"]);
    expect(await spec.check?.(submit("S2") as never, ctx)).toEqual([]);
  });

  it("does not measure tiers without the tier setting", async () => {
    const plain = gemTask(
      ctx,
      config,
      {
        ...(s5 as object),
        supportCheck: { ...(s5 as { supportCheck: object }).supportCheck, tiers: undefined },
      } as never,
      {} as never,
      { skeleton: { skills: [], items: [], tree: { allocated: [], ascendancy: [] } } } as never,
    );
    expect(await plain.check?.(submit("S1") as never, ctx)).toEqual([]);
  });
});
