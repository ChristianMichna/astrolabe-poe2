import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

/*
 * Version 0.x briefly kept the player's Path of Exile session cookie (F-29, encrypted) so the app
 * could read a character. That way was dropped (the Path of Exile 2 site binds its tokens to the
 * browser, and GGG advises against handing out the cookie), so the stored data is removed at
 * start: nothing of it stays on the computer.
 */
const LEGACY_FILE = /^poe-account\.json(\..*)?$/;

/** Deletes the stored account files; returns how many were removed. Never reads their content. */
export async function purgeLegacyAccountStore(userDataDir: string): Promise<number> {
  let names: string[];
  try {
    names = await readdir(userDataDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw new Error("Could not look for stored account data", { cause: error });
  }
  const found = names.filter((n) => LEGACY_FILE.test(n));
  for (const name of found) await rm(join(userDataDir, name), { force: true });
  return found.length;
}
