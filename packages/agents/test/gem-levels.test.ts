import { describe, expect, it } from "vitest";
import { SkillSetup } from "@astrolabe/contracts/build";
import { Gem } from "@astrolabe/contracts/catalog";
import { highestUsableGemLevel } from "../src/gem-levels.js";
import { gemLevelFindings } from "../src/stages/s5-target.js";
import type { PipelineContext } from "../src/pipeline.js";

// Fantasy gem: level n needs character level 10·(n−1) and fixture attribute 5·(n−1).
const gem = Gem.parse({
  id: "FixGem",
  name: "Fixture Gem",
  kind: "fixture_kind",
  tags: [],
  levels: [1, 2, 3, 4].map((level) => ({
    level,
    requirements: { level: 10 * (level - 1), attributes: { fix_attr: 5 * (level - 1) } },
    stats: {},
  })),
});

describe("highestUsableGemLevel", () => {
  it("takes the highest level the character level allows, at most the cap", () => {
    expect(highestUsableGemLevel(gem, 25, 4)).toBe(3);
    expect(highestUsableGemLevel(gem, 99, 2)).toBe(2);
  });

  it("also fits the attribute totals when they are given", () => {
    expect(highestUsableGemLevel(gem, 99, 4, { fix_attr: 7 })).toBe(2);
    // an attribute PoB did not report never counts as met
    expect(highestUsableGemLevel(gem, 99, 4, {})).toBe(1);
  });

  it("keeps the lowest level when none fits, so a gate can name the gem", () => {
    const late = Gem.parse({
      ...gem,
      levels: [{ level: 1, requirements: { level: 50, attributes: {} }, stats: {} }],
    });
    expect(highestUsableGemLevel(late, 10, 4)).toBe(1);
  });
});

describe("gemLevelFindings (S5)", () => {
  const ctx = {
    catalog: {
      get: (ref: { id: string }) => (ref.id === "FixGem" ? { entity: gem } : undefined),
    },
  } as unknown as Pick<PipelineContext, "catalog">;
  const setup = (main: number, support: number) => [
    SkillSetup.parse({
      key: "main",
      role: "main",
      gem: { gemId: "FixGem", level: main },
      supports: [{ gemId: "FixGem", level: support }],
    }),
  ];

  it("accepts the highest usable level and names every other level with the right one", () => {
    expect(gemLevelFindings(ctx, setup(3, 3), 25, 4)).toEqual([]);
    const findings = gemLevelFindings(ctx, setup(1, 4), 25, 4);
    expect(findings.map((f) => [f.code, f.path])).toEqual([
      ["gem_level_not_usable_highest", "/skills/0/gem/level"],
      ["gem_level_not_usable_highest", "/skills/0/supports/0/level"],
    ]);
    expect(findings[0]?.message).toMatch(/must be at level 3/);
    expect(findings.every((f) => f.gate === "G3" && f.severity === "error")).toBe(true);
  });

  it("names a level the catalog does not have and skips unknown gems", () => {
    const [finding] = gemLevelFindings(ctx, setup(9, 3), 25, 4);
    expect(finding?.code).toBe("gem_level_unknown");
    const unknown = SkillSetup.parse({
      key: "main",
      role: "main",
      gem: { gemId: "NoSuchGem", level: 1 },
      supports: [],
    });
    expect(gemLevelFindings(ctx, [unknown], 25, 4)).toEqual([]);
  });
});
