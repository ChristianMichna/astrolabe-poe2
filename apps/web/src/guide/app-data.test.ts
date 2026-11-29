import { describe, expect, it } from "vitest";
import { DataReleaseId } from "@astrolabe/contracts/common";
import { showsAppData } from "./app-data";

describe("showsAppData", () => {
  it("is true for a guide of the app's release and for a carried-over one only", () => {
    expect(showsAppData({ current: true })).toBe(true);
    expect(showsAppData({ current: false })).toBe(false);
    expect(
      showsAppData({
        current: false,
        carriedOver: {
          fromReleaseId: DataReleaseId.parse("poe2-9.8.7+r1"),
          verdict: "unaffected",
          checkedAt: "2026-11-29T10:00:00Z",
        },
      }),
    ).toBe(true);
  });
});
