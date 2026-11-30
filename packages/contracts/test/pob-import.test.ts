import { describe, expect, it } from "vitest";
import {
  POB_IMPORT_MAX_CODE_CHARS,
  PobImportRequest,
  PobImportView,
} from "../src/calc/pob-import.js";

// Fantasy values: the schema is checked, not PoB's numbers.
const result = {
  calcId: "calc-1",
  pobVersion: "v0.0.1-test",
  dataReleaseId: "poe2-0.0+r1",
  calcProfile: "default",
  inputHash: "a".repeat(64),
  computedAt: "2026-01-01T00:00:00Z",
  stats: { FixStat: 1 },
  warnings: [],
  unsupportedMods: [],
};
const view = {
  pobVersion: "v0.0.1-test",
  dataReleaseId: "poe2-0.0+r1",
  loadWarnings: [],
  profiles: [{ profile: "default", outcome: { status: "ok", result } }],
};

describe("PobImportRequest", () => {
  it("trims the pasted code and rejects empty or oversized ones", () => {
    expect(PobImportRequest.parse({ code: "  abc \n" })).toEqual({ code: "abc" });
    expect(PobImportRequest.safeParse({ code: "   " }).success).toBe(false);
    expect(
      PobImportRequest.safeParse({ code: "a".repeat(POB_IMPORT_MAX_CODE_CHARS + 1) }).success,
    ).toBe(false);
  });
});

describe("PobImportView", () => {
  it("holds a result or an explicit failure per profile", () => {
    const failed = {
      profile: "uber",
      outcome: { status: "failed", error: { code: "calc_failed", message: "PoB failed" } },
    };
    const parsed = PobImportView.parse({ ...view, profiles: [...view.profiles, failed] });
    expect(parsed.profiles.map((p) => p.outcome.status)).toEqual(["ok", "failed"]);
  });

  it("needs at least one profile (nothing calculated is an error, not an empty view)", () => {
    expect(PobImportView.safeParse({ ...view, profiles: [] }).success).toBe(false);
  });

  it("rejects a failure without a reason", () => {
    const bad = {
      ...view,
      profiles: [{ profile: "default", outcome: { status: "failed", error: { code: "x" } } }],
    };
    expect(PobImportView.safeParse(bad).success).toBe(false);
  });
});
