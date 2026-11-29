import { describe, expect, it } from "vitest";
import { BuildState, type TargetBuild } from "@astrolabe/contracts/build";
import type { JsonValue } from "@astrolabe/contracts/common";
import { SynergyCandidate, type SynergyMeasurement } from "@astrolabe/contracts/synergy";
import type { PipelineContext, PlanStep } from "../src/pipeline.js";
import type { CalcPort, CatalogEntry, SynergyPort } from "../src/ports.js";
import {
  S7_SYNERGY_KEY,
  SynergyScan,
  synergyContext,
  synergyJob,
  synergyStepOf,
} from "../src/stages/s7-synergy.js";
import { gearTask } from "../src/stages/s7-gear.js";
import type { StageConfig } from "../src/config.js";
import type { S7Config } from "../src/stages/s7-gear.js";

// Fantasy entities and numbers: the test checks the wiring of the S7 synergy scan, not game facts.
const entities: Record<string, unknown> = {
  "uniqueItem:Glass Idol, Plain Ring": { baseItemId: "Plain Ring" },
  "uniqueItem:Mirror Coat, Plain Vest": { baseItemId: "Plain Vest" },
  "baseItem:Plain Ring": { itemClass: "Ring" },
  "baseItem:Plain Vest": { itemClass: "Body Armour" },
};
const catalog = {
  dataReleaseId: "poe2-0.1+r1",
  release: { pobVersion: "0.1.0" },
  get: (ref: { kind: string; id: string }): CatalogEntry | undefined => {
    const entity = entities[`${ref.kind}:${ref.id}`];
    return entity === undefined
      ? undefined
      : { kind: ref.kind as CatalogEntry["kind"], id: ref.id, entity };
  },
};
const s7 = {
  slots: [
    { id: "Ring 1", classes: ["Ring"] },
    { id: "Body Armour", classes: ["Body Armour"] },
  ],
} as unknown as S7Config;
const target = {
  state: BuildState.parse({
    classId: "Wanderer",
    level: 90,
    tree: { allocated: [] },
    skills: [],
    items: [],
  }),
} as unknown as TargetBuild;

/** Power 100; ring alone -20, coat alone +5, both +60. Reads the stat it is asked for. */
function fakeCalc(engine: CalcPort["engine"] = "fake"): CalcPort {
  const results = new Map<string, number>();
  let calls = 0;
  return {
    engine,
    calculate: ({ state, profiles }) => {
      calls++;
      const has = (id: string) =>
        state.items.some((i) => i.item.kind === "unique" && i.item.uniqueId === id);
      const ring = has("Glass Idol, Plain Ring");
      const coat = has("Mirror Coat, Plain Vest");
      const value = 100 + (ring && coat ? 60 : ring ? -20 : coat ? 5 : 0);
      const calcId = `calc-${String(calls)}`;
      results.set(calcId, value);
      return Promise.resolve({ [profiles[0] ?? ""]: { status: "ok", calcId } }) as never;
    },
    getResult: (calcId) => {
      const value = results.get(calcId);
      return Promise.resolve(
        value === undefined ? undefined : { calcId, stats: { MinionPower: value } },
      ) as never;
    },
  };
}

const candidate = (id: string) =>
  SynergyCandidate.parse({
    id,
    relation: "exploitsDrawback",
    keys: ["mod:GlowResist"],
    members: [
      { ref: { kind: "uniqueItem", id: "Glass Idol, Plain Ring" }, role: "provider", lines: [0] },
      { ref: { kind: "uniqueItem", id: "Mirror Coat, Plain Vest" }, role: "consumer", lines: [0] },
    ],
    pobSupport: "full",
    confidence: "high",
    origin: "mechanics",
  });

function port(
  candidates: Awaited<ReturnType<SynergyPort["candidates"]>> | Error,
  maxCandidates = 25,
): SynergyPort & { recorded: { runId: string; measurements: SynergyMeasurement[] }[] } {
  const recorded: { runId: string; measurements: SynergyMeasurement[] }[] = [];
  return {
    recorded,
    discovery: {
      config: {
        revision: "1",
        objectives: [{ profile: "mapping", stat: "Power" }],
        minShare: 0.02,
        maxCandidates,
        concurrency: 2,
      } as never,
      configPath: "config/synergy/discovery.json",
    },
    candidates: () =>
      candidates instanceof Error ? Promise.reject(candidates) : Promise.resolve(candidates),
    record: (runId, measurements) => {
      recorded.push({ runId, measurements: [...measurements] });
      return Promise.resolve();
    },
  };
}

const ctxOf = (over: { synergy?: SynergyPort; calc?: CalcPort; release?: unknown } = {}) =>
  ({
    run: { runId: "run-1", request: {}, interventions: [] },
    catalog: { ...catalog, ...("release" in over ? { release: over.release } : {}) },
    calc: over.calc ?? fakeCalc(),
    ...(over.synergy === undefined ? {} : { synergy: over.synergy }),
    result: () => undefined,
    latest: () => undefined,
  }) as unknown as PipelineContext;

const minionStat = (stat: string) => (stat === "Power" ? "MinionPower" : stat);

async function runJob(ctx: PipelineContext): Promise<SynergyScan> {
  const step: PlanStep = synergyJob(s7, target, minionStat);
  if (step.kind !== "job") throw new Error("expected a job");
  expect(step.key).toBe(S7_SYNERGY_KEY);
  return SynergyScan.parse(await step.run(ctx));
}

describe("S7 synergy scan", () => {
  it("measures the candidates, records them under the run and lists the synergies", async () => {
    const p = port({ status: "ok", candidates: [candidate("syn_00000000000000aa")] });
    const scan = await runJob(ctxOf({ synergy: p }));
    expect(scan).toEqual({
      status: "measured",
      dataReleaseId: "poe2-0.1+r1",
      synergies: [
        {
          candidateId: "syn_00000000000000aa",
          relation: "exploitsDrawback",
          members: [
            { kind: "uniqueItem", id: "Glass Idol, Plain Ring" },
            { kind: "uniqueItem", id: "Mirror Coat, Plain Vest" },
          ],
          profiles: ["mapping"],
        },
      ],
      verdicts: [
        { candidateId: "syn_00000000000000aa", calcProfile: "mapping", verdict: "synergy" },
      ],
      notMeasured: [],
    });
    expect(p.recorded).toHaveLength(1);
    expect(p.recorded[0]?.runId).toBe("run-1");
    // the build's own stat name (a minion build) is what was measured
    expect(p.recorded[0]?.measurements[0]?.objective).toBe("MinionPower");
  });

  it("names the candidates beyond the limit instead of dropping them", async () => {
    const p = port(
      {
        status: "ok",
        candidates: [candidate("syn_00000000000000aa"), candidate("syn_00000000000000bb")],
      },
      1,
    );
    const scan = await runJob(ctxOf({ synergy: p }));
    expect(scan.status === "measured" && scan.notMeasured).toEqual(["syn_00000000000000bb"]);
  });

  it("says why nothing was measured without a library, an engine or a PoB version", async () => {
    const ok = port({ status: "ok", candidates: [] });
    expect((await runJob(ctxOf())).status).toBe("unavailable");
    expect((await runJob(ctxOf({ synergy: ok, calc: fakeCalc("none") }))).status).toBe(
      "unavailable",
    );
    expect((await runJob(ctxOf({ synergy: ok, release: undefined }))).status).toBe("unavailable");
    const missing = port({ status: "unavailable", reason: "no mechanics index" });
    expect(await runJob(ctxOf({ synergy: missing }))).toEqual({
      status: "unavailable",
      reason: "no mechanics index",
    });
    expect(ok.recorded).toEqual([]);
  });

  it("records a broken library as failed, not as no synergies", async () => {
    const broken = port(new Error("candidates do not match the contract"));
    expect(await runJob(ctxOf({ synergy: broken }))).toEqual({
      status: "failed",
      error: {
        code: "synergy_candidates_failed",
        stage: "candidates",
        message: "candidates do not match the contract",
      },
    });
    expect(broken.recorded).toEqual([]);
  });
});

describe("synergy context of a gear task", () => {
  it("passes the measured synergies and every other state with its reason", async () => {
    expect(synergyContext(undefined)).toMatchObject({ status: "notMeasured" });
    const p = port({ status: "ok", candidates: [candidate("syn_00000000000000aa")] });
    const scan = (await runJob(ctxOf({ synergy: p }))) as unknown as JsonValue;
    expect(synergyContext(scan)).toMatchObject({
      status: "measured",
      synergies: [{ candidateId: "syn_00000000000000aa", profiles: ["mapping"] }],
      notMeasuredCount: 0,
    });
    expect(synergyContext({ status: "unavailable", reason: "r" })).toEqual({
      status: "unavailable",
      note: "r",
    });
    expect(
      synergyContext({ status: "failed", error: { code: "c", stage: "record", message: "m" } }),
    ).toEqual({
      status: "failed",
      note: "m",
    });
  });

  it("fails on an unreadable stored scan", () => {
    expect(() => synergyContext({ status: "measured" })).toThrow(/unreadable/);
  });
});

describe("planning the scan", () => {
  const tiers = [{ id: "low" }, { id: "high" }];
  const ctxWith = (results: Record<string, unknown>) =>
    ({ ...ctxOf(), result: (key: string) => results[key] }) as unknown as PipelineContext;

  it("comes once, before the first gear task", () => {
    expect(synergyStepOf(ctxWith({}), s7, tiers, target, minionStat)).toMatchObject({
      kind: "job",
      key: S7_SYNERGY_KEY,
    });
    const scanned = { [S7_SYNERGY_KEY]: { status: "unavailable", reason: "r" } };
    expect(synergyStepOf(ctxWith(scanned), s7, tiers, target, minionStat)).toBeUndefined();
  });

  it("leaves a run whose first tier was chosen before the step existed alone", () => {
    const old = { "S7.gear-low": { slots: [] } };
    expect(synergyStepOf(ctxWith(old), s7, tiers, target, minionStat)).toBeUndefined();
    expect(synergyStepOf(ctxWith({}), s7, [], target, minionStat)).toBeUndefined();
  });

  it("measures with the build's own stat through the planned job", async () => {
    const p = port({ status: "ok", candidates: [candidate("syn_00000000000000aa")] });
    const step = synergyStepOf(ctxWith({}), s7, tiers, target, minionStat);
    if (step?.kind !== "job") throw new Error("expected the scan job");
    await step.run(ctxOf({ synergy: p }));
    expect(p.recorded[0]?.measurements[0]?.objective).toBe("MinionPower");
  });

  it("records a failure to store the measurements with its stage", async () => {
    const p = port({ status: "ok", candidates: [candidate("syn_00000000000000aa")] });
    const failing = { ...p, record: () => Promise.reject(new Error("database is locked")) };
    expect(await runJob(ctxOf({ synergy: failing }))).toMatchObject({
      status: "failed",
      error: { code: "synergy_record_failed", stage: "record", message: "database is locked" },
    });
  });
});

describe("gear task with synergies", () => {
  it("gets the scan in its context and may look synergies up", () => {
    const synergies = { status: "measured", synergies: [], notMeasuredCount: 0 };
    const spec = gearTask(
      ctxOf(),
      { promptVersion: "t" } as StageConfig,
      { ...s7, requiredSlots: [] } as unknown as S7Config,
      { id: "low", label: "Low" },
      {} as never,
      target,
      [],
      synergies,
    );
    expect((spec.context as Record<string, unknown>)["synergies"]).toEqual(synergies);
    expect(spec.allowedTools).toContain("synergy_lookup");
    expect(spec.instructions).toMatch(/synergies/);
  });
});
