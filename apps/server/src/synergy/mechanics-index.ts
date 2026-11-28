import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { z } from "zod";
import { CatalogManifest, MechanicsIndex, type Mod } from "@astrolabe/contracts/catalog";
import type { DataReleaseId } from "@astrolabe/contracts/common";
import type { CatalogPort } from "../ports/catalog.js";

/*
 * The mechanics index of the loaded data release (ADR-0008). It is optional in a release: a
 * release built before indexes existed has none. Whether it could be used is a state the app and
 * the synergy tool show, never an empty index standing in for a missing or damaged one.
 */

export type MechanicsIndexState =
  | { status: "loaded"; index: MechanicsIndex; sha256: string }
  | {
      status: "unavailable";
      /** `missing`: the release lists no index; `invalid`: it lists one that cannot be used. */
      reason: "missing" | "invalid";
      message: string;
    };

/** The part of the state the frontend sees (`/api/health`): no index content. */
export function indexStatus(
  state: MechanicsIndexState,
):
  | { status: "loaded"; entities: number; keys: number }
  | { status: "unavailable"; reason: string; message: string } {
  return state.status === "loaded"
    ? { status: "loaded", entities: state.index.entities.length, keys: state.index.keys.length }
    : { status: "unavailable", reason: state.reason, message: state.message };
}

/**
 * Reads the mechanics index a release directory lists in its manifest, checks its SHA-256, its
 * schema, that it belongs to the loaded release and that every entity and line it names exists in
 * the catalog (G1). Anything wrong makes the index unavailable with the reason; it is never
 * partially used.
 */
export async function loadMechanicsIndex(
  dir: string,
  catalog: CatalogPort,
): Promise<MechanicsIndexState> {
  const invalid = (message: string): MechanicsIndexState => ({
    status: "unavailable",
    reason: "invalid",
    message,
  });
  let manifest: CatalogManifest;
  try {
    const parsed = CatalogManifest.safeParse(
      JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")),
    );
    if (!parsed.success) return invalid(`manifest.json: ${z.prettifyError(parsed.error)}`);
    manifest = parsed.data;
  } catch (cause) {
    throw new Error(`Cannot read the manifest of ${dir}`, { cause });
  }
  const entry = manifest.indexes.find((i) => i.kind === "mechanics");
  if (entry === undefined) {
    return {
      status: "unavailable",
      reason: "missing",
      message: `Data release ${manifest.release.id} has no mechanics index; synergies need a newer data release.`,
    };
  }
  const path = resolve(dir, entry.path);
  const inside = relative(resolve(dir), path);
  // The contract forbids such paths already; checked again because the manifest is a download.
  if (inside === "" || inside.startsWith("..")) {
    return invalid(`The mechanics index path ${entry.path} leaves the release directory`);
  }
  let raw: Buffer;
  try {
    raw = await readFile(path);
  } catch (error) {
    return invalid(`The mechanics index ${entry.path} cannot be read: ${messageOf(error)}`);
  }
  const sha256 = createHash("sha256").update(raw).digest("hex");
  if (sha256 !== entry.sha256) {
    return invalid(
      `The mechanics index ${entry.path}: sha256 mismatch (manifest ${entry.sha256}, file ${sha256})`,
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(raw.toString("utf8"));
  } catch (error) {
    return invalid(`The mechanics index ${entry.path} is not valid JSON: ${messageOf(error)}`);
  }
  const parsed = MechanicsIndex.safeParse(json);
  if (!parsed.success) {
    return invalid(
      `The mechanics index ${entry.path} does not match the contract: ${z.prettifyError(parsed.error)}`,
    );
  }
  const index = parsed.data;
  const problems = indexProblems(index, catalog.dataReleaseId, catalog, entry.count);
  if (problems.length > 0) {
    const shown = problems.slice(0, MAX_PROBLEMS_SHOWN).join("; ");
    const more =
      problems.length > MAX_PROBLEMS_SHOWN
        ? ` (and ${problems.length - MAX_PROBLEMS_SHOWN} more)`
        : "";
    return invalid(`The mechanics index ${entry.path}: ${shown}${more}`);
  }
  return { status: "loaded", index, sha256 };
}

/** How many problems an unavailable index names in its message; the rest are counted. */
const MAX_PROBLEMS_SHOWN = 5;

function indexProblems(
  index: MechanicsIndex,
  releaseId: DataReleaseId,
  catalog: CatalogPort,
  count: number,
): string[] {
  const problems: string[] = [];
  if (index.dataReleaseId !== releaseId) {
    problems.push(`belongs to ${index.dataReleaseId}, the loaded release is ${releaseId}`);
  }
  const releasePob = catalog.release?.pobVersion;
  if (releasePob === undefined) {
    problems.push("the loaded catalog has no release facts, so the PoB version cannot be checked");
  } else if (index.pobVersion !== releasePob) {
    problems.push(`made with PoB ${index.pobVersion}, the release names PoB ${releasePob}`);
  }
  if (index.entities.length !== count) {
    problems.push(`has ${index.entities.length} entities, the manifest says ${count}`);
  }
  for (const e of index.entities) {
    const entry = catalog.get(e.ref);
    if (entry === undefined) {
      problems.push(`${e.ref.kind} ${e.ref.id} is not in the catalog`);
      continue;
    }
    const lines = lineCount(e.ref.kind, entry.entity);
    if (lines === undefined) continue;
    for (const l of e.lines) {
      if (l.line >= lines) {
        problems.push(`${e.ref.kind} ${e.ref.id} has no line ${l.line}`);
      }
    }
  }
  return problems;
}

/**
 * Number of lines of a catalog entity as the index counts them; undefined when the catalog does
 * not say (an affix mod without rendered text), then only the entity's existence is checked.
 */
function lineCount(kind: string, entity: unknown): number | undefined {
  if (kind === "uniqueItem") return (entity as { mods: unknown[] }).mods.length;
  if (kind === "passiveNode") return (entity as { stats: unknown[] }).stats.length;
  if (kind === "mod") {
    const text = (entity as Mod).text;
    return text === undefined ? undefined : text.split(/\r?\n/).length;
  }
  return undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
