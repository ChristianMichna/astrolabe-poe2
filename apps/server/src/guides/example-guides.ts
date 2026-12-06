import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { GuideFile, type PublishedGuide } from "@astrolabe/contracts/guide";
import type { Logger } from "../logger.js";
import type { RunStore } from "../store/run-store.js";

export interface ExampleGuidesOutcome {
  readonly imported: number;
  /** Guides that were already stored unchanged (an earlier start imported them). */
  readonly alreadyStored: number;
  /** Set when the folder itself could not be read; `failed` then lists no files. */
  readonly folderError?: string;
  /** Files that could not be imported; each one is also logged with its reason. */
  readonly failed: readonly string[];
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
  const { imported, alreadyStored } = stored;
  logger.info("example guides", { dir, imported, alreadyStored, failed: failed.length });
  return { imported, alreadyStored, failed };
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
      store.importGuide(file, now().toISOString());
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
  return { imported, alreadyStored, guideIds, guides, importedIds, failed };
}
