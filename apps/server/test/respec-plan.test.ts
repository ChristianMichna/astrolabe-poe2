import { describe, expect, it } from "vitest";
import type { CalcRequester } from "@astrolabe/calc-client";
import { PassiveNode } from "@astrolabe/contracts";
import { RespecPlanView } from "@astrolabe/contracts/calc";
import { ForgeError } from "../src/engine/errors.js";
import { createMemoryLogger } from "../src/logger.js";
import type { CatalogPort } from "../src/ports/catalog.js";
import { planRespecOnPob } from "../src/review/respec-plan.js";
import type { UpgradeReviewConfig } from "../src/review/upgrade-config.js";

/*
 * A stand-in Path of Building (invented passives and values): CombinedDPS is 100 plus the value of
 * every allocated passive. The test checks how the plan uses the engine, not game numbers.
 */

const EDGES: [string, string][] = [
  ["start", "a"],
  ["a", "b"],
  ["start", "p"],
  ["p", "q"],
];
const VALUE: Record<string, number> = { a: 1, b: 1, p: 30, q: 30 };
const ids = [...new Set(["start", ...EDGES.flat()])];
const nodes = ids.map((id, i) =>
  PassiveNode.parse({
    id,
    name: `node ${id}`,
    kind: "fixture-kind",
    stats: [],
    position: { groupId: "g", orbit: 0, orbitIndex: i },
    connections: EDGES.flatMap(([x, y]) => (x === id ? [y] : [])),
    classStartFor: id === "start" ? ["fixture-class"] : [],
  }),
);
const catalog = {
  get: (ref: { kind: string }) =>
    ref.kind === "characterClass"
      ? { entity: { id: "fixture-class", startNodeId: "start" } }
      : undefined,
  list: () => nodes.map((entity) => ({ entity })),
} as unknown as CatalogPort;

const config = {
  calcProfile: "default",
  weights: { CombinedDPS: 1 },
  guards: [],
  maxCandidates: 10,
  screenChunk: 4,
  maxMeasured: 2,
  maxPathSteps: 5,
  respecMaxSteps: 24,
} as UpgradeReviewConfig;

const tree = (allocated: string[], classId = "fixture-class") => ({
  classId,
  level: 50,
  tree: { allocated: allocated.map((nodeId) => ({ nodeId, weaponSet: 0 })), ascendancy: [] },
});

function engine(builds: Record<string, ReturnType<typeof tree>>) {
  const released: string[] = [];
  const handles = new Map<string, Set<string>>();
  const codeOf = new Map<string, string>();
  let next = 0;
  const statsOf = (handle: string, profile = "default") => ({
    calcId: `calc-${handle}`,
    pobVersion: "v1.2.3",
    dataReleaseId: "poe2-9.8.7+r3",
    calcProfile: profile,
    inputHash: "a".repeat(64),
    computedAt: "2026-01-01T00:00:00Z",
    stats: {
      CombinedDPS:
        100 + [...(handles.get(handle) ?? [])].reduce((s, id) => s + (VALUE[id] ?? 0), 0),
    },
    warnings: [],
    unsupportedMods: [],
  });
  const apply = (from: Set<string>, ops: { op: string; nodeIds?: string[] }[]) => {
    const out = new Set(from);
    for (const op of ops) {
      for (const id of op.nodeIds ?? []) {
        if (op.op === "allocateNodes") out.add(id);
        if (op.op === "deallocateNodes") out.delete(id);
      }
    }
    return out;
  };
  const requester = {
    request: (method: string, params: Record<string, unknown>) => {
      switch (method) {
        case "build.load": {
          const handle = `h${String(next++)}`;
          const build = builds[params["payload"] as string];
          if (build === undefined) {
            return Promise.reject(
              Object.assign(new Error("bad code"), { kind: "build_load_failed" }),
            );
          }
          handles.set(handle, new Set(build.tree.allocated.map((a) => a.nodeId)));
          codeOf.set(handle, params["payload"] as string);
          return Promise.resolve({ handle, warnings: [] });
        }
        case "build.describeTree": {
          const handle = params["handle"] as string;
          const code = codeOf.get(handle);
          const build = code === undefined ? undefined : builds[code];
          return Promise.resolve(build ?? tree([...(handles.get(handle) ?? [])]));
        }
        case "calc.stats":
          return Promise.resolve(statsOf(params["handle"] as string));
        case "calc.evalBatch": {
          const base = handles.get(params["handle"] as string) ?? new Set<string>();
          const baseDps = statsOf(params["handle"] as string).stats.CombinedDPS;
          const candidates = params["candidates"] as { key: string; ops: never[] }[];
          return Promise.resolve({
            base: statsOf(params["handle"] as string),
            results: candidates.map((c) => {
              const now = apply(base, c.ops);
              const dps = 100 + [...now].reduce((s, id) => s + (VALUE[id] ?? 0), 0);
              return { key: c.key, ok: true, calcId: "x", deltas: { CombinedDPS: dps - baseDps } };
            }),
          });
        }
        case "build.applyPatch": {
          const handle = `h${String(next++)}`;
          handles.set(
            handle,
            apply(handles.get(params["handle"] as string) ?? new Set(), params["ops"] as never[]),
          );
          return Promise.resolve({ handle, warnings: [] });
        }
        case "build.release":
          released.push(params["handle"] as string);
          return Promise.resolve({});
        case "meta.version":
          return Promise.resolve({ pobVersion: "v1.2.3", dataReleaseId: "poe2-9.8.7+r3" });
        default:
          return Promise.reject(new Error(`unexpected ${method}`));
      }
    },
  } as unknown as CalcRequester;
  return { requester, released };
}

const deps = (requester: CalcRequester) => ({
  calc: requester,
  catalog,
  config,
  logger: createMemoryLogger(),
});

describe("planRespecOnPob", () => {
  it("plans the steps to the guide tree, measures each in full and releases every handle", async () => {
    const { requester, released } = engine({
      char: tree(["a", "b"]),
      goal: tree(["p", "q", "x"].slice(0, 2)),
    });
    const view = await planRespecOnPob(deps(requester), {
      code: "char",
      targetCode: "goal",
      unspentPoints: 0,
    });
    expect(RespecPlanView.safeParse(view).success).toBe(true);
    expect(view.remaining).toBeUndefined();
    expect(view.differs).toEqual({ add: ["p", "q"], remove: ["a", "b"] });
    expect(view.steps.length).toBeGreaterThan(0);
    // The goal tree scores 160 against the character's 102; the steps climb to it.
    expect(view.start.stats["CombinedDPS"]).toBe(102);
    expect(view.goal.stats["CombinedDPS"]).toBe(160);
    expect(view.steps.at(-1)?.result.stats["CombinedDPS"]).toBe(160);
    // The gains add up to the whole change, in shares of the pasted build.
    const total = view.steps.reduce((sum, s) => sum + s.gain, 0);
    expect(total).toBeCloseTo((160 - 102) / 102, 6);
    expect(released.length).toBeGreaterThanOrEqual(2);
  });

  it("refuses a guide of another class and names both", async () => {
    const { requester } = engine({ char: tree(["a"]), goal: tree(["p"], "other-class") });
    const failure = planRespecOnPob(deps(requester), {
      code: "char",
      targetCode: "goal",
      unspentPoints: 0,
    });
    await expect(failure).rejects.toBeInstanceOf(ForgeError);
    await expect(failure).rejects.toThrow(/another|cannot change the class/);
  });

  it("says what Path of Building could not load", async () => {
    const { requester } = engine({ goal: tree(["p"]) });
    await expect(
      planRespecOnPob(deps(requester), { code: "nope", targetCode: "goal", unspentPoints: 0 }),
    ).rejects.toThrow(/could not load your character/);
  });
});
