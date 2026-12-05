import type { Alternative, AlternativeRef } from "@astrolabe/contracts/alternatives";
import type { BaseItem, Mod, UniqueItem } from "@astrolabe/contracts/catalog";
import {
  ALTERNATIVES_BROWSE_MAX_SHARED,
  type AlternativesBrowseEntry,
  type AlternativesBrowseMatch,
  type AlternativesBrowseQuery,
  type GuideEntityCard,
} from "@astrolabe/contracts/guide";
import { ForgeError } from "../engine/errors.js";
import type { CatalogBrowser } from "../guides/catalog-browse.js";
import type { CatalogPort } from "../ports/catalog.js";
import type { AlternativesService } from "./alternatives-service.js";

/*
 * The alternatives page (F-27, product owner 5.12.2026): the answer of alternatives.lookup for one
 * entity, with the cards of the subject and of every match and the evidence in words a player can
 * read. Stat ids become the candidate's own text lines that carry them; mechanics keys are
 * internal, so only their count is passed on.
 */

export interface AlternativesBrowseDeps {
  catalog: CatalogPort;
  service: AlternativesService;
  browser: CatalogBrowser;
  /** Variant name whose unique lines count (config/alternatives/similarity.json). */
  currentVariantName: string | undefined;
}

/** Text lines of a unique (its current variant) or a base's implicits, with their stat ids. */
function textLines(
  catalog: CatalogPort,
  ref: AlternativeRef,
  currentVariantName: string | undefined,
): { text: string; statIds: string[] }[] {
  const entity = catalog.get(ref)?.entity;
  if (entity === undefined) return [];
  if (ref.kind === "uniqueItem") {
    const unique = entity as UniqueItem;
    const current =
      currentVariantName === undefined
        ? undefined
        : unique.variants.find((v) => v.name === currentVariantName)?.id;
    return unique.mods.flatMap((line) =>
      line.text === undefined ||
      (current !== undefined && line.variantIds !== undefined && !line.variantIds.includes(current))
        ? []
        : [{ text: line.text, statIds: line.stats.map((s) => s.statId) }],
    );
  }
  if (ref.kind === "baseItem") {
    return (entity as BaseItem).implicitModIds.flatMap((modId) => {
      const mod = catalog.get({ kind: "mod", id: modId })?.entity as Mod | undefined;
      return mod?.text === undefined
        ? []
        : [{ text: mod.text, statIds: mod.stats.map((s) => s.statId) }];
    });
  }
  // A gem's stat lines are not tied to stat ids in the release, so they cannot be matched.
  return [];
}

function match(
  deps: AlternativesBrowseDeps,
  alternative: Alternative,
  card: GuideEntityCard,
): AlternativesBrowseMatch {
  const statIds = new Set<string>();
  let sharedTags: string[] = [];
  let sharedProperties: string[] = [];
  let sharedMechanics = 0;
  let sameBase = false;
  let levelGap: number | undefined;
  for (const reason of alternative.reasons) {
    if (reason.type === "sharedStats") reason.statIds.forEach((id) => statIds.add(id));
    else if (reason.type === "sharedTags") sharedTags = reason.tags;
    else if (reason.type === "sharedProperties") sharedProperties = reason.properties;
    else if (reason.type === "sharedMechanics") sharedMechanics = reason.keys.length;
    else if (reason.type === "sameBase") sameBase = true;
    else if (reason.type === "levelGap") levelGap = reason.delta;
  }
  const sharedLines = textLines(deps.catalog, alternative.ref, deps.currentVariantName)
    .filter((line) => line.statIds.some((id) => statIds.has(id)))
    .map((line) => line.text)
    .slice(0, ALTERNATIVES_BROWSE_MAX_SHARED);
  return {
    ref: alternative.ref,
    name: alternative.name,
    score: alternative.score,
    card,
    sameBase,
    sharedLines,
    sharedTags: sharedTags.slice(0, ALTERNATIVES_BROWSE_MAX_SHARED),
    sharedProperties: sharedProperties.slice(0, ALTERNATIVES_BROWSE_MAX_SHARED),
    sharedMechanics,
    ...(levelGap === undefined ? {} : { levelGap }),
  };
}

/** One page of alternatives of `ref`; an unknown entity is an error, never an empty page. */
export function browseAlternatives(
  deps: AlternativesBrowseDeps,
  ref: AlternativeRef,
  query: AlternativesBrowseQuery,
): AlternativesBrowseEntry {
  const subject = deps.browser.entry(ref.kind, ref.id);
  if (subject === undefined) {
    throw new ForgeError(
      "unknown_run",
      `The catalog of ${deps.catalog.dataReleaseId} has no ${ref.kind} ${ref.id} with a card.`,
    );
  }
  const answer = deps.service.lookup({ refs: [ref], limit: query.limit, offset: query.offset });
  const result = answer.results[0];
  if (result === undefined) {
    throw new Error(`alternatives.lookup gave no result for ${ref.kind} ${ref.id}.`);
  }
  const linked: Record<string, GuideEntityCard> = { ...subject.linked };
  const matches = result.alternatives.map((alternative) => {
    const entry = deps.browser.entry(alternative.ref.kind, alternative.ref.id);
    if (entry === undefined) {
      throw new Error(
        `alternatives.lookup named ${alternative.ref.kind} ${alternative.ref.id}, which has no card in ${deps.catalog.dataReleaseId}.`,
      );
    }
    Object.assign(linked, entry.linked);
    return match(deps, alternative, entry.card);
  });
  return {
    dataReleaseId: answer.dataReleaseId,
    subject: { ref, name: result.name, card: subject.card },
    mechanics: answer.mechanics,
    matches,
    linked,
    ...(result.nextOffset === undefined ? {} : { nextOffset: result.nextOffset }),
  };
}
