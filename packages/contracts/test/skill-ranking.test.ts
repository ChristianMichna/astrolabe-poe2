import { describe, expect, it } from "vitest";
import { SkillRankingJob, SkillRankingView } from "../src/calc/skill-ranking.js";

// Made-up ids and numbers; only the shape is checked.
const source = {
  kind: "pob",
  pobVersion: "0.0.1",
  dataReleaseId: "poe2-0.1.0+r1",
  calcProfile: "mapping",
  calcId: "calc-1",
};
const view = {
  pobVersion: "0.0.1",
  dataReleaseId: "poe2-0.1.0+r1",
  classId: "Fakeclass",
  calcProfile: "mapping",
  level: 20,
  measuredAt: "2026-01-01T00:00:00Z",
  stats: ["CombinedDPS"],
  entries: [
    {
      gemId: "gem-a",
      name: "Made-up Strike",
      kind: "Attack",
      outcome: {
        status: "ok",
        gemLevel: 5,
        weaponBaseId: "base-1",
        stats: { CombinedDPS: 10 },
        source,
      },
    },
    {
      gemId: "gem-b",
      name: "Made-up Bolt",
      kind: "Spell",
      outcome: { status: "failed", message: "PoB failed" },
    },
  ],
};

describe("SkillRankingView", () => {
  it("takes measured and failed skills", () => {
    expect(SkillRankingView.parse(view).entries).toHaveLength(2);
  });

  it("refuses a skill twice and a measurement of another profile", () => {
    expect(
      SkillRankingView.safeParse({ ...view, entries: [view.entries[0], view.entries[0]] }).success,
    ).toBe(false);
    const other = {
      ...view.entries[0],
      outcome: { ...view.entries[0]?.outcome, source: { ...source, calcProfile: "uber" } },
    };
    expect(SkillRankingView.safeParse({ ...view, entries: [other] }).success).toBe(false);
  });

  it("states a job as running, done or failed", () => {
    expect(
      SkillRankingJob.parse({ jobId: "ranking-1", status: "running", done: 1, total: 2 }).status,
    ).toBe("running");
    expect(
      SkillRankingJob.safeParse({ jobId: "ranking-1", status: "running", done: 3, total: 2 })
        .success,
    ).toBe(false);
    expect(SkillRankingJob.parse({ jobId: "ranking-1", status: "done", view }).status).toBe("done");
    expect(
      SkillRankingJob.safeParse({
        jobId: "x",
        status: "failed",
        error: { code: "c", message: "m" },
      }).success,
    ).toBe(false);
  });
});
