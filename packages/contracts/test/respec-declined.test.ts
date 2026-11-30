import { describe, expect, it } from "vitest";
import {
  CalcOutcome,
  checkRespecDeclined,
  RespecDeclined,
  type RespecDeclinedStage,
} from "../src/index.js";

const releaseId = "poe2-9.8.7+r3";
const pob = {
  kind: "pob",
  pobVersion: "v9.9.9",
  dataReleaseId: releaseId,
  calcProfile: "fixture-profile",
  calcId: "calc-1",
} as const;
const altCalc = "calc-alt";

const gain = {
  status: "ok",
  value: 0.5,
  source: {
    kind: "derived",
    formula: "fixture.respec-gain",
    formulaVersion: "1",
    inputs: [pob, { ...pob, calcId: altCalc }],
  },
} as const;
const declined = RespecDeclined.parse({
  reasons: ["gain_below_threshold"],
  metric: "FixtureMetric",
  refunds: ["fixture_node_1", "fixture_node_2"],
  alternative: { calcs: { "fixture-profile": { status: "ok", calcId: altCalc } } },
  gain,
});

const stage: RespecDeclinedStage = {
  calcs: { "fixture-profile": CalcOutcome.parse({ status: "ok", calcId: "calc-1" }) },
  allocated: ["fixture_node_1", "fixture_node_2"],
};

describe("checkRespecDeclined (0.43.0)", () => {
  it("returns no issue for a declined respec that fits its stage", () => {
    expect(checkRespecDeclined(declined, stage)).toEqual([]);
    expect(checkRespecDeclined(declined, { ...stage, respecs: [] })).toEqual([]);
    const uncalibrated = RespecDeclined.parse({
      ...declined,
      gain: { status: "uncalibrated", reason: "fixture" },
    });
    const failedStage = {
      ...stage,
      calcs: { "fixture-profile": { status: "failed", error: { code: "x", message: "x" } } },
    } as const;
    expect(checkRespecDeclined(uncalibrated, failedStage)).toEqual([]);
  });

  it("excludes respecs and a skipped respec check in the same stage", () => {
    const issue = {
      path: ["respecDeclined"],
      message: "a declined respec excludes respecs and a skipped respec check in the same stage",
    };
    expect(checkRespecDeclined(declined, { ...stage, respecs: ["fixture_node_9"] })).toEqual([
      issue,
    ]);
    expect(checkRespecDeclined(declined, { ...stage, respecSkipped: "evaluation_budget" })).toEqual(
      [issue],
    );
  });

  it("measures the re-pick only with profiles of the stage", () => {
    const other = RespecDeclined.parse({
      ...declined,
      alternative: { calcs: { "other-profile": { status: "ok", calcId: altCalc } } },
      gain: { status: "uncalibrated", reason: "fixture" },
    });
    expect(checkRespecDeclined(other, stage)).toEqual([
      {
        path: ["respecDeclined", "alternative", "calcs", "other-profile"],
        message: "the re-pick is measured only with profiles of the stage's calcs",
      },
    ]);
  });

  it("derives an ok gain from an ok stage calc and a different ok re-pick calc", () => {
    const issue = {
      path: ["respecDeclined", "gain", "source", "inputs"],
      message:
        "the gain is derived from a PoB calculation of the stage and a different one of the re-pick",
    };
    const failed = { status: "failed", error: { code: "x", message: "x" } } as const;
    expect(
      checkRespecDeclined(declined, { ...stage, calcs: { "fixture-profile": failed } }),
    ).toEqual([issue]);
    const sameCalc = RespecDeclined.parse({
      ...declined,
      alternative: { calcs: { "fixture-profile": { status: "ok", calcId: "calc-1" } } },
      gain: { ...gain, source: { ...gain.source, inputs: [pob, pob] } },
    });
    expect(checkRespecDeclined(sameCalc, stage)).toEqual([issue]);
  });

  it("names every refund the stage no longer holds by its index", () => {
    expect(checkRespecDeclined(declined, { ...stage, allocated: ["fixture_node_2"] })).toEqual([
      {
        path: ["respecDeclined", "refunds", 0],
        message: "a refund the stage declined must still be allocated in the stage",
      },
    ]);
  });

  it("reports every broken rule at once, in contract order", () => {
    const issues = checkRespecDeclined(declined, {
      calcs: {},
      allocated: [],
      respecSkipped: "evaluation_failed",
    });
    expect(issues.map((i) => i.path)).toEqual([
      ["respecDeclined"],
      ["respecDeclined", "alternative", "calcs", "fixture-profile"],
      ["respecDeclined", "gain", "source", "inputs"],
      ["respecDeclined", "refunds", 0],
      ["respecDeclined", "refunds", 1],
    ]);
  });
});
