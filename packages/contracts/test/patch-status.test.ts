import { describe, expect, it } from "vitest";
import {
  GuidePatchStatusView,
  GuideRemeasure,
  GuideRevalidateErrorCode,
  PatchStatus,
  samePobVersion,
} from "../src/index.js";

const base = {
  schemaVersion: 1,
  guideId: "0b0f6d6e-3a3a-4c1e-9a53-6c1f2f6f9a11",
  guideRevision: 2,
  fromReleaseId: "poe2-9.8.7+r3",
  toReleaseId: "poe2-9.8.8+r1",
  chain: ["poe2-9.8.7+r3", "poe2-9.8.8+r1"],
  checkedAt: "2026-11-26T05:00:00Z",
  checkedReferences: 3,
};
const changed = {
  ref: { kind: "mod", id: "mod-a" },
  impact: "changed",
  locations: ["/gear/0"],
  fields: [{ path: "/stats/0/max", before: 5, after: 7 }],
};
const removed = { ref: { kind: "gem", id: "gem-b" }, impact: "removed", locations: ["/summary"] };

describe("PatchStatus", () => {
  it("accepts a verdict that follows from the findings", () => {
    expect(PatchStatus.safeParse({ ...base, verdict: "unaffected", findings: [] }).success).toBe(
      true,
    );
    expect(
      PatchStatus.safeParse({ ...base, verdict: "needs-recalc", findings: [changed] }).success,
    ).toBe(true);
    expect(
      PatchStatus.safeParse({ ...base, verdict: "broken", findings: [changed, removed] }).success,
    ).toBe(true);
  });
  it("rejects a verdict that does not match", () => {
    expect(
      PatchStatus.safeParse({ ...base, verdict: "unaffected", findings: [changed] }).success,
    ).toBe(false);
    expect(
      PatchStatus.safeParse({ ...base, verdict: "needs-recalc", findings: [removed] }).success,
    ).toBe(false);
    expect(PatchStatus.safeParse({ ...base, verdict: "broken", findings: [] }).success).toBe(false);
  });
  it("treats a changed release fact as needs-recalc and checks the chain", () => {
    const facts = { ...base, findings: [], factChanges: ["pobVersion"] };
    expect(PatchStatus.safeParse({ ...facts, verdict: "needs-recalc" }).success).toBe(true);
    expect(PatchStatus.safeParse({ ...facts, verdict: "unaffected" }).success).toBe(false);
    const ok = { ...base, verdict: "unaffected", findings: [] };
    const mid = "poe2-9.8.7+r4";
    expect(
      PatchStatus.safeParse({ ...ok, chain: [base.fromReleaseId, mid, base.toReleaseId] }).success,
    ).toBe(true);
    expect(
      PatchStatus.safeParse({ ...ok, chain: [base.toReleaseId, base.fromReleaseId] }).success,
    ).toBe(false);
    expect(
      PatchStatus.safeParse({ ...ok, chain: [base.fromReleaseId, mid, mid, base.toReleaseId] })
        .success,
    ).toBe(false);
    expect(PatchStatus.safeParse({ ...ok, chain: [base.fromReleaseId] }).success).toBe(false);
  });
  it("offers candidates only for removed entities and keeps stage ids", () => {
    const withCand = { ...removed, candidates: [{ kind: "gem", id: "gem-c" }], stageIds: ["s1"] };
    expect(
      PatchStatus.safeParse({ ...base, verdict: "broken", findings: [withCand] }).success,
    ).toBe(true);
    const bad = { ...changed, candidates: [{ kind: "mod", id: "mod-z" }] };
    expect(
      PatchStatus.safeParse({ ...base, verdict: "needs-recalc", findings: [bad] }).success,
    ).toBe(false);
  });
  it("needs fields for changed and none for removed", () => {
    const noFields = { ...changed, fields: undefined };
    expect(
      PatchStatus.safeParse({ ...base, verdict: "needs-recalc", findings: [noFields] }).success,
    ).toBe(false);
    const withFields = { ...removed, fields: changed.fields };
    expect(
      PatchStatus.safeParse({ ...base, verdict: "broken", findings: [withFields] }).success,
    ).toBe(false);
  });
  it("rejects equal releases, duplicate references and more findings than references", () => {
    const ok = { ...base, verdict: "needs-recalc", findings: [changed] };
    expect(PatchStatus.safeParse({ ...ok, toReleaseId: base.fromReleaseId }).success).toBe(false);
    expect(PatchStatus.safeParse({ ...ok, findings: [changed, changed] }).success).toBe(false);
    expect(PatchStatus.safeParse({ ...ok, checkedReferences: 0 }).success).toBe(false);
  });
});

describe("guide.revalidate", () => {
  it("takes ids only and answers with a PatchStatus", async () => {
    const { GuideTools } = await import("../src/index.js");
    const tool = GuideTools["guide.revalidate"];
    expect(tool.output).toBe(PatchStatus);
    expect(GuideRevalidateErrorCode.options).toContain("release_not_newer");
    const input = {
      guideId: "0b0f6d6e-3a3a-4c1e-9a53-6c1f2f6f9a11",
      toReleaseId: "poe2-9.8.8+r1",
    };
    expect(tool.input.safeParse(input).success).toBe(true);
    expect(tool.input.safeParse({ ...input, path: "/etc" }).success).toBe(true);
    expect(tool.input.parse({ ...input, path: "/etc" })).toEqual(input);
    expect(tool.input.safeParse({ ...input, toReleaseId: "../x" }).success).toBe(false);
    expect(tool.input.safeParse({ guideId: "x", toReleaseId: input.toReleaseId }).success).toBe(
      false,
    );
  });
});

describe("GuidePatchStatusView", () => {
  const view = {
    enabled: true,
    releaseId: "poe2-9.8.8+r1",
    running: false,
    guides: [
      {
        guideId: base.guideId,
        checkedAt: "2026-11-26T05:00:00Z",
        outcome: { kind: "status", status: { ...base, verdict: "unaffected", findings: [] } },
      },
      {
        guideId: base.guideId,
        checkedAt: "2026-11-26T05:00:00Z",
        outcome: { kind: "error", code: "diff_missing", message: "The chain is incomplete." },
      },
    ],
  };
  it("accepts verdicts and errors, and only known error codes", () => {
    expect(GuidePatchStatusView.safeParse(view).success).toBe(true);
    const bad = {
      ...view,
      guides: [
        {
          guideId: base.guideId,
          checkedAt: "2026-11-26T05:00:00Z",
          outcome: { kind: "error", code: "whatever", message: "x" },
        },
      ],
    };
    expect(GuidePatchStatusView.safeParse(bad).success).toBe(false);
    expect(GuidePatchStatusView.safeParse({ ...view, guides: [], enabled: false }).success).toBe(
      true,
    );
  });
  it("accepts the internal code and a sweep error, and rejects an empty one or a bad release id", () => {
    const internal = {
      ...view,
      error: "The check stopped early.",
      guides: [
        {
          guideId: base.guideId,
          checkedAt: "2026-11-26T05:00:00Z",
          outcome: { kind: "error", code: "internal", message: "The check failed." },
        },
      ],
    };
    expect(GuidePatchStatusView.safeParse(internal).success).toBe(true);
    expect(GuidePatchStatusView.safeParse({ ...internal, error: "" }).success).toBe(false);
    expect(GuidePatchStatusView.safeParse({ ...view, releaseId: "nope" }).success).toBe(false);
  });
});

describe("GuideRemeasure", () => {
  const settings = {
    version: "remeasure-1",
    compareStats: ["CombinedDPS"],
    tolerance: { relative: 0.01, absolute: 0.5 },
  };
  const stage = { stageKey: "act1", calcProfile: "mapping" };
  const unchanged = { ...stage, status: "unchanged", beforeCalcId: "c-old", afterCalcId: "c-new" };
  const moved = {
    ...stage,
    stageKey: "act2",
    status: "moved",
    beforeCalcId: "c-old2",
    afterCalcId: "c-new2",
    drifts: [{ stat: "CombinedDPS", kind: "moved" }],
  };
  const failed = {
    ...stage,
    stageKey: "act3",
    status: "failed",
    error: { code: "stored_result_missing", message: "The stored result is missing." },
  };
  const remeasure = {
    schemaVersion: 1,
    guideId: base.guideId,
    guideRevision: 2,
    fromPobVersion: "v0.4.0",
    toPobVersion: "v0.5.0",
    checkedAt: "2026-11-26T05:00:00Z",
    settings,
  };

  it("derives the verdict from the stages", () => {
    const ok = (verdict: string, stages: unknown[]) =>
      GuideRemeasure.safeParse({ ...remeasure, verdict, stages }).success;
    expect(ok("current", [unchanged])).toBe(true);
    expect(ok("outdated", [unchanged, moved])).toBe(true);
    expect(ok("failed", [moved, failed])).toBe(true);
    expect(ok("current", [moved])).toBe(false);
    expect(ok("outdated", [failed])).toBe(false);
    expect(ok("current", [])).toBe(false);
  });

  it("rejects the same PoB version, duplicate stages and a moved stage without drifts", () => {
    const ok = { ...remeasure, verdict: "current", stages: [unchanged] };
    expect(GuideRemeasure.safeParse(ok).success).toBe(true);
    expect(GuideRemeasure.safeParse({ ...ok, toPobVersion: "0.4.0" }).success).toBe(false);
    expect(GuideRemeasure.safeParse({ ...ok, stages: [unchanged, unchanged] }).success).toBe(false);
    expect(
      GuideRemeasure.safeParse({ ...ok, verdict: "outdated", stages: [{ ...moved, drifts: [] }] })
        .success,
    ).toBe(false);
  });

  it("rides along in GuidePatchCheck, as a status or an error with a known code", () => {
    const check = {
      guideId: base.guideId,
      checkedAt: "2026-11-26T05:00:00Z",
      outcome: { kind: "status", status: { ...base, verdict: "unaffected", findings: [] } },
    };
    const view = (remeasureOutcome: unknown) =>
      GuidePatchStatusView.safeParse({
        enabled: true,
        releaseId: "poe2-9.8.8+r1",
        running: false,
        guides: [{ ...check, remeasure: remeasureOutcome }],
      }).success;
    expect(view(undefined)).toBe(true);
    expect(
      view({ kind: "status", status: { ...remeasure, verdict: "outdated", stages: [moved] } }),
    ).toBe(true);
    const attempt = { pobVersion: "v0.5.0", settingsVersion: "remeasure-1" };
    expect(
      view({ kind: "error", code: "calc_unavailable", message: "No engine.", ...attempt }),
    ).toBe(true);
    expect(
      view({ kind: "error", code: "no_measurements", message: "x", ...attempt, guideRevision: 2 }),
    ).toBe(true);
    // an error names what was attempted
    expect(view({ kind: "error", code: "calc_unavailable", message: "No engine." })).toBe(false);
    // only a damaged stored row (internal) may lack it
    expect(view({ kind: "error", code: "internal", message: "Damaged." })).toBe(true);
    expect(view({ kind: "error", code: "whatever", message: "x", ...attempt })).toBe(false);
  });

  it("holds the catalog check, the re-measurement or both, never neither", () => {
    const re = {
      kind: "status",
      status: { ...remeasure, verdict: "current", stages: [unchanged] },
    };
    const check = { guideId: base.guideId, checkedAt: "2026-11-26T05:00:00Z" };
    const view = (guide: object) =>
      GuidePatchStatusView.safeParse({
        enabled: true,
        releaseId: "poe2-9.8.8+r1",
        running: false,
        guides: [guide],
      }).success;
    // same data release, only the PoB version changed: no catalog check
    expect(view({ ...check, remeasure: re })).toBe(true);
    expect(view(check)).toBe(false);
  });

  it("compares PoB versions without the leading v", () => {
    expect(samePobVersion("v0.4.0", "0.4.0")).toBe(true);
    expect(samePobVersion("v0.4.0", "v0.4.1")).toBe(false);
  });
});
