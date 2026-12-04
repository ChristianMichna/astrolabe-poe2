import { createHash } from "node:crypto";
import { diffBuildState } from "@astrolabe/calc-client";
import type { BuildState, TreeState } from "@astrolabe/contracts/build";
import type {
  BuildHandle,
  BuildTree,
  CalcResult,
  TreeEditorRequest,
  TreeEditorView,
} from "@astrolabe/contracts/calc";
import type { CalcProfileId } from "@astrolabe/contracts/common";
import type { Logger } from "../logger.js";
import type { CalcRequester } from "./pob-calc.js";

/*
 * The free tree editor (F-06): a pasted build with another tree, calculated by Path of Building,
 * and PoB's power report for every passive. The pasted build is loaded once and kept for the
 * next edits; the edited trees are patches of it. Every number comes from PoB.
 */

/**
 * Loaded pasted builds and edited trees kept for the next request. The page asks for the stats
 * and then for the power report of the same tree, and edits one build at a time.
 */
const KEPT_BUILDS = 4;
const KEPT_TREES = 4;

/** The tree editor could not do what was asked; `kind` says whose problem it is. */
export class TreeEditorError extends Error {
  constructor(
    readonly kind: "invalid_tree" | "invalid_request" | "engine",
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

export interface TreeEditorOptions {
  pool: CalcRequester;
  /** The calc profiles the editor offers; the first is the default. */
  profiles: readonly CalcProfileId[];
  logger: Logger;
}

interface LoadedBuild {
  handle: BuildHandle;
  warnings: string[];
  start: BuildTree;
}

/** Map that forgets its oldest entry beyond `limit` and hands it to `drop`. */
class Kept<V> {
  private readonly entries = new Map<string, Promise<V>>();
  constructor(
    private readonly limit: number,
    private readonly drop: (value: V) => Promise<void>,
  ) {}

  get(key: string, make: () => Promise<V>): Promise<V> {
    const hit = this.entries.get(key);
    if (hit !== undefined) {
      // most recently used last
      this.entries.delete(key);
      this.entries.set(key, hit);
      return hit;
    }
    const made = make();
    this.entries.set(key, made);
    // a failure is not kept: the next request tries again
    made.catch(() => {
      if (this.entries.get(key) === made) this.entries.delete(key);
    });
    while (this.entries.size > this.limit) {
      const [oldKey, old] = this.entries.entries().next().value as [string, Promise<V>];
      this.entries.delete(oldKey);
      old.then(this.drop, () => undefined);
    }
    return made;
  }

  async clear(): Promise<void> {
    const all = [...this.entries.values()];
    this.entries.clear();
    for (const settled of await Promise.allSettled(all)) {
      if (settled.status === "fulfilled") await this.drop(settled.value);
    }
  }
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The same tree in a stable form: sorted passives with weapon set and attribute choice. */
function treeKey(tree: TreeState): string {
  const main = [...tree.allocated]
    .map((a) => `${a.nodeId}:${String(a.weaponSet)}:${a.attribute ?? ""}`)
    .sort();
  const asc = [...tree.ascendancy].map(String).sort();
  return `${main.join(",")}|${asc.join(",")}`;
}

/** Passives without the attribute choice, which PoB reports only where it is set. */
function passiveSet(tree: TreeState): string {
  const main = tree.allocated.map((a) => `${a.nodeId}:${String(a.weaponSet)}`).sort();
  return `${main.join(",")}|${[...tree.ascendancy].map(String).sort().join(",")}`;
}

/** A build state that only carries what the tree diff reads. */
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

export class TreeEditor {
  private readonly builds: Kept<LoadedBuild>;
  private readonly trees: Kept<{ handle: BuildHandle; tree: TreeState; owned: boolean }>;

  constructor(private readonly options: TreeEditorOptions) {
    if (options.profiles.length === 0) throw new Error("The tree editor needs a calc profile");
    this.builds = new Kept(KEPT_BUILDS, (b) => this.release(b.handle));
    this.trees = new Kept(KEPT_TREES, (t) =>
      t.owned ? this.release(t.handle) : Promise.resolve(),
    );
  }

  /** Frees a PoB build; a failure is logged, the caller's own error (if any) stays the one thrown. */
  private async release(handle: BuildHandle): Promise<void> {
    try {
      await this.options.pool.request("build.release", { handle });
    } catch (error) {
      this.options.logger.error("could not release a tree editor build", { error });
    }
  }

  async calc(request: TreeEditorRequest): Promise<TreeEditorView> {
    const profile = request.profile ?? this.options.profiles[0];
    if (profile === undefined || !this.options.profiles.includes(profile)) {
      throw new TreeEditorError(
        "invalid_request",
        `The tree editor does not calculate with the profile ${String(request.profile)}.`,
      );
    }
    const codeKey = sha256(request.code);
    const build = await this.builds.get(codeKey, () => this.load(request.code));
    const wanted = request.tree ?? build.start.tree;
    const edited = await this.trees.get(`${codeKey}|${treeKey(wanted)}`, () =>
      this.edit(build, wanted),
    );
    const meta = await this.options.pool.request("meta.version", {});
    const result: CalcResult = await this.options.pool.request("calc.stats", {
      handle: edited.handle,
      profile,
    });
    const metrics = request.metrics.filter((m) => result.stats[m] !== undefined);
    const missingMetrics = request.metrics.filter((m) => result.stats[m] === undefined);
    const view: TreeEditorView = {
      pobVersion: meta.pobVersion,
      dataReleaseId: meta.dataReleaseId,
      profiles: [...this.options.profiles],
      loadWarnings: build.warnings,
      start: build.start,
      tree: edited.tree,
      result,
      missingMetrics,
    };
    if (!request.power) return view;
    if (metrics.length === 0) {
      throw new TreeEditorError(
        "invalid_request",
        "Path of Building reports none of the asked stats for this build.",
      );
    }
    const power = await this.options.pool.request("calc.treePower", {
      handle: edited.handle,
      profile,
      metrics,
    });
    if (power.base.calcId !== result.calcId) {
      // both describe the same build state and profile; anything else is an engine fault
      throw new TreeEditorError(
        "engine",
        "Path of Building's power report belongs to another calculation than the stats.",
      );
    }
    return { ...view, power: { max: power.max, nodes: power.nodes } };
  }

  /** Releases the kept builds; call when the server shuts down. */
  async close(): Promise<void> {
    await this.trees.clear();
    await this.builds.clear();
  }

  private async load(code: string): Promise<LoadedBuild> {
    let loaded;
    try {
      loaded = await this.options.pool.request("build.load", { format: "code", payload: code });
    } catch (cause) {
      if ((cause as { kind?: unknown } | null)?.kind === "build_load_failed") {
        throw new TreeEditorError(
          "invalid_request",
          `Path of Building could not load this build: ${cause instanceof Error ? cause.message : String(cause)}`,
          { cause },
        );
      }
      throw cause;
    }
    try {
      const start = await this.options.pool.request("build.describeTree", {
        handle: loaded.handle,
      });
      return { handle: loaded.handle, warnings: loaded.warnings, start };
    } catch (error) {
      await this.release(loaded.handle);
      throw error;
    }
  }

  /** The loaded build with `tree`: a patch of it, checked against what PoB holds afterwards. */
  private async edit(
    build: LoadedBuild,
    tree: TreeState,
  ): Promise<{ handle: BuildHandle; tree: TreeState; owned: boolean }> {
    let ops;
    try {
      ops = diffBuildState(treeOnly(build.start, build.start.tree), treeOnly(build.start, tree));
    } catch (cause) {
      throw new TreeEditorError(
        "invalid_tree",
        cause instanceof Error ? cause.message : "The tree cannot be applied.",
        { cause },
      );
    }
    if (ops.length === 0) return { handle: build.handle, tree: build.start.tree, owned: false };
    let patched;
    try {
      patched = await this.options.pool.request("build.applyPatch", { handle: build.handle, ops });
    } catch (cause) {
      if ((cause as { kind?: unknown } | null)?.kind === "invalid_params") {
        throw new TreeEditorError(
          "invalid_tree",
          `Path of Building cannot allocate this tree: ${cause instanceof Error ? cause.message : String(cause)}`,
          { cause },
        );
      }
      throw cause;
    }
    try {
      if (patched.warnings.length > 0) {
        throw new TreeEditorError(
          "invalid_tree",
          `Path of Building did not take the tree as asked: ${patched.warnings.join("; ")}`,
        );
      }
      const held = await this.options.pool.request("build.describeTree", {
        handle: patched.handle,
      });
      if (passiveSet(held.tree) !== passiveSet(tree)) {
        throw new TreeEditorError(
          "invalid_tree",
          "Path of Building holds another tree than the one asked for.",
        );
      }
      return { handle: patched.handle, tree: held.tree, owned: true };
    } catch (error) {
      await this.release(patched.handle);
      throw error;
    }
  }
}
