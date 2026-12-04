import { describe, expect, it } from "vitest";
import type { TargetBuild } from "@astrolabe/contracts/build";
import type { PipelineContext } from "../src/pipeline.js";
import type { StageConfig } from "../src/config.js";
import {
  S9_SECTIONS,
  citationCheck,
  citableCalcs,
  sectionTask,
  sectionKey,
  sectionSchemas,
  walkSection,
} from "../src/stages/s9-guide.js";
import { GuideStyle } from "../src/quality/style.js";

const text = (t: string) => ({ type: "text" as const, text: t });
const entity = (id: string) => ({
  type: "entity" as const,
  ref: { kind: "gem" as const, id },
});

describe("S9 sections", () => {
  it("has one task type per section that matches the task type pattern", () => {
    for (const s of S9_SECTIONS) {
      expect(sectionKey(s)).toMatch(/^S9\.[a-z][a-z0-9-]*$/);
      expect(sectionSchemas[s]).toBeDefined();
    }
  });

  it("finds rich text and catalog references with JSON pointers", () => {
    const out = walkSection({
      variants: [
        {
          kind: "alternative",
          replaces: { kind: "gem", id: "FixA" },
          with: [{ kind: "gem", id: "FixB" }],
          explanation: [text("Swap"), entity("FixC")],
        },
      ],
    });
    expect(out.texts.map((t) => t.path)).toEqual(["/variants/0/explanation"]);
    expect(out.entities.map((e) => [e.path, e.ref.id])).toEqual([
      ["/variants/0/replaces", "FixA"],
      ["/variants/0/with/0", "FixB"],
      ["/variants/0/explanation/1/ref", "FixC"],
    ]);
  });

  it("reads a citation as rich text and not as a catalog reference", () => {
    const out = walkSection({ tips: [[text("Do it"), { type: "source", id: "boss-order" }]] });
    expect(out.texts.map((t) => t.path)).toEqual(["/tips/0"]);
    expect(out.entities).toEqual([]);
  });

  it("treats the mod ids of the atlas section as catalog mods", () => {
    const out = walkSection({
      strategy: [text("Go")],
      avoidMods: [{ modId: "FixMod", reason: [text("Bad")] }],
    });
    expect(out.entities).toEqual([
      { path: "/avoidMods/0/modId", ref: { kind: "mod", id: "FixMod" } },
    ]);
    expect(out.texts.map((t) => t.path)).toEqual(["/strategy", "/avoidMods/0/reason"]);
  });

  it("offers only successful calculations of the target for citation", () => {
    const target = {
      calcs: {
        a: { status: "ok", calcId: "calc-1" },
        b: { status: "failed", error: { code: "x", message: "y" } },
      },
    } as unknown as TargetBuild;
    expect(citableCalcs(target)).toEqual([{ profile: "a", calcId: "calc-1" }]);
  });
});

describe("S9 summary check", () => {
  const run = async (mode: object, suitability: object) => {
    const ctx = {
      run: { request: { mode }, interventions: [] },
      catalog: { dataReleaseId: "poe2-1.0.0+r1" },
      result: () => undefined,
    } as never as PipelineContext;
    const spec = sectionTask(ctx, { promptVersion: "t" } as StageConfig, "summary", {
      chosen: {} as never,
      target: { calcs: {} } as never,
      plans: { progression: null, gear: null, crafting: null },
    }) as never as { check: (p: unknown, c: PipelineContext) => Promise<{ code: string }[]> };
    return (await spec.check({ damageTypes: ["X"], defenceLayers: ["Y"], suitability }, ctx))
      .filter((f) => f.code !== "classifications_unchecked")
      .map((f) => f.code);
  };

  it("accepts a suitability that covers the requested mode", async () => {
    expect(
      await run({ ssf: true, hardcore: false }, { softcore: true, hardcore: false, ssf: true }),
    ).toEqual([]);
  });

  it("rejects a suitability that contradicts the request", async () => {
    expect(
      await run({ ssf: true, hardcore: true }, { softcore: true, hardcore: false, ssf: false }),
    ).toEqual(["suitability_contradicts_request", "suitability_contradicts_request"]);
  });

  it("checks damage types and defence layers against the release lists", async () => {
    const ctx = {
      run: { request: { mode: { ssf: false, hardcore: false } }, interventions: [] },
      catalog: {
        dataReleaseId: "poe2-1.0.0+r1",
        release: { classifications: { damageTypes: ["DmgA"], defenceLayers: ["DefA"] } },
      },
      result: () => undefined,
    } as never as PipelineContext;
    const spec = sectionTask(ctx, { promptVersion: "t" } as StageConfig, "summary", {
      chosen: {} as never,
      target: { calcs: {} } as never,
      plans: { progression: null, gear: null, crafting: null },
    }) as never as { check: (p: unknown, c: PipelineContext) => Promise<{ code: string }[]> };
    const summary = (d: string, f: string) => ({
      damageTypes: [d],
      defenceLayers: [f],
      suitability: { softcore: true, hardcore: false, ssf: false },
    });
    expect((await spec.check(summary("DmgA", "DefA"), ctx)).map((f) => f.code)).toEqual([]);
    expect((await spec.check(summary("Nope", "DefA"), ctx)).map((f) => f.code)).toEqual([
      "unknown_classification",
    ]);
  });

  it("warns that classifications are unchecked when the release has none", async () => {
    const ctx = {
      run: { request: { mode: { ssf: false, hardcore: false } }, interventions: [] },
      catalog: { dataReleaseId: "poe2-1.0.0+r1" },
      result: () => undefined,
    } as never as PipelineContext;
    const spec = sectionTask(ctx, { promptVersion: "t" } as StageConfig, "summary", {
      chosen: {} as never,
      target: { calcs: {} } as never,
      plans: { progression: null, gear: null, crafting: null },
    }) as never as { check: (p: unknown, c: PipelineContext) => Promise<{ code: string }[]> };
    const out = await spec.check(
      {
        damageTypes: ["X"],
        defenceLayers: ["Y"],
        suitability: { softcore: true, hardcore: false, ssf: false },
      },
      ctx,
    );
    expect(out.map((f) => f.code)).toEqual(["classifications_unchecked"]);
  });

  it("sends back a sentence that an earlier section already says", async () => {
    const summary = { introduction: [[text("Keep the blue lantern lit during the night march.")]] };
    const ctx = {
      run: { request: { mode: { ssf: false, hardcore: false } }, interventions: [] },
      catalog: { dataReleaseId: "poe2-1.0.0+r1" },
      result: (k: string) => (k === sectionKey("summary") ? summary : undefined),
    } as never as PipelineContext;
    const style = GuideStyle.parse({
      version: "t",
      tasks: ["S9.*"],
      rules: [],
      redundancy: {
        appliesTo: ["S9.*"],
        stopWords: ["the"],
        minWordLength: 3,
        duplicate: { description: "Once.", minContentWords: 4, minShared: 3, overlap: 0.6 },
        reasons: {
          description: "Fewer.",
          appliesTo: ["S9.*"],
          pattern: "because",
          maxShare: 0.25,
          minSentences: 4,
        },
        sameOpener: { description: "Vary.", words: 2 },
      },
    });
    const spec = sectionTask(
      ctx,
      {
        promptVersion: "t",
        s9: {
          style,
          depth: Object.fromEntries(
            [
              "introductionParagraphs",
              "interactions",
              "defences",
              "gemSetups",
              "rotationSteps",
              "tips",
              "commonMistakes",
              "atlasPhases",
              "waystoneTips",
              "variants",
              "faq",
              "minTreeNotesPerStage",
              "minStatPrioritiesPerSlot",
            ].map((k) => [k, 0]),
          ),
        },
      } as unknown as StageConfig,
      "mechanics",
      {
        chosen: {} as never,
        target: { calcs: {} } as never,
        plans: { progression: null, gear: null, crafting: null },
      },
    ) as never as { check: (p: unknown, c: PipelineContext) => Promise<{ code: string }[]> };
    const styleCodes = async (t: string) =>
      (await spec.check({ explanation: [[text(t)]] }, ctx))
        .map((f) => f.code)
        .filter((c) => c.startsWith("style-"));
    expect(await styleCodes("During the night march keep the blue lantern lit.")).toEqual([
      "style-duplicate",
    ]);
    expect(await styleCodes("Swap boots once the trader restocks.")).toEqual([]);
  });

  it("fails loudly when an earlier section is missing", () => {
    const ctx = { run: { request: {} }, result: () => undefined } as never as PipelineContext;
    expect(() =>
      sectionTask(ctx, { promptVersion: "t" } as StageConfig, "faq", {
        chosen: {} as never,
        target: { calcs: {} } as never,
        plans: { progression: null, gear: null, crafting: null },
      }),
    ).toThrow(/missing/);
  });

  it("finds subjects of boss mechanics and entities in lists of rich text", () => {
    const out = walkSection({
      bossMechanics: [{ subject: { kind: "gem", id: "FixA" }, advice: [text("Dodge")] }],
      strengths: [[text("Fast"), entity("FixB")]],
    });
    expect(out.entities.map((e) => e.path)).toEqual([
      "/bossMechanics/0/subject",
      "/strengths/0/1/ref",
    ]);
  });
});

describe("S9 citations", () => {
  const research = { available: true, findings: [{ id: "boss-order" }] } as never;
  const cite = (id: string) => ({ tips: [[text("Do it"), { type: "source", id }]] });

  it("accepts a citation of a finding the section was given", () => {
    expect(citationCheck(cite("boss-order"), research)).toEqual([]);
  });

  it("returns a citation of an unknown finding, or any citation without research", () => {
    expect(citationCheck(cite("made-up"), research).map((f) => f.code)).toEqual([
      "citation_unknown",
    ]);
    expect(citationCheck(cite("boss-order"), undefined).map((f) => f.code)).toEqual([
      "citation_unknown",
    ]);
  });

  describe("without citations in the text", () => {
    const rules = { citeInText: false, hosts: ["example.org"] };
    const say = (t: string) => ({ tips: [[text(t)]] });
    const codes = (payload: unknown) => citationCheck(payload, research, rules).map((f) => f.code);

    it("returns every source segment, even of a finding the section was given", () => {
      expect(codes(cite("boss-order"))).toEqual(["citation_in_text"]);
      expect(citationCheck(cite("boss-order"), research, rules)[0]?.path).toBe("/tips/0/1");
    });

    it("returns a link, an address or the name of a research site in the text", () => {
      expect(codes(say("Read https://example.net/page first."))).toEqual(["link_in_text"]);
      expect(codes(say("See www.example.net."))).toEqual(["link_in_text"]);
      expect(codes(say("The page on example.org explains it."))).toEqual(["link_in_text"]);
      expect(codes(say("Example says otherwise."))).toEqual(["link_in_text"]);
    });

    it("accepts text that only contains the site name inside another word", () => {
      expect(codes(say("Counterexamples are rare."))).toEqual([]);
      expect(codes(say("Do it"))).toEqual([]);
    });

    it("accepts citations when the config allows them", () => {
      expect(citationCheck(cite("boss-order"), research, { ...rules, citeInText: true })).toEqual(
        [],
      );
    });
  });
});
