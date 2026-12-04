import { z } from "zod";
import { TreeState } from "../build/state.js";
import { CalcProfileId, DataReleaseId, PobVersion } from "../common/version.js";
import { POB_IMPORT_MAX_CODE_CHARS } from "./pob-import.js";
import { CalcResult } from "./result.js";
import { BuildTree, TreePowerNode } from "./rpc.js";

/*
 * The free tree editor (contracts 0.58.0, F-06): the player opens a build (as Path of Building
 * code), changes its passives and sees what Path of Building calculates for the changed tree, and
 * PoB's power report for every passive (what it adds alone, split into offence and defence, as
 * PoB's heat map shows it). Every number is a PoB output; nothing is estimated.
 */

/** Most metrics one request may ask the power report for. */
export const MAX_TREE_EDITOR_METRICS = 64;

/** Body of POST /api/tree-editor/calc. */
export const TreeEditorRequest = z.object({
  /** The build as Path of Building code: everything but the passives stays as the code has it. */
  code: z.string().trim().min(1).max(POB_IMPORT_MAX_CODE_CHARS),
  /** The passives to calculate with; absent = the tree the code has. Class and ascendancy stay. */
  tree: TreeState.optional(),
  /** The calc profile; absent = the first profile the app calculates with. */
  profile: CalcProfileId.optional(),
  /** Also PoB's power report for every passive (takes seconds); false = the stats alone. */
  power: z.boolean().default(false),
  /**
   * PoB output names whose change the power report gives per passive (the page shows them).
   * Names the calculated build does not report are left out and listed in `missingMetrics`.
   */
  metrics: z
    .array(z.string().min(1).max(100))
    .min(1)
    .max(MAX_TREE_EDITOR_METRICS)
    .default(["CombinedDPS"]),
});
export type TreeEditorRequest = z.infer<typeof TreeEditorRequest>;

/** PoB's power report of the calculated tree (see `calc.treePower`). */
export const TreeEditorPower = z.object({
  /** PoB's `powerMax`, by which PoB scales its heat map. */
  max: z.object({ offence: z.number().nonnegative(), defence: z.number().nonnegative() }),
  nodes: z.array(TreePowerNode),
});
export type TreeEditorPower = z.infer<typeof TreeEditorPower>;

/** The answer of POST /api/tree-editor/calc. */
export const TreeEditorView = z
  .object({
    pobVersion: PobVersion,
    dataReleaseId: DataReleaseId,
    /** The calc profiles the editor can calculate with; `result.calcProfile` is one of them. */
    profiles: z.array(CalcProfileId).min(1),
    /** Notices PoB gave while loading the code (unknown items, removed passives …). */
    loadWarnings: z.array(z.string()),
    /** The build as the code has it: class, ascendancy, level, tree. */
    start: BuildTree,
    /** The calculated tree as PoB holds it (equal to the asked tree, else the request fails). */
    tree: TreeState,
    /** The calculation of the build with `tree`. */
    result: CalcResult,
    /** PoB's power report for `tree`; present exactly when it was asked for. */
    power: TreeEditorPower.optional(),
    /** Asked metrics the calculated build does not report; the power report leaves them out. */
    missingMetrics: z.array(z.string().min(1)).default([]),
  })
  .superRefine((v, ctx) => {
    if (!v.profiles.includes(v.result.calcProfile)) {
      ctx.addIssue({
        code: "custom",
        path: ["result", "calcProfile"],
        message: "the result's profile is one of the editor's profiles",
      });
    }
    if (v.power === undefined) return;
    const allocated = new Set([
      ...v.tree.allocated.map((a) => String(a.nodeId)),
      ...v.tree.ascendancy.map(String),
    ]);
    const seen = new Set<string>();
    v.power.nodes.forEach((n, i) => {
      const id = String(n.nodeId);
      if (seen.has(id)) {
        ctx.addIssue({
          code: "custom",
          path: ["power", "nodes", i],
          message: "passive listed twice",
        });
      }
      seen.add(id);
      if ((n.change === "remove") !== allocated.has(id)) {
        ctx.addIssue({
          code: "custom",
          path: ["power", "nodes", i, "change"],
          message: "remove exactly for allocated passives",
        });
      }
    });
  });
export type TreeEditorView = z.infer<typeof TreeEditorView>;
