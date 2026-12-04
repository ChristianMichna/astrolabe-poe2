import { deflateSync } from "node:zlib";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { PobBuildEntry, PobBuildFile, PobBuildList } from "../shared/bridge.js";

/*
 * Builds saved by Path of Building (F-29): the player imports a character in PoB once, then
 * Astrolabe lists PoB's saved builds, newest first, and hands one to the build review as a PoB
 * code. The app only reads .xml files inside the one builds folder; it never writes there, and
 * it does not touch the game or its files.
 */

export interface PobBuildsSettings {
  /** Candidate builds folders relative to the user's Documents folder, first existing wins. */
  readonly folders: readonly string[];
  readonly maxFiles: number;
  readonly maxDepth: number;
  readonly maxFileBytes: number;
}

export class PobBuildsError extends Error {
  override readonly name = "PobBuildsError";
}

/** A build id is a relative path with forward slashes that ends in .xml and goes nowhere else. */
function checkId(id: unknown): string {
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    id.length > 400 ||
    !id.toLowerCase().endsWith(".xml") ||
    id.includes("\\") ||
    id.includes("\0") ||
    id.startsWith("/") ||
    /^[A-Za-z]:/.test(id) ||
    id.split("/").some((part) => part === ".." || part === "." || part === "")
  ) {
    throw new PobBuildsError("That is not a build in the Path of Building folder.");
  }
  return id;
}

/** The first of the candidate folders (under Documents) that exists, or undefined. */
export async function findBuildsFolder(
  documentsDir: string,
  settings: PobBuildsSettings,
): Promise<string | undefined> {
  for (const candidate of settings.folders) {
    const dir = join(documentsDir, candidate);
    try {
      if ((await stat(dir)).isDirectory()) return dir;
    } catch {
      // Not there: try the next candidate.
    }
  }
  return undefined;
}

/** Saved builds of the folder (also in sub-folders), newest first. */
export async function listBuilds(
  folder: string,
  settings: PobBuildsSettings,
): Promise<{ builds: PobBuildEntry[]; truncated: boolean }> {
  const found: PobBuildEntry[] = [];
  let truncated = false;
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (depth === 0) {
        throw new PobBuildsError("The Path of Building folder cannot be read.", { cause: error });
      }
      return;
    }
    for (const entry of entries) {
      if (found.length >= settings.maxFiles) {
        truncated = true;
        return;
      }
      const path = join(dir, entry.name);
      if (entry.isDirectory() && depth < settings.maxDepth) {
        await walk(path, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".xml")) {
        const info = await stat(path).catch(() => undefined);
        if (info === undefined) continue;
        const id = relative(folder, path).split(sep).join("/");
        found.push({
          id,
          name: entry.name.replace(/\.xml$/i, ""),
          modified: info.mtime.toISOString(),
        });
      }
    }
  };
  await walk(folder, 0);
  found.sort((a, b) => b.modified.localeCompare(a.modified) || a.id.localeCompare(b.id));
  return { builds: found, truncated };
}

/** One saved build as a Path of Building code (the same format its export makes). */
export async function readBuild(
  folder: string,
  idArg: unknown,
  settings: PobBuildsSettings,
): Promise<PobBuildFile> {
  const id = checkId(idArg);
  const path = resolve(folder, ...id.split("/"));
  let real: string;
  let realFolder: string;
  try {
    [real, realFolder] = await Promise.all([realpath(path), realpath(folder)]);
  } catch (error) {
    throw new PobBuildsError("The build file is gone. Choose it again.", { cause: error });
  }
  // A link inside the folder must not lead out of it.
  if (!real.startsWith(realFolder + sep)) {
    throw new PobBuildsError("That is not a build in the Path of Building folder.");
  }
  const info = await stat(real);
  if (!info.isFile()) throw new PobBuildsError("That is not a build file.");
  if (info.size > settings.maxFileBytes) {
    throw new PobBuildsError("The build file is too large to import.");
  }
  const xml = await readFile(real, "utf8");
  if (!/^\s*(<\?xml[^>]*\?>\s*)?<PathOfBuilding/.test(xml)) {
    throw new PobBuildsError("This file is not a Path of Building build.");
  }
  const code = deflateSync(Buffer.from(xml, "utf8"), { level: 9 })
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  return { id, name: id.replace(/^.*\//, "").replace(/\.xml$/i, ""), code };
}

export interface PobBuildsDeps {
  readonly settings: PobBuildsSettings;
  /** The user's Documents folder. */
  documentsDir(): string;
  /** The folder the player chose earlier, if any. */
  readChosen(): Promise<string | undefined>;
  writeChosen(folder: string): Promise<void>;
  /** Asks the player for a folder; undefined when cancelled. */
  pickFolder(defaultPath: string): Promise<string | undefined>;
}

/** What the page can do with PoB's saved builds: list them, choose the folder, read one. */
export class PobBuilds {
  constructor(private readonly deps: PobBuildsDeps) {}

  private async folder(): Promise<string | undefined> {
    const chosen = await this.deps.readChosen();
    if (chosen !== undefined) {
      try {
        if ((await stat(chosen)).isDirectory()) return chosen;
      } catch {
        // The chosen folder is gone: fall back to the usual place.
      }
    }
    return findBuildsFolder(this.deps.documentsDir(), this.deps.settings);
  }

  async list(): Promise<PobBuildList> {
    const folder = await this.folder();
    if (folder === undefined) return { found: false, builds: [], truncated: false };
    const { builds, truncated } = await listBuilds(folder, this.deps.settings);
    return { found: true, builds, truncated };
  }

  async chooseFolder(): Promise<PobBuildList> {
    const picked = await this.deps.pickFolder(this.deps.documentsDir());
    if (picked !== undefined) await this.deps.writeChosen(picked);
    return this.list();
  }

  async read(id: unknown): Promise<PobBuildFile> {
    const folder = await this.folder();
    if (folder === undefined) throw new PobBuildsError("No Path of Building folder was found.");
    return readBuild(folder, id, this.deps.settings);
  }
}
