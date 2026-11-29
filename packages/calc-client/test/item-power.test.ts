import type { CalcResultOf, ItemPowerCandidate } from "@astrolabe/contracts/calc";
import { BuildHandle, parseCalcResult } from "@astrolabe/contracts/calc";
import { CalcProfileId, DataReleaseId } from "@astrolabe/contracts/common";
import { describe, expect, it } from "vitest";
import {
  ItemPowerError,
  ItemPowerFake,
  measureItemPower,
  rankItemPower,
  type CalcRequester,
  type ItemPowerRequest,
} from "../src/index.ts";

/* Fixture slots, lines and items are invented; the numbers are calc-fake fantasy values. */

const dataReleaseId = DataReleaseId.parse("poe2-9.8.7+r3");
const candidates: ItemPowerCandidate[] = [
  { key: "a", kind: "mod", modLine: "Fixture mod line A" },
  { key: "b", kind: "mod", modLine: "Fixture mod line B" },
  { key: "c", kind: "item", itemText: "Fixture item C" },
  { key: "d", kind: "mod", modLine: "Fixture mod line D" },
];
const request: ItemPowerRequest = {
  handle: BuildHandle.parse("h1"),
  profile: CalcProfileId.parse("fixture-profile"),
  metrics: ["fake.alpha", "fake.beta"],
  slot: "FixtureSlot",
  candidates,
};

/** A requester that answers calc.itemPower with a fixed (contract-valid) result. */
function answering(result: CalcResultOf<"calc.itemPower">): CalcRequester {
  return {
    request: (method) =>
      method === "calc.itemPower"
        ? Promise.resolve(parseCalcResult("calc.itemPower", result) as never)
        : Promise.reject(new Error(method)),
  };
}

describe("ItemPowerFake", () => {
  it("answers deterministically per slot and candidate, and fails candidates on request", async () => {
    const fake = new ItemPowerFake({
      dataReleaseId,
      failWhen: (c) => (c.key === "b" ? "fixture failure" : undefined),
    });
    const first = await fake.request("calc.itemPower", request);
    const again = await fake.request("calc.itemPower", request);
    // the answer satisfies the contract
    expect(parseCalcResult("calc.itemPower", first)).toEqual(first);
    expect(first.results).toEqual(again.results);
    expect(first.base.pobVersion).toBe("v0.0.0-calc-fake");
    expect(first.results[1]).toEqual({
      key: "b",
      ok: false,
      error: { kind: "calc_failed", detail: "fixture failure" },
    });
    const other = await fake.request("calc.itemPower", { ...request, slot: "OtherSlot" });
    expect(other.results[0]).not.toEqual(first.results[0]);
    expect(fake.requests).toHaveLength(3);
  });

  it("rejects params the contract refuses and twin candidate keys, like the real pool", async () => {
    const fake = new ItemPowerFake({ dataReleaseId });
    await expect(fake.request("calc.itemPower", { ...request, candidates: [] })).rejects.toThrow(
      /Invalid params/,
    );
    const [first] = candidates;
    if (!first) throw new Error("fixture has candidates");
    await expect(
      fake.request("calc.itemPower", { ...request, candidates: [first, first] }),
    ).rejects.toThrow(/unique: a/);
    expect(fake.requests).toHaveLength(0);
  });

  it("rejects metrics it has no fantasy value for and other methods", async () => {
    const fake = new ItemPowerFake({ dataReleaseId });
    await expect(fake.request("calc.itemPower", { ...request, metrics: ["Life"] })).rejects.toThrow(
      /fake base/,
    );
    await expect(
      fake.request("calc.stats", { handle: request.handle, profile: request.profile }),
    ).rejects.toThrow(/only calc.itemPower/);
  });
});

describe("measureItemPower", () => {
  it("pairs every answer with its candidate and keeps failures", async () => {
    const fake = new ItemPowerFake({
      dataReleaseId,
      failWhen: (c) => (c.kind === "item" ? "fixture failure" : undefined),
    });
    const report = await measureItemPower(fake, request);
    expect(report.entries.map((e) => [e.key, e.ok, e.candidate.kind])).toEqual([
      ["a", true, "mod"],
      ["b", true, "mod"],
      ["c", false, "item"],
      ["d", true, "mod"],
    ]);
    expect(report.base.calcProfile).toBe("fixture-profile");
  });

  it("throws when the answer does not belong to the candidates", async () => {
    const real = await new ItemPowerFake({ dataReleaseId }).request("calc.itemPower", request);
    await expect(
      measureItemPower(answering({ ...real, results: real.results.slice(1) }), request),
    ).rejects.toThrow(ItemPowerError);
    await expect(
      measureItemPower(answering({ ...real, results: [...real.results].reverse() }), request),
    ).rejects.toThrow(/is for "d", not "a"/);
    const [first, ...rest] = real.results;
    if (!first?.ok) throw new Error("fixture: first candidate should succeed");
    const lacking = { ...first, deltas: { "fake.alpha": 1 } };
    await expect(
      measureItemPower(answering({ ...real, results: [lacking, ...rest] }), request),
    ).rejects.toThrow(/lacks metrics: fake.beta/);
  });
});

describe("rankItemPower", () => {
  it("orders successes by the metric's delta and keeps failures out of the order", async () => {
    const real = await new ItemPowerFake({ dataReleaseId }).request("calc.itemPower", request);
    const deltas = [3, 7, 7, -1];
    const results = real.results.map((r, i) =>
      r.ok ? { ...r, deltas: { ...r.deltas, "fake.alpha": deltas[i] ?? NaN } } : r,
    );
    results[3] = { key: "d", ok: false, error: { kind: "calc_failed" } };
    const report = await measureItemPower(answering({ ...real, results }), request);
    const { ranked, failed } = rankItemPower(report, "fake.alpha");
    // equal deltas keep the request order
    expect(ranked.map((e) => e.key)).toEqual(["b", "c", "a"]);
    expect(failed.map((e) => e.key)).toEqual(["d"]);
    expect(() => rankItemPower(report, "fake.gamma")).toThrow(ItemPowerError);
  });
});
