import { describe, expect, it } from "vitest";
import type { ProgressionStage } from "@astrolabe/contracts/build";
import { gemOverview } from "./gem-overview";

/** Invented gem ids; only the shape of a stage matters here. */
type Skill = ProgressionStage["state"]["skills"][number];
const g = (gemId: string, level = 1) => ({ gemId, level, quality: 0 });
const skill = (key: string, role: Skill["role"], gem: string, supports: string[]): Skill =>
  ({ key, role, gem: g(gem, 5), supports: supports.map((s) => g(s)) }) as unknown as Skill;
const stage = (key: string, skills: Skill[]) =>
  ({ key, label: key, levelRange: [1, 2], state: { skills } }) as unknown as ProgressionStage;

describe("gem overview", () => {
  const stages = [
    stage("a1", [skill("roll", "utility", "Roll", ["S1"]), skill("m", "main", "Main", ["S1"])]),
    stage("a2", [
      skill("m", "main", "Main", ["S1", "S2"]),
      skill("mv", "movement", "Leap", ["S3"]),
      skill("ps", "secondary", "Boss", []),
    ]),
    stage("end", [
      skill("m", "main", "Main", ["S2", "S4"]),
      skill("mv", "movement", "Leap", ["S3"]),
      skill("ps", "secondary", "Boss2", ["S5"]),
    ]),
  ];

  it("gives one row per skill key in role order, cells per stage", () => {
    const rows = gemOverview(stages);
    expect(rows.map((r) => r.key)).toEqual(["m", "ps", "roll", "mv"]);
    expect(rows[2]?.cells.map((c) => c?.stageKey)).toEqual(["a1", undefined, undefined]);
  });

  it("marks new supports against the stage before, never on the first stage of a skill", () => {
    const main = gemOverview(stages)[0];
    expect(main?.cells[0]?.supports).toEqual([{ gemId: "S1", isNew: false }]);
    expect(main?.cells[1]?.supports.map((s) => s.isNew)).toEqual([false, true]);
    expect(main?.cells[2]?.supports).toEqual([
      { gemId: "S2", isNew: false },
      { gemId: "S4", isNew: true },
    ]);
  });

  it("names a row after its last gem and marks a joining or swapped gem as new", () => {
    const boss = gemOverview(stages).find((r) => r.key === "ps");
    expect(boss?.gemId).toBe("Boss2");
    expect(boss?.cells.map((c) => c?.newGem)).toEqual([undefined, true, true]);
    expect(gemOverview(stages)[0]?.cells[0]?.newGem).toBe(false);
    // A skill that joins later is marked as a whole, its supports are not marked one by one.
    const leap = gemOverview(stages).find((r) => r.key === "mv");
    expect(leap?.cells[1]?.supports).toEqual([{ gemId: "S3", isNew: false }]);
  });

  it("keeps skills of the last stage before campaign-only ones of the same role", () => {
    const rows = gemOverview([
      stage("a1", [skill("old", "secondary", "Old", []), skill("m", "main", "Main", [])]),
      stage("end", [skill("m", "main", "Main", []), skill("new", "secondary", "New", [])]),
    ]);
    expect(rows.map((r) => r.key)).toEqual(["m", "new", "old"]);
  });
});
