import type { Finding } from "@astrolabe/contracts/build";
import { Gem } from "@astrolabe/contracts/catalog";
import type { JsonValue } from "@astrolabe/contracts/common";
import type { CatalogPort } from "./ports.js";

/*
 * Stat sets: Path of Building calculates one stat set of a skill gem (the arrow hit or the burst of
 * an arrow skill, the wave or the shockwave of a slam). Which one is a decision of the plan
 * (`SkillSetup.statSet`, 1-based, absent = the first). The labels and the number of sets come from
 * the catalog (`GemLevel.statSetTexts`, in PoB's order), never from a rule here.
 */

/** One stat set of a gem as a planning task sees it. */
export interface StatSetOption {
  statSet: number;
  label: string;
}

/** A skill gem with more than one stat set, for the task context. */
export interface SkillStatSets {
  gemId: string;
  name: string;
  statSets: StatSetOption[];
}

function gemOf(catalog: Pick<CatalogPort, "get">, gemId: string): Gem | undefined {
  const entry = catalog.get({ kind: "gem", id: gemId });
  if (entry === undefined) return undefined;
  const parsed = Gem.safeParse(entry.entity);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The stat sets of a gem at `level` (its highest catalog level when absent or unknown), in PoB's
 * order; a set without a label carries the gem's name, as the game shows it. Empty when the release
 * has no stat set texts: then the number of sets is not known here and only the engine checks it.
 */
export function statSetOptions(gem: Gem, level?: number): StatSetOption[] {
  const highest = gem.levels.reduce((a, b) => (b.level > a.level ? b : a));
  const at = gem.levels.find((l) => l.level === level) ?? highest;
  return at.statSetTexts.map((t, i) => ({ statSet: i + 1, label: t.label ?? gem.name }));
}

/**
 * The skill gems among `gemIds` that have more than one stat set, each once, in the given order.
 * Unknown gems and gems with a single set are left out (nothing to choose).
 */
export function skillStatSets(
  catalog: Pick<CatalogPort, "get">,
  gemIds: Iterable<string>,
): SkillStatSets[] {
  const out: SkillStatSets[] = [];
  const seen = new Set<string>();
  for (const gemId of gemIds) {
    if (seen.has(gemId)) continue;
    seen.add(gemId);
    const gem = gemOf(catalog, gemId);
    if (gem === undefined) continue;
    const statSets = statSetOptions(gem);
    if (statSets.length > 1) out.push({ gemId, name: gem.name, statSets });
  }
  return out;
}

/** `skillStatSets` as task context. */
export function statSetsContext(
  catalog: Pick<CatalogPort, "get">,
  gemIds: Iterable<string>,
): JsonValue {
  return JSON.parse(JSON.stringify(skillStatSets(catalog, gemIds))) as JsonValue;
}

/** A setup as far as its stat set goes: the main gem (level optional) and the chosen set. */
export interface StatSetChoice {
  gem: { gemId: string; level?: number };
  statSet?: number | undefined;
}

/**
 * A finding for every setup whose `statSet` is above the number of stat sets its main gem has in
 * the catalog, naming the sets there are. Unknown gems are the catalog gate's finding; a release
 * without stat set texts leaves the check to the engine, which refuses an unknown set.
 */
export function statSetFindings(
  catalog: Pick<CatalogPort, "get">,
  skills: readonly StatSetChoice[],
  pathOf: (index: number) => string,
  extra: Pick<Finding, "returnTo"> = {},
): Finding[] {
  const findings: Finding[] = [];
  skills.forEach((setup, i) => {
    if (setup.statSet === undefined) return;
    const gem = gemOf(catalog, setup.gem.gemId);
    if (gem === undefined) return;
    const options = statSetOptions(gem, setup.gem.level);
    if (options.length === 0 || setup.statSet <= options.length) return;
    const sets = options.map((o) => `${String(o.statSet)} = ${o.label}`).join(", ");
    findings.push({
      gate: "G3",
      severity: "error",
      code: "stat_set_unknown",
      message:
        options.length === 1
          ? `${gem.name} has a single stat set (${sets}); leave statSet out or set it to 1.`
          : `${gem.name} has ${String(options.length)} stat sets (${sets}); statSet ${String(setup.statSet)} does not exist.`,
      path: pathOf(i),
      entity: { kind: "gem", id: setup.gem.gemId },
      ...extra,
    });
  });
  return findings;
}
