import { diffBuildState, type CalcRequester } from "@astrolabe/calc-client";
import type { BuildState, TreeState } from "@astrolabe/contracts/build";
import type {
  BuildHandle,
  BuildTree,
  CalcResult,
  RespecPlanRequest,
  RespecPlanView,
} from "@astrolabe/contracts/calc";
import type { CharacterClass, PassiveNode } from "@astrolabe/contracts/catalog";
import type { PassiveNodeId } from "@astrolabe/contracts/common";
import { TreeGraph } from "@astrolabe/optimizer";
import { ForgeError } from "../engine/errors.js";
import type { CatalogPort } from "../ports/catalog.js";
import type { Logger } from "../logger.js";
import { planRespec } from "./respec-steps.js";
import type { UpgradeReviewConfig } from "./upgrade-config.js";

/*
 * The respec plan on Path of Building (F-18): the character the player pasted, moved to the tree
 * of a guide stage in steps (see respec-steps.ts for the order). PoB calculates every candidate
 * step to choose the next one, and in full the tree after each step that is kept, so the gain of
 * a step is a measurement. Class, ascendancy, gear, gems and level stay as pasted.
 */

export interface RespecPlanDeps {
  calc: CalcRequester;
  catalog: CatalogPort;
  /** The review's settings: calc profile, weights, `screenChunk` (and the plan's step limit). */
  config: UpgradeReviewConfig;
  logger: Logger;
}

export type RespecPhase = "load" | "plan" | "measure";

export interface RespecRun {
  onProgress?: (phase: RespecPhase, done: number, total: number) => void;
  signal?: AbortSignal;
}

const DEFAULT_ATTRIBUTE_NOTE =
  "Attribute choices and weapon-set assignments of passives you keep stay as they are in your build.";

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** A build state that only carries what the tree diff reads (as the tree editor does). */
function treeOnly(start: BuildTree, tree: TreeState): BuildState {
  return {
    classId: start.classId,
    ...(start.ascendancy === undefined ? {} : { ascendancyId: start.ascendancy.id }),
    level: start.level,
    tree,
    skills: [],
    items: [],
    config: {},
  };
}

export async function planRespecOnPob(
  deps: RespecPlanDeps,
  request: RespecPlanRequest,
  run: RespecRun = {},
): Promise<RespecPlanView> {
  const { calc, catalog, config } = deps;
  const profile = config.calcProfile;
  const progress = run.onProgress ?? (() => undefined);
  const handles: BuildHandle[] = [];
  // A handle that cannot be released is PoB's to clean up; it must not replace the plan.
  const releaseAll = async (): Promise<void> => {
    for (const handle of handles) {
      try {
        await calc.request("build.release", { handle });
      } catch (error) {
        deps.logger.warn("respec plan: build handle not released", {
          handle,
          cause: messageOf(error),
        });
      }
    }
  };
  const load = async (code: string, what: string) => {
    run.signal?.throwIfAborted();
    try {
      const loaded = await calc.request("build.load", { format: "code", payload: code });
      handles.push(loaded.handle);
      const tree = await calc.request("build.describeTree", { handle: loaded.handle });
      return { handle: loaded.handle, warnings: loaded.warnings, tree };
    } catch (cause) {
      if ((cause as { kind?: unknown } | null)?.kind === "build_load_failed") {
        throw new ForgeError(
          "invalid_request",
          `Path of Building could not load ${what}: ${messageOf(cause)}`,
          { cause },
        );
      }
      throw cause;
    }
  };

  try {
    progress("load", 0, 2);
    const character = await load(request.code, "your character");
    progress("load", 1, 2);
    const goalBuild = await load(request.targetCode, "the guide stage's build");
    progress("load", 2, 2);

    const start = character.tree;
    const goalTree = goalBuild.tree;
    if (start.classId !== goalTree.classId) {
      throw new ForgeError(
        "invalid_request",
        `The guide is for ${goalTree.classId} and your character is ${start.classId}; a respec cannot change the class.`,
      );
    }
    if (
      start.ascendancy !== undefined &&
      goalTree.ascendancy !== undefined &&
      start.ascendancy.id !== goalTree.ascendancy.id
    ) {
      throw new ForgeError(
        "invalid_request",
        `The guide is for ${goalTree.ascendancy.name} and your character is ${start.ascendancy.name}; a respec cannot change the ascendancy.`,
      );
    }

    const base = await calc.request("calc.stats", { handle: character.handle, profile });
    const weights = config.weights;
    const missing = Object.keys(weights).filter((m) => base.stats[m] === undefined);
    if (missing.length > 0) {
      throw new ForgeError(
        "calc_unavailable",
        `Path of Building did not report ${missing.join(", ")} for this character, so steps cannot be weighed.`,
      );
    }
    const zero = Object.keys(weights).filter((m) => base.stats[m] === 0);
    if (zero.length > 0) {
      throw new ForgeError(
        "calc_unavailable",
        `Path of Building calculates ${zero.join(", ")} as zero for this character, so steps cannot be weighed against it.`,
      );
    }

    // The main tree of the class, with the ascendancy nodes the character has available.
    const classEntry = catalog.get({ kind: "characterClass", id: start.classId });
    if (classEntry === undefined) {
      throw new ForgeError("invalid_request", `The data release has no class ${start.classId}.`);
    }
    const nodes = catalog.list("passiveNode").map((e) => e.entity as PassiveNode);
    const graph = TreeGraph.build(
      nodes,
      (classEntry.entity as CharacterClass).startNodeId,
      new Set<string>(start.tree.ascendancy),
    );
    const mine = new Map(start.tree.allocated.map((a) => [String(a.nodeId), a]));
    const available = new Set<string>(start.tree.ascendancy);
    const lockedOf = new Map(
      nodes.flatMap((n) =>
        n.unlockedBy?.nodeIds.some((id) => !available.has(id)) === true
          ? ([[String(n.id), n]] as const)
          : [],
      ),
    );
    // Passives of the guide that need an ascendancy the character has not unlocked stay out.
    const theirs = new Map(
      goalTree.tree.allocated
        .filter((a) => !lockedOf.has(String(a.nodeId)))
        .map((a) => [String(a.nodeId), a]),
    );
    const leftOut = goalTree.tree.allocated.length - theirs.size;
    const unknown = [...mine.keys(), ...theirs.keys()].filter((id) => !graph.has(id));
    if (unknown.length > 0) {
      throw new ForgeError(
        "invalid_request",
        `${String(unknown.length)} passives of the two builds are not in this game version's tree (${unknown.slice(0, 3).join(", ")}), so no plan can be made.`,
      );
    }

    const stateOf = (tree: ReadonlySet<string>): TreeState => ({
      allocated: [...tree].sort().map((id) => {
        const node = mine.get(id) ?? theirs.get(id);
        if (node === undefined) throw new Error(`Passive ${id} is in neither build`);
        return node;
      }),
      ascendancy: start.tree.ascendancy,
    });
    const opsOf = (tree: ReadonlySet<string>) =>
      diffBuildState(treeOnly(start, start.tree), treeOnly(start, stateOf(tree)));
    const metrics = Object.keys(weights);
    // Weighted outputs as shares of the character's own, so the weights compare like with like.
    const scoreOf = (stat: (metric: string) => number): number =>
      metrics.reduce(
        (sum, m) => sum + (weights[m] as number) * (stat(m) / (base.stats[m] as number)),
        0,
      );

    const planned = await planRespec({
      graph,
      current: new Set(mine.keys()),
      goal: new Set(theirs.keys()),
      unspent: request.unspentPoints,
      maxSteps: config.respecMaxSteps,
      ...(run.signal === undefined ? {} : { signal: run.signal }),
      onMeasured: (n) => progress("plan", n, n),
      score: async (trees) => {
        const out: (number | undefined)[] = [];
        for (let at = 0; at < trees.length; at += config.screenChunk) {
          run.signal?.throwIfAborted();
          const chunk = trees.slice(at, at + config.screenChunk);
          const answer = await calc.request("calc.evalBatch", {
            handle: character.handle,
            profile,
            metrics,
            candidates: chunk.map((tree, i) => ({ key: String(i), ops: opsOf(tree) })),
          });
          chunk.forEach((_, i) => {
            const entry = answer.results.find((r) => r.key === String(i));
            if (entry?.ok !== true) {
              deps.logger.info("respec plan: a candidate tree was not calculated", {
                reason: entry?.ok === false ? entry.error.kind : "no answer",
              });
              out.push(undefined);
              return;
            }
            // A weighted output PoB left out of the change is a candidate it did not calculate.
            if (metrics.some((m) => entry.deltas[m] === undefined)) {
              deps.logger.info("respec plan: a candidate tree lacked a weighted output");
              out.push(undefined);
              return;
            }
            out.push(scoreOf((m) => (base.stats[m] as number) + (entry.deltas[m] as number)));
          });
        }
        return out;
      },
    });

    // Full calculation of the tree after every kept step, and of the goal tree.
    const measureTree = async (tree: ReadonlySet<string>): Promise<CalcResult> => {
      run.signal?.throwIfAborted();
      const ops = opsOf(tree);
      if (ops.length === 0) return base;
      const patched = await calc.request("build.applyPatch", { handle: character.handle, ops });
      handles.push(patched.handle);
      if (patched.warnings.length > 0) {
        throw new ForgeError(
          "calc_unavailable",
          `Path of Building did not take a tree of the plan as given: ${patched.warnings.join("; ")}`,
        );
      }
      const stats = await calc.request("calc.stats", { handle: patched.handle, profile });
      // The plan can have many steps: give the handle back now, not when the plan is done.
      await calc.request("build.release", { handle: patched.handle }).then(
        () => handles.splice(handles.indexOf(patched.handle), 1),
        (error: unknown) =>
          deps.logger.warn("respec plan: build handle not released", {
            handle: patched.handle,
            cause: messageOf(error),
          }),
      );
      return stats;
    };
    const total = planned.steps.length + 1;
    let previous = scoreOf((m) => base.stats[m] as number);
    const steps: RespecPlanView["steps"] = [];
    for (const [i, step] of planned.steps.entries()) {
      progress("measure", i, total);
      const result = await measureTree(step.tree);
      const score = scoreOf((m) => {
        const value = result.stats[m];
        if (value === undefined) {
          throw new ForgeError(
            "calc_unavailable",
            `Path of Building did not report ${m} after step ${String(i + 1)}.`,
          );
        }
        return value;
      });
      steps.push({
        remove: step.remove as PassiveNodeId[],
        add: step.add as PassiveNodeId[],
        pointsLeft: step.pointsLeft,
        result,
        gain: score - previous,
      });
      previous = score;
    }
    progress("measure", planned.steps.length, total);
    const goal = await measureTree(new Set(theirs.keys()));
    progress("measure", total, total);

    const notes: string[] = [DEFAULT_ATTRIBUTE_NOTE];
    if (goalTree.ascendancy !== undefined) {
      notes.push(
        "The guide's ascendancy points are not part of this plan; yours stay as they are.",
      );
    }
    if (leftOut > 0) {
      notes.push(
        `${String(leftOut)} passives of the guide need an ascendancy you have not unlocked and are left out.`,
      );
    }
    const meta = await calc.request("meta.version", {});
    return {
      pobVersion: meta.pobVersion,
      dataReleaseId: meta.dataReleaseId,
      calcProfile: profile,
      weights,
      character: {
        classId: start.classId,
        ...(start.ascendancy === undefined ? {} : { ascendancyId: start.ascendancy.id }),
        level: start.level,
      },
      unspentPoints: request.unspentPoints,
      loadWarnings: [...character.warnings, ...goalBuild.warnings],
      start: base,
      goal,
      differs: {
        add: [...theirs.keys()].filter((id) => !mine.has(id)).sort() as PassiveNodeId[],
        remove: [...mine.keys()].filter((id) => !theirs.has(id)).sort() as PassiveNodeId[],
      },
      steps,
      ...(planned.remaining === undefined
        ? {}
        : {
            remaining: {
              remove: planned.remaining.remove as PassiveNodeId[],
              add: planned.remaining.add as PassiveNodeId[],
              reason: planned.remaining.reason,
            },
          }),
      notes,
    };
  } finally {
    await releaseAll();
  }
}
