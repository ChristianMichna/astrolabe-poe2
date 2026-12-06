import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type {
  PublishedGuide,
  ExampleGuidesReloadRequest,
  ExampleGuidesReloadView,
} from "@astrolabe/contracts/guide";
import { ForgeError } from "../engine/errors.js";
import type { Logger } from "../logger.js";
import type { RunStore } from "../store/run-store.js";
import { importGuideFiles, type GuideFileEntry } from "./example-guides.js";

/** Where the newest example guides are on GitHub (config/desktop/desktop.json `exampleGuides`). */
export interface ExampleGuidesGithub {
  /** "owner/name" of the project's repository. */
  readonly repo: string;
  /** Branch or tag the files are read from. */
  readonly ref: string;
  /** Folder inside the repository that holds the guide files. */
  readonly path: string;
  readonly userAgent: string;
  /** A request that hangs ends as an error after this long. */
  readonly timeoutMs: number;
  /** A file larger than this is refused. */
  readonly maxFileBytes: number;
  /** Only this host is asked (the API, which serves file content too). */
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
}

export interface ExampleReloadDeps {
  readonly store: Pick<
    RunStore,
    "findGuide" | "findFileGuide" | "importGuide" | "listGuideNotes" | "deleteGuideNote"
  >;
  /**
   * Puts the file's guide back on a guide the player had Claude change; true when it was changed.
   * Absent: guides are only stored (the store has no revision runs).
   */
  readonly resetEdited?: (guide: PublishedGuide) => Promise<boolean>;
  readonly logger: Logger;
  readonly now: () => Date;
  /** Folder of the example guide files of the installation; absent when the app has none. */
  readonly installedDir: string | undefined;
  /** Absent when the app may not ask GitHub (data sync off). */
  readonly github: ExampleGuidesGithub | undefined;
}

const GITHUB_API = "https://api.github.com";
/** A folder listing is a few hundred bytes per file; this is far more than any real one. */
const LISTING_MAX_BYTES = 1_000_000;
const DirectoryListing = z.array(z.object({ name: z.string(), type: z.string() }).passthrough());

/** Reads a body but never more than `maxBytes`: the declared length is checked first, then the bytes counted. */
async function readLimited(response: Response, maxBytes: number): Promise<string> {
  const tooLarge = new ForgeError(
    "invalid_request",
    "A guide file on GitHub is larger than allowed.",
  );
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge;
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw tooLarge;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

async function githubJson(
  github: ExampleGuidesGithub,
  url: string,
  accept: string,
  maxBytes: number,
): Promise<string> {
  let response: Response;
  try {
    response = await github.fetch(url, {
      headers: { accept, "user-agent": github.userAgent },
      signal: AbortSignal.timeout(github.timeoutMs),
    });
  } catch (cause) {
    throw new ForgeError(
      "invalid_request",
      "GitHub could not be reached. Check your connection and try again.",
      { cause },
    );
  }
  if (!response.ok) {
    throw new ForgeError(
      "invalid_request",
      `GitHub answered HTTP ${String(response.status)} for the example guides.`,
    );
  }
  const text = await readLimited(response, maxBytes);
  return text;
}

async function readGithubEntries(
  github: ExampleGuidesGithub,
  logger: Logger,
): Promise<{ entries: GuideFileEntry[]; failed: { file: string; message: string }[] }> {
  const base = `${GITHUB_API}/repos/${github.repo}/contents/${github.path}`;
  const query = `?ref=${encodeURIComponent(github.ref)}`;
  // The listing is JSON; every file is asked for as raw content (the same API host, no redirect).
  const listingText = await githubJson(
    github,
    base + query,
    "application/vnd.github+json",
    LISTING_MAX_BYTES,
  );
  let listingJson: unknown;
  try {
    listingJson = JSON.parse(listingText);
  } catch (cause) {
    throw new ForgeError(
      "invalid_request",
      "GitHub's answer for the example guides was not JSON.",
      {
        cause,
      },
    );
  }
  const listing = DirectoryListing.safeParse(listingJson);
  if (!listing.success) {
    throw new ForgeError(
      "invalid_request",
      "GitHub's answer for the example guides was not a folder listing.",
    );
  }
  const names = listing.data
    .filter((e) => e.type === "file" && e.name.endsWith(".json"))
    .map((e) => e.name)
    .sort();
  if (names.length === 0) {
    throw new ForgeError("invalid_request", "GitHub holds no example guide files at that place.");
  }
  const entries: GuideFileEntry[] = [];
  const failed: { file: string; message: string }[] = [];
  for (const name of names) {
    try {
      const text = await githubJson(
        github,
        `${base}/${encodeURIComponent(name)}${query}`,
        "application/vnd.github.raw+json",
        github.maxFileBytes,
      );
      entries.push({ name, raw: JSON.parse(text) as unknown });
    } catch (error) {
      failed.push({ file: name, message: error instanceof Error ? error.message : String(error) });
      logger.error("an example guide could not be fetched", { file: name, error });
    }
  }
  return { entries, failed };
}

async function readInstalledEntries(
  dir: string,
  logger: Logger,
): Promise<{ entries: GuideFileEntry[]; failed: { file: string; message: string }[] }> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(".json")).sort();
  } catch (cause) {
    throw new ForgeError(
      "invalid_request",
      "The example guides of this installation cannot be read.",
      {
        cause,
      },
    );
  }
  const entries: GuideFileEntry[] = [];
  const failed: { file: string; message: string }[] = [];
  for (const name of names) {
    try {
      entries.push({ name, raw: JSON.parse(await readFile(join(dir, name), "utf8")) as unknown });
    } catch (error) {
      failed.push({ file: name, message: error instanceof Error ? error.message : String(error) });
      logger.error("an example guide could not be read", { file: name, error });
    }
  }
  return { entries, failed };
}

/**
 * Puts the example guides back: reads the files from the installation or from GitHub, stores every
 * guide whose copy is missing or differs, and optionally deletes the player's notes on them. A file
 * that fails is listed with its reason; nothing passes as reloaded that was not.
 */
export async function reloadExampleGuides(
  request: ExampleGuidesReloadRequest,
  deps: ExampleReloadDeps,
): Promise<ExampleGuidesReloadView> {
  let read: Awaited<ReturnType<typeof readInstalledEntries>>;
  if (request.source === "github") {
    if (deps.github === undefined) {
      throw new ForgeError(
        "invalid_request",
        "Reloading from GitHub is switched off in this installation.",
      );
    }
    read = await readGithubEntries(deps.github, deps.logger);
  } else {
    if (deps.installedDir === undefined) {
      throw new ForgeError(
        "invalid_request",
        "This installation has no example guides to restore.",
      );
    }
    read = await readInstalledEntries(deps.installedDir, deps.logger);
  }
  const stored = importGuideFiles(read.entries, deps.store, deps.logger, deps.now);
  // A guide the player changed with Claude is put back too: the changed one stays as a version.
  const replacedIds = new Set(stored.importedIds);
  if (deps.resetEdited !== undefined) {
    for (const guide of stored.guides) {
      if (await deps.resetEdited(guide)) replacedIds.add(guide.metadata.guideId);
    }
  }
  let notesCleared = 0;
  if (request.clearNotes) {
    for (const guideId of stored.guideIds) {
      for (const note of deps.store.listGuideNotes(guideId)) {
        if (deps.store.deleteGuideNote(guideId, note.noteId)) notesCleared += 1;
      }
    }
  }
  deps.logger.info("example guides reloaded", {
    source: request.source,
    replaced: replacedIds.size,
    unchanged: stored.guideIds.length - replacedIds.size,
    failed: read.failed.length + stored.failed.length,
  });
  return {
    source: request.source,
    replaced: replacedIds.size,
    unchanged: stored.guideIds.length - replacedIds.size,
    notesCleared,
    failed: [...read.failed, ...stored.failed],
    reloadedAt: deps.now().toISOString(),
  };
}
