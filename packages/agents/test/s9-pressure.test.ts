import { describe, expect, it } from "vitest";
import type { PipelineContext } from "../src/pipeline.js";
import {
  pressureContext,
  pressureJob,
  pressurePoints,
  pressureStep,
  PressureReport,
} from "../src/stages/s9-pressure.js";

const cfg = {
  calcProfile: "mapping",
  attributes: [
    { have: "Str", need: "ReqStr" },
    { have: "Int", need: "ReqInt" },
    { have: "Dex", need: "ReqDex" },
  ],
  attributeTightMargin: 5,
  spiritFree: "SpiritUnreserved",
  resistMissing: ["MissingFireResist", "MissingColdResist"],
  mana: { cost: "ManaPerSecondCost", regen: "ManaRegenRecovery" },
};
const id = "calc-aaaa" as never;

describe("pressure points", () => {
  it("marks short and tight attributes and ignores those without a requirement", () => {
    const points = pressurePoints(
      id,
      { Str: 10, ReqStr: 20, Int: 33, ReqInt: 30, Dex: 5, ReqDex: 0 },
      cfg,
    );
    expect(points).toEqual([
      { kind: "attribute", status: "short", calcId: id, have: "Str", need: "ReqStr" },
      { kind: "attribute", status: "tight", calcId: id, have: "Int", need: "ReqInt" },
    ]);
  });

  it("reports reserved spirit above the pool, missing resistances and mana that does not sustain", () => {
    const points = pressurePoints(
      id,
      {
        SpiritUnreserved: -10,
        MissingFireResist: 12,
        MissingColdResist: 0,
        ManaPerSecondCost: 9,
        ManaRegenRecovery: 4,
      },
      cfg,
    );
    expect(points.map((p) => [p.kind, p.have])).toEqual([
      ["spirit", "SpiritUnreserved"],
      ["resistance", "MissingFireResist"],
      ["mana", "ManaRegenRecovery"],
    ]);
  });

  it("leaves out resistances, spirit and mana of a measurement without gear, but keeps attributes", () => {
    expect(
      pressurePoints(
        id,
        {
          MissingFireResist: 40,
          SpiritUnreserved: -5,
          ManaPerSecondCost: 9,
          ManaRegenRecovery: 1,
          Str: 1,
          ReqStr: 9,
        },
        cfg,
        false,
      ).map((p) => p.kind),
    ).toEqual(["attribute"]);
  });

  it("counts a margin equal to the configured one as tight and one above it as fine", () => {
    expect(pressurePoints(id, { Int: 35, ReqInt: 30 }, cfg)).toEqual([
      { kind: "attribute", status: "tight", calcId: id, have: "Int", need: "ReqInt" },
    ]);
    expect(pressurePoints(id, { Int: 36, ReqInt: 30 }, cfg)).toEqual([]);
  });

  it("skips stats PoB did not report instead of reading them as zero", () => {
    expect(pressurePoints(id, {}, cfg)).toEqual([]);
  });
});

describe("pressure job", () => {
  const plans = {
    progression: {
      stages: [
        { key: "act-1", calcs: { mapping: { status: "ok", calcId: "calc-1" } } },
        {
          key: "act-2",
          calcs: { mapping: { status: "failed", error: { code: "x", message: "boom" } } },
        },
        { key: "act-3", calcs: {} },
      ],
    },
    gear: {
      tiers: [{ budgetTier: "start", calcs: { mapping: { status: "ok", calcId: "calc-9" } } }],
    },
  } as never;
  const ctx = (results: Record<string, unknown>) =>
    ({
      calc: {
        getResult: (calcId: string) =>
          Promise.resolve(results[calcId] === undefined ? undefined : { stats: results[calcId] }),
      },
    }) as never as PipelineContext;

  it("reads each stage and gear tier and names why an entry is not measured", async () => {
    const step = pressureJob(cfg, plans);
    if (step.kind !== "job") throw new Error("expected a job");
    const out = PressureReport.parse(await step.run(ctx({ "calc-1": { Str: 1, ReqStr: 9 } })));
    if (out.status !== "measured") throw new Error("expected measured");
    expect(out.entries.map((e) => [e.key, e.points.length, e.unmeasured !== undefined])).toEqual([
      ["act-1", 1, false],
      ["act-2", 0, true],
      ["act-3", 0, true],
      ["start", 0, true],
    ]);
  });

  it("hands a writer only its own entry and says so when there is no report", () => {
    const report = {
      status: "measured",
      calcProfile: "mapping",
      entries: [
        { key: "act-1", scope: "stage", withGear: false, points: [] },
        { key: "act-2", scope: "stage", withGear: false, points: [] },
      ],
    };
    expect(pressureContext(report as never, { key: "act-2", scope: "stage" })).toMatchObject({
      entries: [{ key: "act-2" }],
    });
    expect(pressureContext(undefined)).toMatchObject({ status: "unavailable" });
  });

  it("tells a stage from a gear tier with the same key", () => {
    const report = {
      status: "measured",
      calcProfile: "mapping",
      entries: [
        { key: "endgame", scope: "stage", withGear: false, points: [] },
        { key: "endgame", scope: "gearTier", withGear: true, points: [] },
      ],
    };
    expect(pressureContext(report as never, { key: "endgame", scope: "stage" })).toEqual({
      ...report,
      entries: [report.entries[0]],
    });
    expect(pressureContext(report as never, { key: "endgame", scope: "gearTier" })).toEqual({
      ...report,
      entries: [report.entries[1]],
    });
  });

  it("schedules the scan once when configured and never without the setting", () => {
    expect(pressureStep(cfg, undefined, plans)).toMatchObject({ kind: "job", key: "S9.pressure" });
    expect(pressureStep(cfg, { status: "unavailable", reason: "x" }, plans)).toBeUndefined();
    expect(pressureStep(undefined, undefined, plans)).toBeUndefined();
  });
});
