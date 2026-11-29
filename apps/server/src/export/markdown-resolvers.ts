import type { PublishedGuide } from "@astrolabe/contracts/guide";
import type { MarkdownResolvers } from "@astrolabe/exporters";
import { loadStoredResults, refName } from "../guides/guide-view.js";
import type { CalcPort } from "../ports/calc.js";
import type { CatalogPort } from "../ports/catalog.js";

/** Used when a name has no safe character left. */
const FALLBACK_FILE_STEM = "guide";

/**
 * Names and numbers for the Markdown export: names from the loaded data release (the caller makes
 * sure the guide belongs to it), numbers from the stored PoB results the guide refers to. What is
 * not available stays undefined, so the exporter fails with it listed instead of printing a gap.
 */
export async function markdownResolvers(
  guide: PublishedGuide,
  catalog: CatalogPort,
  calc: CalcPort,
): Promise<MarkdownResolvers> {
  const { results } = await loadStoredResults(guide, calc);
  return {
    entityName: (ref) => refName(catalog, ref.kind, ref.id),
    statValue: (ref) => {
      const stats = Object.hasOwn(results, ref.calcId) ? results[ref.calcId]?.stats : undefined;
      return stats !== undefined && Object.hasOwn(stats, ref.stat) ? stats[ref.stat] : undefined;
    },
  };
}

/**
 * File name for the `Content-Disposition` header: only ASCII letters, digits, `_` and `-`, so the
 * header cannot be broken and the name is valid on Windows.
 */
export function markdownFileName(name: string): string {
  const stem = name.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return `${stem === "" ? FALLBACK_FILE_STEM : stem}.md`;
}
