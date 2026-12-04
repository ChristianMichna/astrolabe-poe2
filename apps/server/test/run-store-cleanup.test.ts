import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { RunStore } from "../src/store/run-store.js";

/* Tables of removed features are dropped when the store opens an older database. */

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("RunStore cleanup", () => {
  it("drops the stored skill rankings of the removed skill ranking", () => {
    dir = mkdtempSync(join(tmpdir(), "astrolabe-store-"));
    const path = join(dir, "old.sqlite");
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE skill_rankings (cache_key TEXT PRIMARY KEY, view TEXT, saved_at TEXT)");
    old.close();
    new RunStore(path).close();
    const check = new DatabaseSync(path);
    const row = check
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'skill_rankings'")
      .get();
    check.close();
    expect(row).toBeUndefined();
  });
});
