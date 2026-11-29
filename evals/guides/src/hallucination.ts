import {
  draftEntities,
  GuideDraft,
  runGates,
  type CatalogPort,
  type PipelineContext,
} from "@astrolabe/agents";
import type { Finding, GateResult } from "@astrolabe/contracts/build";
import {
  CATALOG_SCHEMA_VERSION,
  CatalogDiff,
  DataRelease,
  type CatalogShard,
} from "@astrolabe/contracts/catalog";
import type { EntityKind, EntityRef } from "@astrolabe/contracts/common";
import { ShardCatalog, type EvalCatalogFile } from "./catalog.js";

/*
 * Hallucination tests (projektplan, "Benchmark-Suite für Guides"): an entity the release does not
 * have must never pass gate G1, wherever it sits in the guide. The cases are built mechanically from
 * a real guide and a real release: an id is replaced by one the release does not know, an id is
 * given the wrong kind, or the release is followed by one that removes entities the guide uses.
 * No game fact is written here; invented ids are recognisably invented and checked to be absent.
 */

/** One place in a guide that refers to a catalog entity, as gate G1 sees it. */
export interface RefSite {
  readonly path: string;
  readonly ref: EntityRef;
}

/** Every catalog reference G1 checks in a guide (the S10 walk over the assembled draft). */
export function refSites(guide: unknown): RefSite[] {
  return draftEntities(GuideDraft.parse(guide));
}

const INVENTED_PREFIX = "astrolabe-eval-invented";

/** An id of `kind` that the catalog does not have; deterministic for the same `n`. */
export function inventedId(catalog: CatalogPort, kind: EntityKind, n: number): string {
  const id = `${INVENTED_PREFIX}-${kind}-${String(n)}`;
  if (catalog.get({ kind, id } as EntityRef) !== undefined) {
    throw new Error(`the catalog has ${kind} ${id}; invented ids must be absent`);
  }
  return id;
}

const unescape = (part: string): string => part.replaceAll("~1", "/").replaceAll("~0", "~");

/**
 * A copy of `doc` where the reference at each pointer names the given id instead. The pointers
 * are those of `refSites`: each ends at an id string or at an `{ kind, id }` object. Anything else
 * is an error, so a case never silently mutates nothing. The document is copied once.
 */
export function withIdsAt(
  doc: unknown,
  edits: readonly { readonly pointer: string; readonly id: string }[],
): unknown {
  const copy: unknown = structuredClone(doc);
  for (const { pointer, id } of edits) {
    const parts = pointer.split("/").slice(1).map(unescape);
    let parent: unknown = copy;
    for (const part of parts.slice(0, -1)) {
      parent = (parent as Record<string, unknown> | undefined)?.[part];
    }
    const last = parts.at(-1);
    const holder = parent as Record<string, unknown> | undefined;
    if (last === undefined || typeof holder !== "object" || holder === null) {
      throw new Error(`no reference at ${pointer}`);
    }
    const value = holder[last];
    if (typeof value === "string") {
      holder[last] = id;
    } else if (typeof value === "object" && value !== null && "id" in value) {
      holder[last] = { ...value, id };
    } else {
      throw new Error(`no id at ${pointer}`);
    }
  }
  return copy;
}

/** A copy of `doc` where the reference at `pointer` names `id` instead (see `withIdsAt`). */
export function withIdAt(doc: unknown, pointer: string, id: string): unknown {
  return withIdsAt(doc, [{ pointer, id }]);
}

/** A pipeline context with only what the deterministic gates read: the catalog and no results. */
function gateContext(catalog: CatalogPort): PipelineContext {
  const ctx: Pick<PipelineContext, "catalog" | "result"> = {
    catalog,
    result: () => undefined,
  };
  // runGates without a stage config reads only these two (G1, G2, G6, G7 counts, G8 without critic).
  return ctx as PipelineContext;
}

/** Gate G1 of the app over a guide: its result as S10 reports it. */
export async function gateG1(guide: unknown, catalog: CatalogPort): Promise<GateResult> {
  const gates = await runGates(gateContext(catalog), GuideDraft.parse(guide));
  const g1 = gates.find((g) => g.gate === "G1");
  if (g1 === undefined) throw new Error("the gates returned no G1 result");
  return g1;
}

/** The G1 errors of a guide, as `kind id @ path` lines for readable test failures. */
export async function g1Errors(guide: unknown, catalog: CatalogPort): Promise<Finding[]> {
  return (await gateG1(guide, catalog)).findings.filter((f) => f.severity === "error");
}

/** A release that follows `file` and drops `removed`, with the diff the data pipeline would publish. */
export interface NextRelease {
  readonly catalog: ShardCatalog;
  readonly release: DataRelease;
  readonly diff: CatalogDiff;
}

/**
 * The release after `file` with the given entities removed (a patch that takes items out). The
 * revision goes up by one; everything else is unchanged, so only the removal can fail a check.
 */
export function releaseWithout(file: EvalCatalogFile, removed: readonly EntityRef[]): NextRelease {
  const from = file.release;
  const revision = from.pipelineRevision + 1;
  const release = DataRelease.parse({
    ...from,
    id: from.id.replace(/\+r\d+$/, `+r${String(revision)}`),
    pipelineRevision: revision,
    previousReleaseId: from.id,
  });
  const gone = new Map<EntityKind, Set<string>>();
  for (const ref of removed) {
    const kind = gone.get(ref.kind) ?? new Set<string>();
    kind.add(ref.id);
    gone.set(ref.kind, kind);
  }
  const shards = file.shards.map(
    (shard) =>
      ({
        ...shard,
        dataReleaseId: release.id,
        entities: shard.entities.filter((e) => !(gone.get(shard.kind)?.has(e.id) ?? false)),
      }) as CatalogShard,
  );
  for (const ref of removed) {
    const had = file.shards.some(
      (s) => s.kind === ref.kind && s.entities.some((e) => e.id === ref.id),
    );
    if (!had)
      throw new Error(`${ref.kind} ${ref.id} is not in ${from.id}, so it cannot be removed`);
  }
  const diff = CatalogDiff.parse({
    schemaVersion: CATALOG_SCHEMA_VERSION,
    from: from.id,
    to: release.id,
    kinds: Object.fromEntries(
      [...gone].map(([kind, ids]) => [kind, { added: [], removed: [...ids].sort(), changed: [] }]),
    ),
  });
  return { catalog: new ShardCatalog(release.id, shards, release), release, diff };
}
