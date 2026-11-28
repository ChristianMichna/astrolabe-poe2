import { describe, expect, it } from "vitest";
import { GamePatchNotice } from "../src/index.js";

const base = {
  schemaVersion: 1,
  checkedAt: "2026-11-28T23:17:00Z",
  gamePatch: "9.8.8",
  latestDataRelease: "poe2-9.8.7+r3",
  latestPobRelease: "v9.1.0",
};

const none = {
  schemaVersion: base.schemaVersion,
  checkedAt: base.checkedAt,
  gamePatch: base.gamePatch,
  latestPobRelease: base.latestPobRelease,
};

describe("GamePatchNotice", () => {
  it("accepts a patch that waits for PoB or for its data release", () => {
    expect(GamePatchNotice.safeParse({ ...base, state: "awaiting-pob" }).success).toBe(true);
    expect(GamePatchNotice.safeParse({ ...base, state: "awaiting-data-release" }).success).toBe(
      true,
    );
  });

  it("accepts a covered patch that names its data release", () => {
    expect(
      GamePatchNotice.safeParse({
        ...base,
        state: "covered",
        dataReleaseForPatch: "poe2-9.8.8+r1",
        latestDataRelease: "poe2-9.8.8+r1",
      }).success,
    ).toBe(true);
  });

  it("accepts a notice before any data release exists", () => {
    expect(GamePatchNotice.safeParse({ ...none, state: "awaiting-pob" }).success).toBe(true);
  });

  it("rejects a covered patch without its data release and the reverse", () => {
    expect(GamePatchNotice.safeParse({ ...base, state: "covered" }).success).toBe(false);
    expect(
      GamePatchNotice.safeParse({
        ...base,
        state: "awaiting-pob",
        dataReleaseForPatch: "poe2-9.8.8+r1",
      }).success,
    ).toBe(false);
  });

  it("rejects a data release of another game version", () => {
    expect(
      GamePatchNotice.safeParse({
        ...base,
        state: "covered",
        dataReleaseForPatch: "poe2-9.8.7+r3",
      }).success,
    ).toBe(false);
  });

  it("rejects a covered notice without latestDataRelease, unknown fields and other versions", () => {
    expect(
      GamePatchNotice.safeParse({ ...none, state: "covered", dataReleaseForPatch: "poe2-9.8.8+r1" })
        .success,
    ).toBe(false);
    expect(GamePatchNotice.safeParse({ ...base, state: "awaiting-pob", extra: 1 }).success).toBe(
      false,
    );
    expect(
      GamePatchNotice.safeParse({ ...base, state: "awaiting-pob", schemaVersion: 2 }).success,
    ).toBe(false);
  });
});
