import { describe, expect, it } from "vitest";
import { splitReleaseId } from "./release-id";

describe("splitReleaseId", () => {
  it("separates the game patch from the data release", () => {
    expect(splitReleaseId("poe2-0.5.5.10+r17")).toEqual({
      gamePatch: "0.5.5.10",
      dataRelease: "r17",
    });
  });
  it("leaves an id of another shape alone", () => {
    expect(splitReleaseId("fixture-release")).toBeUndefined();
    expect(splitReleaseId("poe2-0.5+x")).toBeUndefined();
  });
});
