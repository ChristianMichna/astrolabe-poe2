import { z } from "zod";
import type { CalcResult } from "@astrolabe/contracts/calc";
import type { TreeEditorHeatOption, TreeEditorMetric } from "@astrolabe/ui";
import raw from "../../../../config/web/tree-editor.json";

/* What the tree editor shows (config/web/tree-editor.json), checked when the app starts. */

const TreeEditorConfig = z.object({
  combinedLabel: z.string().min(1),
  powerDelayMs: z.int().nonnegative().max(60_000),
  historySteps: z.int().positive().max(1000),
  topCount: z.int().positive().max(200),
  searchMinChars: z.int().positive().max(20),
  metrics: z
    .array(
      z.object({
        stat: z.string().min(1).max(100),
        label: z.string().min(1),
        format: z.enum(["integer", "decimal1", "percent", "multiplier", "ratio"]),
        emphasis: z.boolean().optional(),
        heat: z.boolean().optional(),
        onlyWhenReported: z.boolean().optional(),
        hideWhenReported: z.string().min(1).optional(),
      }),
    )
    .min(1)
    .max(64)
    .refine((m) => new Set(m.map((x) => x.stat)).size === m.length, {
      message: "each stat is listed once",
    }),
});
export { TreeEditorConfig };

export const TREE_EDITOR = TreeEditorConfig.parse(raw);
type ConfiguredMetric = (typeof TREE_EDITOR)["metrics"][number];

/** The stat names the power report is asked for. */
export const EDITOR_METRIC_NAMES: readonly string[] = TREE_EDITOR.metrics.map((m) => m.stat);

/** The configured metrics a result reports, after `onlyWhenReported`/`hideWhenReported`. */
export function shownEditorMetrics(result: CalcResult): ConfiguredMetric[] {
  const reported = (stat: string): boolean => result.stats[stat] !== undefined;
  return TREE_EDITOR.metrics.filter(
    (m) =>
      (m.onlyWhenReported !== true || reported(m.stat)) &&
      (m.hideWhenReported === undefined || !reported(m.hideWhenReported)),
  );
}

/** The metrics for the passive card and list (label and format). */
export function editorMetrics(result: CalcResult): TreeEditorMetric[] {
  return shownEditorMetrics(result).map((m) => ({
    stat: m.stat,
    label: m.label,
    format: m.format,
  }));
}

/**
 * PoB's combined heat map first, then a single-stat map for each `heat` metric the result reports
 * (a stat PoB does not report has no changes to colour by).
 */
export function editorHeatOptions(result: CalcResult): TreeEditorHeatOption[] {
  return [
    { id: "combined", label: TREE_EDITOR.combinedLabel, mode: { kind: "combined" } },
    ...shownEditorMetrics(result)
      .filter((m) => m.heat === true && result.stats[m.stat] !== undefined)
      .map(
        (m) =>
          ({ id: `stat:${m.stat}`, label: m.label, mode: { kind: "stat", stat: m.stat } }) as const,
      ),
  ];
}
