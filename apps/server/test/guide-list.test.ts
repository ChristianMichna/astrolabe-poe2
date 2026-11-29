import { describe, expect, it } from "vitest";
import type { GuideListError, GuideListItem } from "@astrolabe/contracts/guide";
import { GuideListView } from "@astrolabe/contracts/guide";
import { DataReleaseId } from "@astrolabe/contracts";
import { arrangeGuideList, buildKeyOf } from "../src/guides/guide-list.js";

const CARRIED = {
  fromReleaseId: DataReleaseId.parse("poe2-0.5.5.9+r14"),
  checkedAt: "2026-11-29T10:00:00Z",
} as const;
const OLD = DataReleaseId.parse("poe2-0.5.5.9+r14");
const NOW = DataReleaseId.parse("poe2-0.5.5.10+r15");

function item(
  guideId: string,
  patch: Partial<GuideListItem> & { at?: string } = {},
): GuideListItem {
  const { at, ...rest } = patch;
  return {
    guideId,
    dataReleaseId: NOW,
    generatedAt: at ?? "2026-11-29T10:00:00.000Z",
    ascendancyId: "asc-a",
    mainSkillId: "skill-a",
    current: true,
    origin: "run",
    mode: { hardcore: false, ssf: false },
    ...rest,
  };
}

describe("carried-over guides", () => {
  const old = { current: false, dataReleaseId: OLD } as const;

  it("keeps a guide of an older release in the main part when its patch check confirmed it", () => {
    const view = arrangeGuideList([
      item("r15", {
        ...old,
        carriedOver: { ...CARRIED, verdict: "unaffected" },
        at: "2026-11-27T10:00:00.000Z",
      }),
    ]);
    expect(view.guides.map((g) => g.guideId)).toEqual(["r15"]);
    expect(view.archived).toEqual([]);
  });

  it("prefers a guide built with the running release, then a confirmed one, then the rest", () => {
    const view = arrangeGuideList([
      item("unchecked", { ...old, at: "2026-11-29T12:00:00.000Z" }),
      item("confirmed", {
        ...old,
        carriedOver: { ...CARRIED, verdict: "needs-recalc" },
        at: "2026-11-28T12:00:00.000Z",
      }),
      item("exact", { at: "2026-11-20T12:00:00.000Z" }),
    ]);
    expect(view.guides.map((g) => g.guideId)).toEqual(["exact"]);
    expect(view.archived.map((g) => g.guideId)).toEqual(["unchecked", "confirmed"]);
    const view2 = arrangeGuideList([
      item("unchecked", { ...old, at: "2026-11-29T12:00:00.000Z" }),
      item("confirmed", {
        ...old,
        carriedOver: { ...CARRIED, verdict: "unaffected" },
        at: "2026-11-28T12:00:00.000Z",
      }),
    ]);
    expect(view2.guides.map((g) => g.guideId)).toEqual(["confirmed"]);
    expect(view2.archived).toMatchObject([
      { guideId: "unchecked", reason: "superseded", supersededBy: "confirmed" },
    ]);
  });
});

describe("arrangeGuideList", () => {
  it("shows one guide per build and archives the older copies with a pointer to the newer one", () => {
    const view = arrangeGuideList([
      item("old-run", { at: "2026-11-27T10:00:00.000Z" }),
      item("new-run", { at: "2026-11-29T10:00:00.000Z" }),
      item("example", { at: "2026-11-28T10:00:00.000Z", origin: "imported" }),
    ]);
    expect(view.guides.map((g) => g.guideId)).toEqual(["new-run"]);
    expect(view.archived).toMatchObject([
      { guideId: "example", reason: "superseded", supersededBy: "new-run" },
      { guideId: "old-run", reason: "superseded", supersededBy: "new-run" },
    ]);
  });

  it("prefers a guide on the current game data over a newer one on older data", () => {
    const view = arrangeGuideList([
      item("newer-but-old-data", {
        current: false,
        dataReleaseId: OLD,
        at: "2026-11-29T12:00:00.000Z",
      }),
      item("current", { at: "2026-11-28T12:00:00.000Z" }),
    ]);
    expect(view.guides.map((g) => g.guideId)).toEqual(["current"]);
    expect(view.archived).toMatchObject([
      { guideId: "newer-but-old-data", reason: "superseded", supersededBy: "current" },
    ]);
  });

  it("archives a build that has no guide on the current game data as older data", () => {
    const view = arrangeGuideList([
      item("a1", { current: false, dataReleaseId: OLD, at: "2026-11-20T10:00:00.000Z" }),
      item("a2", { current: false, dataReleaseId: OLD, at: "2026-11-21T10:00:00.000Z" }),
    ]);
    expect(view.guides).toEqual([]);
    expect(view.archived).toMatchObject([
      { guideId: "a2", reason: "older-data" },
      { guideId: "a1", reason: "superseded", supersededBy: "a2" },
    ]);
  });

  it("keeps different builds apart: another skill, ascendancy or mode is not a duplicate", () => {
    const base = item("base");
    const items = [
      base,
      item("skill", { mainSkillId: "skill-b" }),
      item("asc", { ascendancyId: "asc-b" }),
      item("hc", { mode: { hardcore: true, ssf: false } }),
      item("ssf", { mode: { hardcore: false, ssf: true } }),
    ];
    expect(new Set(items.map(buildKeyOf)).size).toBe(5);
    const view = arrangeGuideList(items);
    expect(view.guides).toHaveLength(5);
    expect(view.archived).toEqual([]);
  });

  it("never hides a guide that cannot be read, and loses no guide", () => {
    const broken: GuideListError = { guideId: "broken", error: "The stored guide cannot be read." };
    const entries = [
      broken,
      item("x", { at: "2026-11-27T10:00:00.000Z" }),
      item("y", { at: "2026-11-28T10:00:00.000Z" }),
      item("z", { mainSkillId: "skill-z", current: false, dataReleaseId: OLD }),
    ];
    const view = arrangeGuideList(entries);
    expect(view.guides.map((g) => g.guideId)).toEqual(["y", "broken"]);
    const all = [...view.guides, ...view.archived].map((g) => g.guideId).sort();
    expect(all).toEqual(["broken", "x", "y", "z"]);
  });

  it("lists the newest guide first and keeps the listed order for equal times", () => {
    const view = arrangeGuideList([
      item("older", { mainSkillId: "s1", at: "2026-11-27T10:00:00.000Z" }),
      item("tie-1", { mainSkillId: "s2" }),
      item("tie-2", { mainSkillId: "s3" }),
      item("newest", { mainSkillId: "s4", at: "2026-11-30T10:00:00.000Z" }),
    ]);
    expect(view.guides.map((g) => g.guideId)).toEqual(["newest", "tie-1", "tie-2", "older"]);
  });

  it("produces an answer the contract accepts, and an empty store gives empty lists", () => {
    expect(GuideListView.parse(arrangeGuideList([item("a"), item("b")]))).toBeDefined();
    expect(arrangeGuideList([])).toEqual({ guides: [], archived: [] });
  });
});
