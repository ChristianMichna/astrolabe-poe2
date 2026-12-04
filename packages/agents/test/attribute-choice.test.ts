import { describe, expect, it, vi } from "vitest";
import { BuildState, type CalcOutcome } from "@astrolabe/contracts/build";
import type { CalcProfileId, PassiveNodeId } from "@astrolabe/contracts/common";
import { StageConfig } from "../src/config.js";
import {
  assignAttributes,
  attributeGrants,
  chooseAttributes,
  type AttributeChoiceConfig,
} from "../src/attribute-choice.js";
import type { PipelineContext } from "../src/pipeline.js";
import type { CalcPort, CatalogPort, ProgressionRequest } from "../src/ports.js";
import { stagesJob } from "../src/stages/s6-progression.js";
import { treeJob, type GemSetupSubmission } from "../src/stages/s5-target.js";

// Fantasy attribute names and numbers: only the logic is under test, nothing of the game.
const attributes = [
  { id: "str", have: "FixStr", need: "FixReqStr" },
  { id: "dex", have: "FixDex", need: "FixReqDex" },
  { id: "int", have: "FixInt", need: "FixReqInt" },
];
const nodeConfig = { kind: "fix_attr_node", grantPattern: "^\\+(\\d+) to any fix attribute$" };
const config: AttributeChoiceConfig = { attributes, attributeNodes: nodeConfig };
const id = (s: string) => s as PassiveNodeId;
const state = (nodes: { nodeId: string; attribute?: "str" | "dex" | "int" }[]): BuildState =>
  BuildState.parse({
    classId: "FixClassA",
    level: 10,
    tree: { allocated: nodes },
    skills: [],
    items: [],
  });
const choices = (s: BuildState) => s.tree.allocated.map((n) => n.attribute ?? null);

describe("assignAttributes", () => {
  const grants = new Map([
    [id("a1"), 5],
    [id("a2"), 5],
    [id("a3"), 5],
  ]);
  const three = state([{ nodeId: "a1" }, { nodeId: "a2" }, { nodeId: "a3" }, { nodeId: "p" }]);

  it("takes the unchosen nodes out of Strength and covers the largest deficit first", () => {
    // 15 of the 30 Str come from the three nodes PoB counted as Str; Int is 20 short
    const out = assignAttributes({
      state: three,
      stats: { FixStr: 30, FixDex: 0, FixInt: 0, FixReqStr: 10, FixReqInt: 20 },
      attributes,
      grants,
    });
    expect(choices(out)).toEqual(["int", "int", "int", null]);
  });

  it("keeps Strength where it is short once the nodes are taken out", () => {
    const out = assignAttributes({
      state: three,
      stats: { FixStr: 20, FixDex: 0, FixInt: 0, FixReqStr: 20, FixReqInt: 10 },
      attributes,
      grants,
    });
    // Str without the nodes: 5 (deficit 15); Int deficit 10 -> str, str, then int 10 vs str 5 -> int
    expect(choices(out)).toEqual(["str", "str", "int", null]);
  });

  it("gives leftover nodes to the highest requirement, and none when nothing is required", () => {
    const covered = assignAttributes({
      state: three,
      stats: { FixStr: 99, FixInt: 99, FixDex: 99, FixReqStr: 10, FixReqDex: 40, FixReqInt: 20 },
      attributes,
      grants,
    });
    expect(choices(covered)).toEqual(["dex", "dex", "dex", null]);
    const free = assignAttributes({ state: three, stats: { FixStr: 15 }, attributes, grants });
    expect(free).toBe(three);
  });

  it("keeps existing choices and counts them as they are", () => {
    const mixed = state([{ nodeId: "a1", attribute: "dex" }, { nodeId: "a2" }]);
    const out = assignAttributes({
      state: mixed,
      stats: { FixStr: 5, FixDex: 5, FixInt: 0, FixReqInt: 5 },
      attributes,
      grants,
    });
    expect(choices(out)).toEqual(["dex", "int"]);
    expect(mixed.tree.allocated[1]?.attribute).toBeUndefined();
  });

  it("is deterministic and larger grants go first", () => {
    const g = new Map([
      [id("small"), 5],
      [id("big"), 10],
    ]);
    const s = state([{ nodeId: "small" }, { nodeId: "big" }]);
    const stats = { FixStr: 15, FixInt: 0, FixReqInt: 10 };
    const a = assignAttributes({ state: s, stats, attributes, grants: g });
    // Str is 0 without the two nodes, Int is 10 short: the big node covers it, the rest follows the highest requirement
    expect(choices(a)).toEqual(["int", "int"]);
    expect(assignAttributes({ state: s, stats, attributes, grants: g })).toEqual(a);
  });
});

const node = (nodeId: string, kind: string, text: string) => ({
  kind: "passiveNode",
  id: nodeId,
  entity: { id: nodeId, kind, stats: [{ text }] },
});
const catalog = {
  get: ({ id: nodeId }: { id: string }) =>
    ({
      a1: node("a1", "fix_attr_node", "+5 to any fix attribute"),
      a2: node("a2", "fix_attr_node", "+5 to any fix attribute"),
      a3: node("a3", "fix_attr_node", "+10 to any fix attribute"),
      p: node("p", "fix_small", "+5 to any fix attribute"),
      q: node("q", "fix_attr_node", "something else"),
    })[nodeId],
} as unknown as CatalogPort;

/** A deterministic stand-in for the engine: attribute nodes count as Str unless chosen. */
function fakeCalc() {
  const results = new Map<string, Record<string, number>>();
  const calculate = vi.fn<CalcPort["calculate"]>((input) => {
    const stats: Record<string, number> = {
      FixStr: 10,
      FixDex: 10,
      FixInt: 10,
      FixReqInt: 40,
      FixReqStr: 10,
    };
    const key = { str: "FixStr", dex: "FixDex", int: "FixInt" } as const;
    for (const n of input.state.tree.allocated) {
      const grant = ({ a1: 5, a2: 5, a3: 10 } as Record<string, number>)[n.nodeId];
      if (grant !== undefined)
        stats[key[n.attribute ?? "str"]] = (stats[key[n.attribute ?? "str"]] ?? 0) + grant;
    }
    const out: Record<string, CalcOutcome> = {};
    for (const profile of input.profiles) {
      const calcId = `${profile}-${JSON.stringify(input.state.tree.allocated)}`;
      results.set(calcId, stats);
      out[profile] = { status: "ok", calcId } as CalcOutcome;
    }
    return Promise.resolve(out as Record<CalcProfileId, CalcOutcome>);
  });
  const port = {
    engine: "fake",
    calculate,
    getResult: (calcId: string) =>
      Promise.resolve(results.has(calcId) ? ({ stats: results.get(calcId) } as never) : undefined),
  } as unknown as CalcPort;
  return { port, calculate };
}

const ctxOf = (calc: CalcPort) =>
  ({ calc, catalog, run: { request: {} } }) as unknown as PipelineContext;
const measure = async (calc: CalcPort, s: BuildState) => ({
  state: s,
  calcs: await calc.calculate({ state: s, profiles: ["p1" as CalcProfileId] }),
});

describe("attributeGrants", () => {
  it("reads the kind and the points from the catalog, not a constant", () => {
    const grants = attributeGrants(
      { catalog },
      nodeConfig,
      state([
        { nodeId: "a1" },
        { nodeId: "a3" },
        { nodeId: "p" },
        { nodeId: "q" },
        { nodeId: "x" },
      ]),
    );
    expect([...grants]).toEqual([
      ["a1", 5],
      ["a3", 10],
    ]);
  });
});

describe("chooseAttributes", () => {
  const start = state([{ nodeId: "a1" }, { nodeId: "a2" }, { nodeId: "a3" }, { nodeId: "p" }]);

  it("calculates the unchanged state once, then again with the choices", async () => {
    const { port, calculate } = fakeCalc();
    const before = await measure(port, start);
    const callsBefore = calculate.mock.calls.length;
    const out = await chooseAttributes(ctxOf(port), config, before);
    // Int need 40, has 10: all three nodes (20 points) go to Int
    expect(choices(out.state)).toEqual(["int", "int", "int", null]);
    expect(calculate.mock.calls.length - callsBefore).toBe(1);
    const outcome = Object.values(out.calcs)[0];
    const stats = await port.getResult(outcome?.status === "ok" ? outcome.calcId : ("" as never));
    expect(stats?.stats).toMatchObject({ FixStr: 10, FixInt: 30 });
  });

  it("leaves a state without attribute nodes, without config or already chosen untouched", async () => {
    const { port, calculate } = fakeCalc();
    const plain = await measure(port, state([{ nodeId: "p" }]));
    const calls = calculate.mock.calls.length;
    expect(await chooseAttributes(ctxOf(port), config, plain)).toBe(plain);
    const withNodes = await measure(port, start);
    expect(await chooseAttributes(ctxOf(port), { attributes }, withNodes)).toBe(withNodes);
    expect(calculate.mock.calls.length).toBe(calls + 1);
    // stored results from before the feature (no choices) are valid input
    expect(StageConfig.shape.attributeNodes.safeParse(undefined).success).toBe(true);
  });

  it("does not guess when the state has no usable measurement", async () => {
    const { port } = fakeCalc();
    const failed = {
      state: start,
      calcs: { p1: { status: "failed", error: { code: "x", message: "m" } } } as never,
    };
    expect(await chooseAttributes(ctxOf(port), config, failed)).toBe(failed);
  });

  it("carries a choice of an earlier stage and measures the stage with it", async () => {
    const { port } = fakeCalc();
    const carried = new Map([[id("a1"), "dex" as const]]);
    const out = await chooseAttributes(ctxOf(port), config, await measure(port, start), carried);
    expect(out.state.tree.allocated[0]?.attribute).toBe("dex");
    expect(choices(out.state).slice(1, 3)).toEqual(["int", "int"]);
  });
});

describe("S6 and S5 jobs", () => {
  it("S6 stages keep the choice of the stage before", async () => {
    const { port } = fakeCalc();
    const early = await measure(port, state([{ nodeId: "a3" }]));
    const late = await measure(port, state([{ nodeId: "a3" }, { nodeId: "a1" }, { nodeId: "a2" }]));
    // Like the server: each measured stage is finished in order before it is kept.
    const optimizeProgression = vi.fn(async (input: ProgressionRequest) => {
      const out = [];
      for (const [key, order, measured] of [
        ["early", ["a3"], early],
        ["late", ["a1"], late],
      ] as const) {
        const finished =
          input.finishStage === undefined ? measured : await input.finishStage(measured);
        out.push({ key, allocationOrder: [...order], respecs: [], unspent: 0, ...finished });
      }
      return out;
    });
    const step = stagesJob(
      { ...ctxOf(port), progression: { optimizeProgression } } as never,
      {
        stages: [],
        ascendancyUnlocks: [],
        calcProfiles: [],
        objective: { weights: {}, floors: {}, floorsFromMetrics: {} },
      },
      {} as never,
      {} as never,
      {} as never,
      config,
    );
    if (step.kind !== "job") throw new Error("expected a job");
    const stored = (await step.run({ run: { request: {} } } as never)) as unknown as {
      key: string;
      state: BuildState;
    }[];
    expect(stored.map((s) => choices(s.state))).toEqual([["int"], ["int", "int", "int"]]);
  });

  it("S5 target tree gets its choices before it is stored", async () => {
    const { port } = fakeCalc();
    const tree = await measure(port, state([{ nodeId: "a1" }, { nodeId: "a3" }]));
    const optimizeTree = vi.fn(() => Promise.resolve(tree));
    const step = treeJob(
      { ...ctxOf(port), target: { optimizeTree } } as never,
      { passivePoints: 2 } as never,
      {} as never,
      {} as never,
      { skeleton: state([]) } as never,
      { skills: [], rationale: [] } as unknown as GemSetupSubmission,
      undefined,
      config,
    );
    if (step.kind !== "job") throw new Error("expected a job");
    const stored = (await step.run({ run: { request: {} } } as never)) as unknown as {
      state: BuildState;
    };
    expect(choices(stored.state)).toEqual(["int", "int"]);
  });
});
