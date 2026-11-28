import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GamePatchNotice } from "@astrolabe/contracts";
import type { PatchNoticeResult } from "@astrolabe/release-sync";
import { loadDesktopConfig } from "../src/main/config.js";
import { startPatchCheck, type PatchCheckOptions } from "../src/main/patch-check.js";
import type { PatchState } from "../src/shared/bridge.js";

const notice = GamePatchNotice.parse({
  schemaVersion: 1,
  checkedAt: "2026-11-28T23:00:00Z",
  gamePatch: "9.9.0",
  state: "awaiting-pob",
  latestDataRelease: "poe2-9.8.8+r2",
  latestPobRelease: "v9.1.0",
});

function harness(overrides: Partial<PatchCheckOptions> = {}) {
  const states: PatchState[] = [];
  let pending: string[] = [];
  let runningId: string | undefined = "poe2-9.8.8+r2";
  const controller = startPatchCheck({
    fetchNotice: async (): Promise<PatchNoticeResult> => ({ kind: "notice", notice }),
    runningReleaseId: () => runningId,
    pendingReleaseIds: () => pending,
    setState: (s) => states.push(s),
    now: () => new Date("2026-11-29T00:00:00Z"),
    maxAgeMs: 24 * 3_600_000,
    firstCheckDelayMs: 3_600_000,
    intervalMs: 3_600_000,
    ...overrides,
  });
  return {
    controller,
    states,
    setPending: (ids: string[]) => (pending = ids),
    setRunning: (id: string | undefined) => (runningId = id),
  };
}

describe("game patch check", () => {
  it("says the numbers are for the older patch while PoB has no release for it", async () => {
    const h = harness();
    await expect(h.controller.check()).resolves.toEqual({
      state: "behind",
      gamePatch: "9.9.0",
      dataGameVersion: "9.8.8",
      reason: "awaiting-pob",
    });
    h.setPending(["poe2-9.9.0+r1"]);
    h.controller.refresh();
    expect(h.states.at(-1)).toMatchObject({ state: "behind", reason: "restart" });
    h.controller.stop();
  });

  it("is unknown without a running server and says so when no notice is published", async () => {
    const h = harness();
    h.setRunning(undefined);
    await expect(h.controller.check()).resolves.toEqual({ state: "unknown" });
    h.controller.stop();
    const none = harness({ fetchNotice: async () => ({ kind: "none" }) });
    await expect(none.controller.check()).resolves.toEqual({ state: "unpublished" });
    none.controller.stop();
  });

  it("shows a failed check and never keeps an old answer as current", async () => {
    let fail = false;
    const h = harness({
      fetchNotice: async () => {
        if (fail) throw new Error("offline");
        return { kind: "notice", notice };
      },
    });
    await h.controller.check();
    fail = true;
    await expect(h.controller.check()).resolves.toEqual({ state: "failed", message: "offline" });
    h.controller.refresh();
    expect(h.states.at(-1)).toEqual({ state: "failed", message: "offline" });
    h.controller.stop();
  });

  it("fails visibly when the game data in use cannot be compared", async () => {
    const errors: unknown[] = [];
    const h = harness({ onError: (e) => errors.push(e) });
    h.setRunning("not-a-release-id");
    await expect(h.controller.check()).resolves.toMatchObject({ state: "failed" });
    expect(errors).toHaveLength(1);
    h.controller.stop();
  });

  it("marks an old notice as stale", async () => {
    const h = harness({ now: () => new Date("2026-12-02T00:00:00Z") });
    await expect(h.controller.check()).resolves.toMatchObject({ state: "stale" });
    h.controller.stop();
  });

  it("runs one check at a time", async () => {
    let calls = 0;
    const h = harness({
      fetchNotice: async () => {
        calls += 1;
        return { kind: "notice", notice };
      },
    });
    await Promise.all([h.controller.check(), h.controller.check()]);
    expect(calls).toBe(1);
    h.controller.stop();
  });
});

describe("patch notice config", () => {
  it("reads the notice from where the patch watcher publishes it", async () => {
    const root = join(__dirname, "../../..");
    const desktop = await loadDesktopConfig(join(root, "config/desktop/desktop.json"));
    const watch = JSON.parse(
      await readFile(join(root, "config/data-pipeline/watch.json"), "utf8"),
    ) as { notice: { releaseTag: string; assetName: string; refreshHours: number } };
    expect(desktop.dataSync.patchNotice.releaseTag).toBe(watch.notice.releaseTag);
    expect(desktop.dataSync.patchNotice.assetName).toBe(watch.notice.assetName);
    // a quiet watcher refreshes the notice before the app calls it stale
    expect(watch.notice.refreshHours).toBeLessThan(desktop.dataSync.patchNotice.maxAgeHours);
  });
});
