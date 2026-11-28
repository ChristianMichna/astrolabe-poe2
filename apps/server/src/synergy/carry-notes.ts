import type { CatalogDiff } from "@astrolabe/contracts/catalog";
import type { DataReleaseId, EntityRef } from "@astrolabe/contracts/common";
import type { SynergyNote } from "@astrolabe/contracts/synergy";
import type { Logger } from "../logger.js";
import type { CatalogPort } from "../ports/catalog.js";
import type { ReleaseForRevalidation } from "../tools/revalidate.js";
import type { SynergyStore } from "./synergy-store.js";

/*
 * Research notes are stored per data release (ADR-0008). When the server runs on a newer release,
 * the notes of earlier releases are carried over along the chain of catalog diffs: a note stays
 * as it was when none of its entities changed, and becomes `stale` when one changed or is gone,
 * until it is measured again. A missing diff never counts as "unchanged": such notes stay where
 * they are and the gap is reported.
 */

export interface CarryReport {
  /** Notes newly stored for the current release. */
  carried: number;
  /** Of those, how many were marked stale by this carry. */
  markedStale: number;
  /** Releases holding notes that could not be carried, with the reason. */
  gaps: { releaseId: DataReleaseId; reason: string }[];
}

export interface CarryDeps {
  store: SynergyStore;
  catalog: CatalogPort;
  /** The loaded release with its diff against its predecessor (if it has one). */
  current: ReleaseForRevalidation;
  /** An earlier installed release with its diff; undefined when it is not installed. */
  loadRelease: (id: DataReleaseId) => Promise<ReleaseForRevalidation | undefined>;
  logger: Logger;
}

const MAX_STALE_REASON = 500;

export async function carryNotesForward(deps: CarryDeps): Promise<CarryReport> {
  const { store, current } = deps;
  const target = current.release.id;
  const pending = new Set(store.releaseIdsWithNotes().filter((id) => id !== target));
  const report: CarryReport = { carried: 0, markedStale: 0, gaps: [] };
  if (pending.size === 0) return report;

  // Walk back from the current release while older releases still hold notes to carry.
  const chain: CatalogDiff[] = [];
  const seen = new Set<string>([target]);
  let cursor: ReleaseForRevalidation = current;
  let stop: string | undefined;
  while (pending.size > 0) {
    const previous = cursor.release.previousReleaseId;
    if (previous === undefined) {
      stop = `the chain of releases ends at ${cursor.release.id}`;
      break;
    }
    if (cursor.diff === undefined) {
      stop = `release ${cursor.release.id} has no diff against ${previous}`;
      break;
    }
    if (seen.has(previous)) {
      stop = `the chain of releases loops at ${previous}`;
      break;
    }
    if (cursor.diff.from !== previous || cursor.diff.to !== cursor.release.id) {
      stop = `the diff of ${cursor.release.id} goes from ${cursor.diff.from} to ${cursor.diff.to}`;
      break;
    }
    seen.add(previous);
    chain.unshift(cursor.diff);
    pending.delete(previous);
    if (pending.size === 0) break;
    const next = await deps.loadRelease(previous);
    if (next === undefined) {
      stop = `release ${previous} is not installed`;
      break;
    }
    // The folder name comes from the file system: the manifest must name the same release.
    if (next.release.id !== previous) {
      stop = `the folder of ${previous} holds release ${next.release.id}`;
      break;
    }
    cursor = next;
  }
  for (const releaseId of pending) {
    report.gaps.push({ releaseId, reason: stop ?? "not reachable from the current release" });
  }

  for (const diff of chain) {
    const last = diff.to === target;
    const carried = store
      .listNotes(diff.from)
      .map((note) => carryNote(note, diff, last ? deps.catalog : undefined));
    const inserted = store.insertCarried(carried.map((c) => c.note));
    if (last) {
      report.carried = inserted;
      report.markedStale = carried.filter((c) => c.markedStale).length;
    }
  }
  if (report.carried > 0) {
    deps.logger.info("synergy notes carried into the current data release", {
      dataReleaseId: target,
      carried: report.carried,
      markedStale: report.markedStale,
    });
  }
  for (const gap of report.gaps) {
    deps.logger.warn("synergy notes of an earlier data release were not carried", {
      dataReleaseId: target,
      notesOf: gap.releaseId,
      reason: gap.reason,
    });
  }
  return report;
}

/**
 * The note as it is in `diff.to`: stale when one of its entities was removed or changed in the
 * diff (or, with a catalog, is not in it); otherwise unchanged, so a stale note stays stale.
 */
export function carryNote(
  note: SynergyNote,
  diff: CatalogDiff,
  catalog?: CatalogPort,
): { note: SynergyNote; markedStale: boolean } {
  const reasons = note.entities.flatMap((ref) => changeOf(ref, diff, catalog));
  const moved = { ...note, dataReleaseId: diff.to };
  if (reasons.length === 0) return { note: moved, markedStale: false };
  return {
    note: {
      ...moved,
      status: "stale",
      staleReason: truncate(`In ${diff.to}: ${reasons.join("; ")}`, MAX_STALE_REASON),
    },
    markedStale: true,
  };
}

function changeOf(ref: EntityRef, diff: CatalogDiff, catalog: CatalogPort | undefined): string[] {
  const kind = diff.kinds[ref.kind];
  if (kind?.removed.includes(ref.id) === true) return [`${ref.kind} ${ref.id} was removed`];
  if (kind?.changed.some((c) => c.id === ref.id) === true) {
    return [`${ref.kind} ${ref.id} changed`];
  }
  if (catalog !== undefined && catalog.get(ref) === undefined) {
    return [`${ref.kind} ${ref.id} is not in the catalog`];
  }
  return [];
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
