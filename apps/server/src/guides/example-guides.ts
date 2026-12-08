import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { GuideFile, PublishedGuide } from "@astrolabe/contracts/guide";
import type { Logger } from "../logger.js";
import { REVISE_PIPELINE_ID } from "@astrolabe/agents";
import type { RunStore } from "../store/run-store.js";

export interface ExampleGuidesOutcome {
  readonly imported: number;
  /** Guides that were already stored unchanged (an earlier start imported them). */
  readonly alreadyStored: number;
  /** Set when the folder itself could not be read; `failed` then lists no files. */
  readonly folderError?: string;
  /** Files that could not be imported; each one is also logged with its reason. */
  readonly failed: readonly string[];
  /** Guides whose stored file copy was replaced by a newer one, with the copy they replaced. */
  readonly replaced: readonly ReplacedFileGuide[];
  /** Every guide that is stored as its file has it now (imported or already equal). */
  readonly guides: readonly PublishedGuide[];
}

/** A guide file stored over an older copy of the same guide. */
export interface ReplacedFileGuide {
  readonly guide: PublishedGuide;
  /** The file copy the store held before. */
  readonly previous: unknown;
}

/**
 * Imports the guide files of a folder (`*.json`, the `GuideFile` format) that the store does not
 * hold yet or holds in another version, so the app shows real guides on its first start. A file that cannot be read or is
 * refused is logged and listed in the outcome; it never stops the server and never passes as
 * imported. An unreadable folder is an error too, not "no examples".
 */
export async function importExampleGuides(
  dir: string,
  store: Pick<RunStore, "findGuide" | "findFileGuide" | "importGuide">,
  logger: Logger,
  now: () => Date,
): Promise<ExampleGuidesOutcome> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".json")).sort();
  } catch (error) {
    logger.error("the folder of example guides cannot be read", { dir, error });
    return {
      imported: 0,
      alreadyStored: 0,
      failed: [],
      folderError: error instanceof Error ? error.message : String(error),
      replaced: [],
      guides: [],
    };
  }
  const entries: GuideFileEntry[] = [];
  const failed: string[] = [];
  for (const name of names) {
    try {
      entries.push({ name, raw: JSON.parse(await readFile(join(dir, name), "utf8")) as unknown });
    } catch (error) {
      failed.push(name);
      logger.error("an example guide could not be read", { file: name, error });
    }
  }
  const stored = importGuideFiles(entries, store, logger, now);
  failed.push(...stored.failed.map((f) => f.file));
  const { imported, alreadyStored, replaced, guides } = stored;
  logger.info("example guides", { dir, imported, alreadyStored, failed: failed.length });
  return { imported, alreadyStored, failed, replaced, guides };
}

/** One guide file as read (a name for messages and the parsed JSON). */
export interface GuideFileEntry {
  readonly name: string;
  readonly raw: unknown;
}

export interface GuideFilesOutcome {
  readonly imported: number;
  readonly alreadyStored: number;
  /** Ids of the guides that are stored as the file has them (imported now or already equal). */
  readonly guideIds: readonly string[];
  /** The guides of `guideIds` as the files have them. */
  readonly guides: readonly PublishedGuide[];
  /** Ids of the guides whose file copy was stored now (new or changed), a subset of `guideIds`. */
  readonly importedIds: readonly string[];
  /** Of those, the ones that replaced an older file copy, with that copy. */
  readonly replaced: readonly ReplacedFileGuide[];
  readonly failed: readonly { file: string; message: string }[];
}

/**
 * Stores guide files the store does not hold yet or holds in another version. A file that is
 * refused is logged and listed with its reason; the others are still stored.
 */
export function importGuideFiles(
  entries: readonly GuideFileEntry[],
  store: Pick<RunStore, "findGuide" | "findFileGuide" | "importGuide">,
  logger: Logger,
  now: () => Date,
): GuideFilesOutcome {
  let imported = 0;
  let alreadyStored = 0;
  const guideIds: string[] = [];
  const guides: PublishedGuide[] = [];
  const importedIds: string[] = [];
  const replaced: ReplacedFileGuide[] = [];
  const failed: { file: string; message: string }[] = [];
  for (const { name, raw } of entries) {
    try {
      const file = GuideFile.parse(raw);
      // A copy that differs (a revised example of a later app version) is replaced; the store
      // refuses to overwrite the guide of a run of this installation.
      // A guide the player had Claude change is compared by its file copy: the changes are theirs.
      const existing =
        store.findFileGuide(file.guide.metadata.guideId) ??
        store.findGuide(file.guide.metadata.guideId);
      if (isDeepStrictEqual(existing, file.guide)) {
        alreadyStored += 1;
        guideIds.push(file.guide.metadata.guideId);
        guides.push(file.guide);
        continue;
      }
      const previous = store.findFileGuide(file.guide.metadata.guideId);
      store.importGuide(file, now().toISOString());
      if (previous !== undefined) replaced.push({ guide: file.guide, previous });
      imported += 1;
      // Only a guide that is stored now counts: a refused import keeps its notes.
      guideIds.push(file.guide.metadata.guideId);
      guides.push(file.guide);
      importedIds.push(file.guide.metadata.guideId);
    } catch (error) {
      failed.push({ file: name, message: error instanceof Error ? error.message : String(error) });
      logger.error("an example guide could not be imported", { file: name, error });
    }
  }
  return { imported, alreadyStored, guideIds, guides, importedIds, replaced, failed };
}

/** The guide without its revision number, which counts this installation's versions, not content. */
export function content(guide: unknown): string {
  // Both copies are compared as the guide schema reads them (defaults filled in).
  const parsed = PublishedGuide.safeParse(guide);
  const g = JSON.parse(JSON.stringify(parsed.success ? parsed.data : (guide ?? null))) as {
    metadata?: object;
  } | null;
  if (g?.metadata !== undefined) g.metadata = { ...g.metadata, revision: 0 };
  return JSON.stringify(g);
}

/** What `followNewFileCopies` needs of a run that holds a guide from a file. */
export interface AdoptedRun {
  readonly runId: string;
  readonly phase: string;
  /** The guide the run holds now (its S11 result). */
  readonly guide: unknown;
  /** Versions the run published since it took the guide over (changes, restores); 0 = none. */
  readonly versions: number;
}

/** The `guide-revise` run that holds a guide from a file, or undefined (none, or a forge run). */
export function adoptedRunOf(
  store: Pick<RunStore, "findRunByGuideId">,
): (guideId: string) => AdoptedRun | undefined {
  return (guideId) => {
    const run = store.findRunByGuideId(guideId);
    if (run === undefined || run.pipelineId !== REVISE_PIPELINE_ID) return undefined;
    return {
      runId: run.runId,
      phase: run.phase,
      guide: run.results["S11.guide"]?.value ?? run.revisions.at(-1),
      versions: run.revisions.length,
    };
  };
}

/**
 * A guide from a file gets a run as soon as the player opens its comments, and the guide view shows
 * that run. When the app ships a newer file copy, a run that still holds an older file copy,
 * untouched by Claude or by hand, moves to the new copy (the old one stays as a version);
 * otherwise the player would keep seeing the old example. Untouched means: the run published no
 * version since it took the guide over, or its guide is exactly the file copy this start replaced.
 * A guide that was changed stays the player's (the reload button puts the file back on it), and a
 * comment Claude has not worked off yet holds the guide until it is done. Nothing here stops the
 * start: a run that cannot be read or moved is logged. Returns the ids of the guides that moved.
 */
export async function followNewFileCopies(
  files: readonly PublishedGuide[],
  replaced: readonly ReplacedFileGuide[],
  adoptedRun: (guideId: string) => AdoptedRun | undefined,
  moveTo: (runId: string, guide: PublishedGuide) => Promise<boolean>,
  logger: Logger,
): Promise<string[]> {
  const moved: string[] = [];
  for (const guide of files) {
    const guideId = guide.metadata.guideId;
    try {
      const run = adoptedRun(guideId);
      if (run === undefined || content(run.guide) === content(guide)) continue;
      const previous = replaced.find((r) => r.guide.metadata.guideId === guideId)?.previous;
      const untouched =
        run.versions === 0 || (previous !== undefined && content(run.guide) === content(previous));
      if (!untouched) {
        logger.info("an example guide that was changed for the player keeps its changes", {
          guideId,
        });
        continue;
      }
      if (run.phase !== "done") {
        logger.info(
          "an example guide waits for its open comment before it moves to the new version",
          {
            guideId,
            phase: run.phase,
          },
        );
        continue;
      }
      if (await moveTo(run.runId, guide)) moved.push(guideId);
    } catch (error) {
      logger.error("an example guide could not move to its new version", { guideId, error });
    }
  }
  return moved;
}
