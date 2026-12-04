import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { purgeLegacyAccountStore } from "../src/main/legacy-account.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "legacy-account-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("purgeLegacyAccountStore", () => {
  it("removes the stored account, its pause file and leftovers, and nothing else", async () => {
    for (const name of [
      "poe-account.json",
      "poe-account.json.pause",
      "poe-account.json.ab12.tmp",
      "config.json",
    ]) {
      await writeFile(join(dir, name), "x", "utf8");
    }
    expect(await purgeLegacyAccountStore(dir)).toBe(3);
    expect(await readdir(dir)).toEqual(["config.json"]);
  });

  it("does nothing where there is nothing to remove", async () => {
    expect(await purgeLegacyAccountStore(dir)).toBe(0);
    expect(await purgeLegacyAccountStore(join(dir, "missing"))).toBe(0);
  });
});
