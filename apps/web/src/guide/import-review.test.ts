import { describe, expect, it } from "vitest";
import type { CalcResult } from "@astrolabe/contracts/calc";
import { reviewResult } from "./import-review";

// Fantasy values: the checks compare against 0, nothing else.
const result = (stats: Record<string, number>): CalcResult =>
  ({
    calcId: "calc-x",
    pobVersion: "v0.0.1-test",
    dataReleaseId: "poe2-0.0+r1",
    calcProfile: "mapping",
    inputHash: "a".repeat(64),
    computedAt: "2026-01-01T00:00:00Z",
    stats,
    warnings: [],
    unsupportedMods: [],
  }) as unknown as CalcResult;

const ids = (stats: Record<string, number>) =>
  reviewResult(result(stats)).findings.map((f) => f.check.id);

describe("reviewResult", () => {
  it("names only the resistances that are missing", () => {
    const { findings } = reviewResult(
      result({ MissingFireResist: 5, MissingColdResist: 0, MissingLightningResist: -3 }),
    );
    const found = findings.find((f) => f.check.id === "resistance-missing");
    expect(found?.stats.map((s) => s.stat)).toEqual(["MissingFireResist"]);
  });

  it("tells over-reserved from left-over spirit", () => {
    expect(ids({ SpiritUnreserved: -1 })).toContain("spirit-over-reserved");
    expect(ids({ SpiritUnreserved: -1 })).not.toContain("spirit-unused");
    expect(ids({ SpiritUnreserved: 2 })).toContain("spirit-unused");
    expect(ids({ SpiritUnreserved: 0 })).toEqual([]);
  });

  it("does not turn a stat PoB did not report into a finding", () => {
    const { findings, unreported } = reviewResult(result({}));
    expect(findings).toEqual([]);
    expect(unreported).toContain("SpiritUnreserved");
  });
});
