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

/** PoB's attribute for an attribute passive without a choice (Strength), as calc-client assumes. */
const DEFAULT_ATTRIBUTE = "str";

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The same tree in a stable form: sorted passives with weapon set and attribute choice. */
function treeKey(tree: TreeState): string {
  const main = [...tree.allocated]
    .map((a) => `${a.nodeId}:${String(a.weaponSet)}:${a.attribute ?? DEFAULT_ATTRIBUTE}`)
    .sort();
  const asc = [...tree.ascendancy].map(String).sort();
  return `${main.join(",")}|${asc.join(",")}`;
}

/** Passives without the attribute choice, which PoB reports only where it is set. */
function passiveSet(tree: TreeState): string {
  const main = tree.allocated.map((a) => `${a.nodeId}:${String(a.weaponSet)}`).sort();
  return `${main.join(",")}|${[...tree.ascendancy].map(String).sort().join(",")}`;
}

/**
 * Attribute choices, with PoB's default (Strength) where none is given: PoB reports a choice only
 * where it is set, and a node without one counts as Strength (see calc-client's tree diff).
 */
function attributes(tree: TreeState): string {
  return tree.allocated
    .map((a) => `${a.nodeId}:${a.attribute ?? DEFAULT_ATTRIBUTE}`)
    .sort()
    .join(",");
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

/** How often a request takes a kept build again when it was dropped right before it was used. */
const LEASE_ATTEMPTS = 3;

export class TreeEditor {
  private readonly builds: Kept<LoadedBuild>;
  private readonly trees: Kept<{ handle: BuildHandle; tree: TreeState }>;
  /** Requests using a handle now; a dropped handle is freed only when none uses it. */
  private readonly leases = new Map<BuildHandle, number>();
  /** Dropped from the cache while in use: freed when the last request lets go of it. */
  private readonly retired = new Set<BuildHandle>();
  /** Freed handles; a request that finds one takes the build again. */
  private readonly freed = new Set<BuildHandle>();

  constructor(private readonly options: TreeEditorOptions) {
    if (options.profiles.length === 0) throw new Error("The tree editor needs a calc profile");
    this.builds = new Kept(KEPT_BUILDS, (b) => this.retire(b.handle));
    this.trees = new Kept(KEPT_TREES, (t) => this.retire(t.handle));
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
    const leased: BuildHandle[] = [];
    try {
      for (let attempt = 1; attempt <= LEASE_ATTEMPTS; attempt++) {
        const build = await this.builds.get(codeKey, () => this.load(request.code));
        if (!this.lease(build.handle, leased)) continue;
        const wanted = request.tree ?? build.start.tree;
        const edited = await this.editedOf(codeKey, build, wanted);
        if (edited !== undefined && !this.lease(edited.handle, leased)) continue;
        return await this.measure(
          request,
          profile,
          build,
          edited ?? { handle: build.handle, tree: build.start.tree },
        );
      }
      throw new TreeEditorError(
        "engine",
        "The tree editor's builds were replaced while this request used them.",
      );
    } finally {
      for (const handle of leased) this.unlease(handle);
    }
  }

  /** The patched build of `wanted`, kept for the next request; undefined = the build as pasted. */
  private editedOf(
    codeKey: string,
    build: LoadedBuild,
    wanted: TreeState,
  ): Promise<{ handle: BuildHandle; tree: TreeState } | undefined> {
    if (treeKey(wanted) === treeKey(build.start.tree)) return Promise.resolve(undefined);
    return this.trees.get(`${codeKey}|${treeKey(wanted)}`, () => this.edit(build, wanted));
  }

  private async measure(
    request: TreeEditorRequest,
    profile: CalcProfileId,
    build: LoadedBuild,
    edited: { handle: BuildHandle; tree: TreeState },
  ): Promise<TreeEditorView> {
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

  private lease(handle: BuildHandle, leased: BuildHandle[]): boolean {
    if (this.freed.has(handle)) return false;
    this.leases.set(handle, (this.leases.get(handle) ?? 0) + 1);
    leased.push(handle);
    return true;
  }

  private unlease(handle: BuildHandle): void {
    const left = (this.leases.get(handle) ?? 1) - 1;
    if (left > 0) {
      this.leases.set(handle, left);
      return;
    }
    this.leases.delete(handle);
    if (this.retired.delete(handle)) void this.release(handle);
  }

  /** A handle the cache dropped: freed now, or when the last request using it is done. */
  private async retire(handle: BuildHandle): Promise<void> {
    if ((this.leases.get(handle) ?? 0) > 0) {
      this.retired.add(handle);
      return;
    }
    await this.release(handle);
  }

  /** Frees a PoB build; a failure is logged, the caller's own error (if any) stays the one thrown. */
  private async release(handle: BuildHandle): Promise<void> {
    this.freed.add(handle);
    try {
      await this.options.pool.request("build.release", { handle });
    } catch (error) {
      this.options.logger.error("could not release a tree editor build", { error });
    }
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
  ): Promise<{ handle: BuildHandle; tree: TreeState }> {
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
    if (ops.length === 0) {
      // the same passives as pasted, only written another way (e.g. the default attribute)
      throw new TreeEditorError("invalid_tree", "The tree is the one of the pasted build.");
    }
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
      if (
        passiveSet(held.tree) !== passiveSet(tree) ||
        attributes(held.tree) !== attributes(tree)
      ) {
        throw new TreeEditorError(
          "invalid_tree",
          "Path of Building holds another tree than the one asked for.",
        );
      }
      return { handle: patched.handle, tree: held.tree };
    } catch (error) {
      await this.release(patched.handle);
      throw error;
    }
  }
}
