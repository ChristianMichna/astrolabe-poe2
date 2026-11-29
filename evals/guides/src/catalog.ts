import { readFileSync } from "node:fs";
import { z } from "zod";
import type { CatalogEntry, CatalogPort, CatalogQuery } from "@astrolabe/agents";
import { CatalogShard, DataRelease } from "@astrolabe/contracts/catalog";
import type { DataReleaseId, EntityKind, EntityRef } from "@astrolabe/contracts/common";

export const EVAL_CATALOG_FORMAT = "astrolabe-eval-catalog";

/**
 * A cut-out of one published data release: the release record and, per kind, only the entities
 * the eval cases refer to, copied unchanged (shard schema of the contracts). Made by
 * `scripts/make-catalog-fixture.mjs` from a real release, never written by hand.
 */
export const EvalCatalogFile = z.object({
  format: z.literal(EVAL_CATALOG_FORMAT),
  version: z.literal(1),
  release: DataRelease,
  /** Where the cut-out comes from: the release asset and its hash. */
  source: z.object({ asset: z.string().min(1), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
  shards: z.array(CatalogShard),
});
export type EvalCatalogFile = z.infer<typeof EvalCatalogFile>;

/** Read-only catalog over shards, the same lookups gate G1 makes in the app. */
export class ShardCatalog implements CatalogPort {
  private readonly byKind = new Map<EntityKind, Map<string, CatalogEntry>>();
  private readonly stats = new Set<string>();

  constructor(
    readonly dataReleaseId: DataReleaseId,
    shards: readonly CatalogShard[],
    readonly release?: DataRelease | undefined,
  ) {
    for (const shard of shards) {
      if (shard.dataReleaseId !== dataReleaseId) {
        throw new Error(`shard ${shard.kind} is of ${shard.dataReleaseId}, not ${dataReleaseId}`);
      }
      const entries = this.byKind.get(shard.kind) ?? new Map<string, CatalogEntry>();
      for (const entity of shard.entities) {
        const name = "name" in entity && typeof entity.name === "string" ? entity.name : undefined;
        entries.set(entity.id, {
          kind: shard.kind,
          id: entity.id,
          ...(name === undefined ? {} : { name }),
          entity,
        });
        if ("stats" in entity && Array.isArray(entity.stats)) {
          for (const s of entity.stats as { statId?: unknown }[]) {
            if (typeof s.statId === "string") this.stats.add(s.statId);
          }
        }
      }
      this.byKind.set(shard.kind, entries);
    }
  }

  get(ref: EntityRef): CatalogEntry | undefined {
    return this.byKind.get(ref.kind)?.get(ref.id);
  }

  list(kind: EntityKind): CatalogEntry[] {
    return [...(this.byKind.get(kind)?.values() ?? [])];
  }

  hasStat(statId: string): boolean {
    return this.stats.has(statId);
  }

  search(query: CatalogQuery): CatalogEntry[] {
    const needle = (query.text ?? "").toLowerCase();
    const kinds = query.kind === undefined ? [...this.byKind.keys()] : [query.kind];
    const hits: CatalogEntry[] = [];
    for (const kind of kinds) {
      for (const entry of this.byKind.get(kind)?.values() ?? []) {
        if (hits.length >= query.limit) return hits;
        if (needle !== "" && !`${entry.name ?? ""}\n${entry.id}`.toLowerCase().includes(needle)) {
          continue;
        }
        const tags = (entry.entity as { tags?: unknown }).tags;
        if (
          query.tags !== undefined &&
          query.tags.length > 0 &&
          (!Array.isArray(tags) || !query.tags.every((t) => tags.includes(t)))
        ) {
          continue;
        }
        hits.push(entry);
      }
    }
    return hits;
  }
}

/** Loads and validates a catalog cut-out; a file that does not match the contract is an error. */
export function loadEvalCatalog(path: string | URL): {
  file: EvalCatalogFile;
  catalog: ShardCatalog;
} {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`eval catalog ${String(path)} cannot be read`, { cause: error });
  }
  const parsed = EvalCatalogFile.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`eval catalog ${String(path)} does not match the format`, {
      cause: parsed.error,
    });
  }
  const file = parsed.data;
  return { file, catalog: new ShardCatalog(file.release.id, file.shards, file.release) };
}
