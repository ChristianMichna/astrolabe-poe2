import { z } from "zod";
import {
  AlternativesInputError,
  lookupAlternatives,
  prepareAlternatives,
  type AlternativesConfig,
  type PreparedAlternatives,
} from "@astrolabe/alternatives";
import {
  AlternativesLookupInput,
  type AlternativesLookupOutput,
} from "@astrolabe/contracts/alternatives";
import type { BaseItem, Gem, MechanicsIndex, Mod, UniqueItem } from "@astrolabe/contracts/catalog";
import { ForgeError } from "../engine/errors.js";
import type { CatalogPort } from "../ports/catalog.js";

/*
 * alternatives.lookup (F-27): substitutes of unique items, base items and gems of the loaded data
 * release, derived by packages/alternatives from the catalog (and the mechanics index when the
 * release has one). Read-only. The feature sets are built once, on the first lookup.
 */

export interface AlternativesServiceDeps {
  catalog: CatalogPort;
  config: AlternativesConfig;
  /** The release's usable mechanics index; absent = the answer says `mechanics: "unavailable"`. */
  mechanics?: () => MechanicsIndex | undefined;
}

export class AlternativesService {
  private prepared: PreparedAlternatives | undefined;

  constructor(private readonly deps: AlternativesServiceDeps) {}

  /** Variant name whose unique lines count, as the config names it. */
  get currentVariantName(): string | undefined {
    return this.deps.config.currentVariantName;
  }

  private prepare(): PreparedAlternatives {
    if (this.prepared !== undefined) return this.prepared;
    const { catalog, config, mechanics } = this.deps;
    // Entities of the loaded catalog were validated against the contract when it was read.
    const entities = <T>(kind: "uniqueItem" | "baseItem" | "gem" | "mod"): T[] =>
      catalog.list(kind).map((e) => e.entity as T);
    this.prepared = prepareAlternatives(
      {
        uniques: entities<UniqueItem>("uniqueItem"),
        bases: entities<BaseItem>("baseItem"),
        mods: entities<Mod>("mod"),
        gems: entities<Gem>("gem"),
        mechanics: mechanics?.(),
      },
      config,
    );
    return this.prepared;
  }

  /** The answer to alternatives.lookup; the input is parsed here too, so any caller gets the checks. */
  lookup(raw: unknown): AlternativesLookupOutput {
    const parsed = AlternativesLookupInput.safeParse(raw);
    if (!parsed.success) throw new ForgeError("invalid_request", z.prettifyError(parsed.error));
    const prepared = this.prepare();
    try {
      return {
        dataReleaseId: this.deps.catalog.dataReleaseId,
        mechanics: prepared.mechanics,
        results: lookupAlternatives(prepared, parsed.data),
      };
    } catch (error) {
      if (error instanceof AlternativesInputError) {
        throw new ForgeError("invalid_request", error.message, { cause: error });
      }
      throw error;
    }
  }
}
