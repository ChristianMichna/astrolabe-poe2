import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Gem } from "@astrolabe/contracts/catalog";
import { RichText } from "@astrolabe/contracts/build";
import type { PipelineContext } from "../src/pipeline.js";
import type { StageConfig } from "../src/config.js";
import { ResearchConfig } from "../src/research-config.js";
import {
  answerFindings,
  gemRequirementFindings,
  keptLowGems,
  type PlanRequirement,
  type PlanResearch,
  planResearchCheck,
  planResearchEnabled,
  planResearchTask,
  type RequirementAnswer,
  requirementNodes,
  roleFindings,
  S5_RESEARCH_KEY,
} from "../src/stages/s5-research.js";
import { allFindings, researchContext } from "../src/stages/s9-research.js";

const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8"));
const research = ResearchConfig.parse(readJson("config/agents/research.json"));
const settings = { findings: { min: 2, max: 6 }, minRequirements: 1 };

/** Invented gems and nodes; no game data. */
const gem = (id: string, name: string, kind: string) => ({
  kind: "gem" as const,
  id,
  name,
  entity: Gem.parse({
    id,
    name,
    kind,
    tags: [],
    levels: [
      {
        level: 1,
        requirements: { level: 0, attributes: {} },
        stats: {},
        statSetTexts: [],
      },
    ],
  }),
});
const entries = [
  gem("Skill", "Fixture Skill", "Skill"),
  gem("Primer", "Fixture Primer", "Skill"),
  gem("Sup1", "Fixture Brake I", "Support"),
  gem("Sup2", "Fixture Brake II", "Support"),
  {
    kind: "passiveNode" as const,
    id: "AscNode",
    name: "Asc",
    entity: { id: "AscNode", ascendancyId: "A1", classStartFor: [] },
  },
  {
    kind: "passiveNode" as const,
    id: "MainNode",
    name: "Main",
    entity: { id: "MainNode", classStartFor: [] },
  },
];
const ctx = {
  run: {
    runId: "r",
    interventions: [],
    request: { exclusions: [], mode: {}, budget: {}, dataReleaseId: "r", skillIdea: "x" },
  },
  catalog: { get: (ref: { id: string }) => entries.find((e) => e.id === ref.id) },
  latest: () => undefined,
  result: () => undefined,
} as unknown as PipelineContext;

const text = (t: string): RichText => [{ type: "text", text: t }];
const calcText = RichText.parse([
  { type: "text", text: "Measured: " },
  { type: "calc", ref: { calcId: "calc-1", stat: "CombinedDPS" } },
]);
const finding = (id: string, url = "https://maxroll.gg/guide") => ({
  id,
  section: "mechanics" as const,
  topic: "Fixture topic",
  claim: text("Fixture claim in the researcher's own words."),
  source: { url, title: "Fixture page", retrievedAt: "2026-12-05T00:00:00Z" },
  entities: [],
});
const req = (over: Partial<PlanRequirement> & Pick<PlanRequirement, "id" | "kind" | "subject">) =>
  ({ findingIds: ["f-a"], reason: text("Players do this."), ...over }) as PlanRequirement;
const check = planResearchCheck(ctx, research, settings, ["Support"]);
const codes = (a: PlanResearch) => check(a).map((f) => f.code);

const primerSupport = req({
  id: "primer-brake",
  kind: "linkSupport",
  subject: { kind: "gem", id: "Sup1" },
  on: { kind: "gem", id: "Primer" },
});

describe("plan research check", () => {
  const good: PlanResearch = {
    webAccess: true,
    findings: [finding("f-a"), finding("f-b")],
    requirements: [primerSupport],
  };

  it("accepts findings with requirements that rest on them", () => {
    expect(codes(good)).toEqual([]);
  });

  it("has nothing without web access", () => {
    expect(codes({ webAccess: false, findings: [], requirements: [] })).toEqual([]);
    expect(codes({ ...good, webAccess: false })).toEqual(["research_without_web"]);
  });

  it("sends back too few requirements and a requirement on an unknown finding", () => {
    expect(codes({ ...good, requirements: [] })).toContain("requirement_count");
    expect(codes({ ...good, requirements: [{ ...primerSupport, findingIds: ["nope"] }] })).toEqual([
      "requirement_unknown_finding",
    ]);
  });

  it("checks each kind's shape: a support is linked to a skill, nodes are main tree nodes", () => {
    const swapped = {
      ...primerSupport,
      subject: { kind: "gem" as const, id: "Primer" },
      on: primerSupport.subject,
    };
    expect(codes({ ...good, requirements: [swapped] })).toEqual([
      "requirement_shape",
      "requirement_shape",
    ]);
    const skillAsSupport = req({
      id: "x",
      kind: "useSkill",
      subject: { kind: "gem", id: "Sup1" },
    });
    expect(codes({ ...good, requirements: [skillAsSupport] })).toEqual(["requirement_shape"]);
    const asc = req({
      id: "y",
      kind: "avoidNode",
      subject: { kind: "passiveNode", id: "AscNode" },
    });
    expect(codes({ ...good, requirements: [asc] })).toEqual(["requirement_not_main_tree"]);
    const node = req({ id: "z", kind: "requireNode", subject: { kind: "gem", id: "Skill" } });
    expect(codes({ ...good, requirements: [node] })).toEqual(["requirement_shape"]);
  });

  it("refuses a requirement on what the player excluded", () => {
    const excluding = {
      ...ctx,
      run: {
        ...ctx.run,
        request: { ...ctx.run.request, exclusions: [{ kind: "gem", id: "Sup1" }] },
      },
    } as unknown as PipelineContext;
    const out = planResearchCheck(excluding, research, settings, ["Support"])(good);
    expect(out.map((f) => f.code)).toEqual(["excluded_entity"]);
  });
});

describe("plan research in the pipeline", () => {
  it("runs only when research is on and S5 has its settings", () => {
    const on = { s9: { research }, s5: { research: settings } } as unknown as StageConfig;
    expect(planResearchEnabled(on)).toBe(true);
    expect(planResearchEnabled({ s9: { research } } as unknown as StageConfig)).toBe(false);
    expect(
      planResearchEnabled({
        s9: { research: { ...research, enabled: false } },
        s5: { research: settings },
      } as unknown as StageConfig),
    ).toBe(false);
  });

  it("is one task with its own key that lists the requirement kinds", () => {
    const spec = planResearchTask(
      ctx,
      { promptVersion: "t", supportGemKinds: ["Support"] } as unknown as StageConfig,
      research,
      settings,
      { key: "a" } as never,
      {},
    );
    expect(spec.key).toBe(S5_RESEARCH_KEY);
    expect((spec.context as { requirementKinds: string[] }).requirementKinds).toContain(
      "linkSupport",
    );
  });

  it("hands its findings to the guide and to the writer of their section", () => {
    const stored = { webAccess: true, findings: [finding("f-a")], requirements: [] };
    const withResults = {
      ...ctx,
      result: (key: string) =>
        key === S5_RESEARCH_KEY
          ? stored
          : key === "S9.research-mechanics"
            ? { webAccess: true, findings: [finding("f-m")] }
            : undefined,
    } as unknown as PipelineContext;
    expect(allFindings(withResults).map((f) => f.id)).toEqual(["f-a", "f-m"]);
    const seen = researchContext(withResults, "mechanics") as { findings: { id: string }[] };
    expect(seen.findings.map((f) => f.id)).toEqual(["f-a", "f-m"]);
  });
});

describe("requirement answers", () => {
  const reqs = [
    primerSupport,
    req({ id: "low", kind: "keepGemLow", subject: { kind: "gem", id: "Primer" } }),
  ];
  const answer = (id: string, status: "met" | "declined", reason: RichText = text("Done.")) =>
    ({ id, status, reason }) as RequirementAnswer;

  it("wants every requirement answered once, and a decline measured", () => {
    expect(answerFindings(reqs, [answer("primer-brake", "met")]).map((f) => f.code)).toEqual([
      "requirement_unanswered",
    ]);
    expect(
      answerFindings(reqs, [
        answer("primer-brake", "met"),
        answer("low", "declined"),
        answer("ghost", "met"),
      ]).map((f) => f.code),
    ).toEqual(["requirement_decline_unmeasured", "requirement_unknown"]);
    expect(
      answerFindings(reqs, [answer("primer-brake", "met"), answer("low", "declined", calcText)]),
    ).toEqual([]);
  });

  const setup = (supports: string[], primerLevel = 1) => [
    { key: "main", role: "main" as const, gem: { gemId: "Skill", level: 5 }, supports: [] },
    {
      key: "primer",
      role: "movement" as const,
      gem: { gemId: "Primer", level: primerLevel },
      supports: supports.map((gemId) => ({ gemId })),
    },
  ];
  const sameSupport = (a: string, b: string) =>
    a === b || (a.startsWith("Sup") && b.startsWith("Sup"));
  const top = () => 10;
  const both = [answer("primer-brake", "met"), answer("low", "met")];

  it("verifies a met support link, also with another tier of the support", () => {
    expect(gemRequirementFindings(reqs, both, setup(["Sup2"]), sameSupport, top)).toEqual([]);
    expect(
      gemRequirementFindings(reqs, both, setup([]), sameSupport, top).map((f) => f.code),
    ).toEqual(["requirement_not_met"]);
  });

  it("verifies that a gem kept low sits below its highest usable level", () => {
    expect(
      gemRequirementFindings(reqs, both, setup(["Sup1"], 10), sameSupport, top).map((f) => f.path),
    ).toEqual(["/requirements/1"]);
    expect([...keptLowGems(reqs, both)]).toEqual(["Primer"]);
    expect([...keptLowGems(reqs, [answer("low", "declined", calcText)])]).toEqual([]);
  });

  it("does not check declined requirements", () => {
    expect(
      gemRequirementFindings(
        reqs,
        [answer("primer-brake", "declined", calcText), answer("low", "declined", calcText)],
        setup([], 10),
        sameSupport,
        top,
      ),
    ).toEqual([]);
  });

  it("turns met node requirements into tree constraints", () => {
    const nodes = [
      req({ id: "n1", kind: "requireNode", subject: { kind: "passiveNode", id: "MainNode" } }),
      req({ id: "n2", kind: "avoidNode", subject: { kind: "passiveNode", id: "Other" } }),
      req({ id: "n3", kind: "avoidNode", subject: { kind: "passiveNode", id: "Third" } }),
    ];
    expect(
      requirementNodes(nodes, [
        answer("n1", "met"),
        answer("n2", "met"),
        answer("n3", "declined", calcText),
      ]),
    ).toEqual({ required: ["MainNode"], forbidden: ["Other"] });
  });
});

describe("roles", () => {
  const skills = [{ role: "main" as const }, { role: "movement" as const }];

  it("wants a setup or a measured gap for every required role", () => {
    expect(roleFindings(["main", "secondary"], skills, []).map((f) => f.code)).toEqual([
      "role_missing",
    ]);
    expect(
      roleFindings(["main", "secondary"], skills, [
        { role: "secondary", reason: text("Not needed.") },
      ]).map((f) => f.code),
    ).toEqual(["role_gap_unmeasured"]);
    expect(
      roleFindings(["main", "secondary"], skills, [{ role: "secondary", reason: calcText }]),
    ).toEqual([]);
  });

  it("refuses a gap for a role the bar has", () => {
    expect(
      roleFindings(["main"], skills, [{ role: "movement", reason: calcText }]).map((f) => f.code),
    ).toEqual(["role_gap_covered"]);
  });
});
