import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { StageConfig } from "../src/config.js";

describe("config/agents/stages.json", () => {
  it("matches the StageConfig schema", () => {
    const raw: unknown = JSON.parse(
      readFileSync(new URL("../../../config/agents/stages.json", import.meta.url), "utf8"),
    );
    expect(StageConfig.safeParse(raw).success).toBe(true);
  });

  it("asks S7 for no more alternatives than the rubric lets a slot note, on known slots", () => {
    const read = (name: string): unknown =>
      JSON.parse(readFileSync(new URL(`../../../config/agents/${name}`, import.meta.url), "utf8"));
    const stages = read("stages.json") as {
      s7: { requiredSlots: string[]; alternatives: { max: number; exemptSlots: string[] } };
    };
    const rubric = read("guide-rubric.json") as { rules: { id: string; max?: number }[] };
    const countMax = rubric.rules.find((c) => c.id === "slot-alternatives-count-max")?.max;
    expect(countMax).toBeDefined();
    expect(stages.s7.alternatives.max).toBeLessThanOrEqual(countMax ?? 0);
    for (const slot of stages.s7.alternatives.exemptSlots) {
      expect(stages.s7.requiredSlots).toContain(slot);
    }
  });

  it("rejects a cut round without the content plan it relies on", () => {
    const raw = JSON.parse(
      readFileSync(new URL("../../../config/agents/stages.json", import.meta.url), "utf8"),
    ) as { s9: { outline?: unknown } };
    delete raw.s9.outline;
    expect(StageConfig.safeParse(raw).success).toBe(false);
  });

  it("rejects a voice round without the cut it rewords", () => {
    const raw = JSON.parse(
      readFileSync(new URL("../../../config/agents/stages.json", import.meta.url), "utf8"),
    ) as { s9: { cut?: unknown } };
    delete raw.s9.cut;
    expect(StageConfig.safeParse(raw).success).toBe(false);
  });

  it("rejects gates that read another calc profile than the gear is measured with", () => {
    const raw = JSON.parse(
      readFileSync(new URL("../../../config/agents/stages.json", import.meta.url), "utf8"),
    ) as { s10: { calcProfile: string } };
    raw.s10.calcProfile = "pinnacle";
    expect(StageConfig.safeParse(raw).success).toBe(false);
  });

  it("rejects required gate profiles that S6 does not calculate", () => {
    const raw = JSON.parse(
      readFileSync(new URL("../../../config/agents/stages.json", import.meta.url), "utf8"),
    ) as { s10: { requiredCalcProfiles: string[] } };
    raw.s10.requiredCalcProfiles = ["not-calculated"];
    expect(StageConfig.safeParse(raw).success).toBe(false);
  });

  it("rejects a pressure profile that S6 or S7 does not calculate", () => {
    const raw = JSON.parse(
      readFileSync(new URL("../../../config/agents/stages.json", import.meta.url), "utf8"),
    ) as { s9: { pressure: { calcProfile: string } } };
    raw.s9.pressure.calcProfile = "not-calculated";
    expect(StageConfig.safeParse(raw).success).toBe(false);
  });

  it("needs a respec gain for at least one stage kind; one kind alone is enough", () => {
    const raw = JSON.parse(
      readFileSync(new URL("../../../config/agents/stages.json", import.meta.url), "utf8"),
    ) as { s6: { respec: { minGainRatio: object } } };
    raw.s6.respec.minGainRatio = {};
    expect(StageConfig.safeParse(raw).success).toBe(false);
    raw.s6.respec.minGainRatio = { endgame: 1 };
    expect(StageConfig.safeParse(raw).success).toBe(true);
  });

  it("allows a few respecs (maxRespecs above 0) without a measured respec cost", () => {
    const raw = JSON.parse(
      readFileSync(new URL("../../../config/agents/stages.json", import.meta.url), "utf8"),
    ) as { s6: { respec: { maxRespecs: number } } };
    expect(raw.s6.respec.maxRespecs).toBeGreaterThan(0);
    expect(StageConfig.safeParse(raw).success).toBe(true);
  });

  it("measures uber only on the endgame gear, and no gate reads or requires it", () => {
    const read = () =>
      JSON.parse(
        readFileSync(new URL("../../../config/agents/stages.json", import.meta.url), "utf8"),
      ) as {
        s7: { extraCalcProfiles?: unknown };
        s10: { requiredCalcProfiles: string[] };
      };
    const parsed = StageConfig.parse(read());
    expect(parsed.s7?.extraCalcProfiles).toEqual({ endgame: ["uber"] });
    // the stages without gear and the target tree are not measured with uber
    expect(parsed.s5?.calcProfiles).not.toContain("uber");
    expect(parsed.s6?.calcProfiles).not.toContain("uber");
    expect(parsed.s10?.calcProfile).not.toBe("uber");
    expect(parsed.s10?.requiredCalcProfiles).not.toContain("uber");
    // a profile only S7 measures cannot be required of every stage
    const required = read();
    required.s10.requiredCalcProfiles = ["mapping", "uber"];
    expect(StageConfig.safeParse(required).success).toBe(false);
    // S7 has no campaign; a campaign key there is a typo, not ignored
    const typo = read();
    typo.s7.extraCalcProfiles = { campaign: ["uber"] };
    expect(StageConfig.safeParse(typo).success).toBe(false);
  });
});
