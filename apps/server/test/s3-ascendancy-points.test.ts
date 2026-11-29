import { describe, expect, it } from "vitest";
import type { StageConfig } from "@astrolabe/agents";
import { s3AscendancyPoints } from "../src/start.js";
import { createMemoryLogger } from "../src/logger.js";

const stages = (points?: number) =>
  ({ s3: points === undefined ? {} : { ascendancyPoints: points } }) as unknown as StageConfig;
const release = (points?: number) =>
  ({
    release:
      points === undefined ? {} : { passivePoints: { ascendancy: { points, origin: "pob-code" } } },
  }) as never;

describe("s3AscendancyPoints", () => {
  it("takes the configured points before the release's", () => {
    const logger = createMemoryLogger();
    expect(s3AscendancyPoints(stages(2), release(7), logger)).toBe(2);
    expect(s3AscendancyPoints(stages(), release(7), logger)).toBe(7);
    expect(logger.entries).toEqual([]);
  });

  it("warns when neither gives points, so the skeletons take no ascendancy", () => {
    const logger = createMemoryLogger();
    expect(s3AscendancyPoints(stages(), release(), logger)).toBeUndefined();
    expect(logger.entries.map((e) => e.level)).toEqual(["warn"]);
  });
});
