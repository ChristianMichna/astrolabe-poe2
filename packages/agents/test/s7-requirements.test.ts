import { describe, expect, it } from "vitest";
import type { RichText } from "@astrolabe/contracts/build";
import type { PipelineContext } from "../src/pipeline.js";
import type { PlanRequirement } from "../src/stages/s5-research.js";
import { type GearChoice, gearRequirementFindings } from "../src/stages/s7-gear.js";

/** Invented mods and uniques; no game data. */
const entries: Record<string, unknown> = {
  "mod:BlockHigh": { groups: ["FixtureBlock"] },
  "mod:BlockLow": { groups: ["FixtureBlock"] },
  "mod:Life": { groups: ["FixtureLife"] },
  "uniqueItem:Shieldy": { mods: [{ modId: "BlockLow" }] },
};
const ctx = {
  catalog: {
    get: (ref: { kind: string; id: string }) => {
      const entity = entries[`${ref.kind}:${ref.id}`];
      return entity === undefined ? undefined : { entity };
    },
  },
} as unknown as PipelineContext;
const text = (t: string): RichText => [{ type: "text", text: t }];
const requirement = {
  id: "block",
  kind: "gearMod",
  subject: { kind: "mod", id: "BlockHigh" },
  findingIds: [],
  reason: text("Fixture."),
} as unknown as PlanRequirement;
const choice = (target: object, status?: "met" | "declined"): GearChoice =>
  ({
    slots: [{ slot: "s", priority: "core", target, acquisition: "craft", rationale: [] }],
    ...(status === undefined ? {} : { requirements: [{ id: "block", status, reason: text("x") }] }),
  }) as unknown as GearChoice;
const crafted = (modId: string) => ({
  kind: "crafted",
  baseItemId: "B",
  rarity: "rare",
  mods: [{ modId, roll: 1 }],
  socketables: [],
});
const codes = (c: GearChoice) => gearRequirementFindings(ctx, [requirement], c).map((f) => f.code);

describe("S7 gearMod requirements", () => {
  it("wants every requirement answered", () => {
    expect(codes(choice(crafted("BlockHigh")))).toEqual(["requirement_unanswered"]);
  });

  it("accepts a met requirement carried by the mod or one of its family", () => {
    expect(codes(choice(crafted("BlockHigh"), "met"))).toEqual([]);
    expect(codes(choice(crafted("BlockLow"), "met"))).toEqual([]);
    expect(codes(choice({ kind: "unique", uniqueId: "Shieldy" }, "met"))).toEqual([]);
  });

  it("rejects a met requirement no target item carries", () => {
    expect(codes(choice(crafted("Life"), "met"))).toEqual(["requirement_not_met"]);
  });
});
