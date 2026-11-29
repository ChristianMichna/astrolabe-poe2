import { describe, expect, it, vi } from "vitest";
import { ItemPowerFake } from "@astrolabe/calc-client";
import { BuildState, type ItemSpec } from "@astrolabe/contracts/build";
import { BuildHandle } from "@astrolabe/contracts/calc";
import { DataReleaseId } from "@astrolabe/contracts/common";
import { fakeItemPower, ItemPowerService } from "../src/calc/item-power.js";

const releaseId = DataReleaseId.parse("poe2-1.0.0+r1");
const state = BuildState.parse({
  classId: "FixClassA",
  level: 20,
  tree: { allocated: [] },
  skills: [],
  items: [],
});
const unique = (id: string): ItemSpec => ({ kind: "unique", uniqueId: id as never });
const request = {
  state,
  profile: "default" as never,
  metrics: ["fake.alpha"],
  slot: "SlotA",
  candidates: [
    { key: "a", item: unique("FixU1") },
    { key: "b", item: unique("FixU2") },
  ],
};

function service(fake: ItemPowerFake, render = (item: ItemSpec) => `Item ${JSON.stringify(item)}`) {
  const calls = vi.fn();
  const withBuild = <T>(s: BuildState, fn: (h: BuildHandle) => Promise<T>): Promise<T> => {
    calls(s);
    return fn(BuildHandle.parse("h-1"));
  };
  return {
    svc: new ItemPowerService({ requester: fake, withBuild, renderItem: render }),
    withBuild: calls,
  };
}

describe("ItemPowerService (calc.itemPower for S7)", () => {
  it("renders the items, loads the build once and returns deltas per candidate", async () => {
    const fake = new ItemPowerFake({ dataReleaseId: releaseId });
    const { svc, withBuild } = service(fake);
    const screen = await svc.screen(request);
    expect(withBuild).toHaveBeenCalledOnce();
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]?.candidates.map((c) => c.kind)).toEqual(["item", "item"]);
    expect(screen.baseStats["fake.alpha"]).toBeTypeOf("number");
    expect(screen.entries.map((e) => [e.key, e.ok])).toEqual([
      ["a", true],
      ["b", true],
    ]);
    // deterministic fantasy values: the same request gives the same deltas
    const again = await svc.screen(request);
    expect(again.entries).toEqual(screen.entries);
  });

  it("passes the player's overrides on and leaves empty ones out", async () => {
    const fake = new ItemPowerFake({ dataReleaseId: releaseId });
    const { svc } = service(fake);
    await svc.screen({ ...request, overrides: {} });
    await svc.screen({ ...request, overrides: { enemyLevel: 5 } as never });
    expect(fake.requests[0]?.overrides).toBeUndefined();
    expect(fake.requests[1]?.overrides).toEqual({ enemyLevel: 5 });
  });

  it("keeps a candidate PoB could not value as a failure with the reason", async () => {
    const fake = new ItemPowerFake({
      dataReleaseId: releaseId,
      failWhen: (c) => (c.key === "b" ? "item does not fit the slot" : undefined),
    });
    const screen = await service(fake).svc.screen(request);
    expect(screen.entries[1]).toEqual({
      key: "b",
      ok: false,
      error: { kind: "calc_failed", detail: "item does not fit the slot" },
    });
  });

  it("throws when an item cannot be rendered, instead of measuring another item", async () => {
    const fake = new ItemPowerFake({ dataReleaseId: releaseId });
    const { svc, withBuild } = service(fake, () => {
      throw new Error("Unique FixU1 is not in the data release");
    });
    await expect(svc.screen(request)).rejects.toThrow("not in the data release");
    expect(withBuild).not.toHaveBeenCalled();
  });

  it("serves the calc-fake engine with fantasy values only", async () => {
    const screen = await fakeItemPower(releaseId).screen(request);
    expect(Object.keys(screen.baseStats).every((k) => k.startsWith("fake."))).toBe(true);
    expect(screen.entries.every((e) => e.ok)).toBe(true);
  });
});
