import { describe, expect, it } from "vitest";
import { itemSlotsFrom } from "../src/normalize/release-facts.ts";

const known = {
  itemClasses: new Set(["Ring", "Flask"]),
  baseClassOf: new Map([
    ["Metadata/Items/Flasks/Life1", "Flask"],
    ["Plain Ring", "Ring"],
  ]),
  baseIdOfKey: new Map([["Metadata/Items/Flasks/Life1", "Metadata/Items/Flasks/Life1"]]),
};

describe("itemSlotsFrom", () => {
  it("accepts the third weapon set of PoB 0.25", () => {
    const res = itemSlotsFrom(
      { "Weapon 1 Set 3": { order: 1, label: "Weapon 1", weaponSet: 3, itemClasses: ["Ring"] } },
      known,
    );
    expect(res.errors).toEqual([]);
    expect(res.slots[0]?.weaponSet).toBe(3);
  });

  it("names partial bases by catalog id, translating PoB's key", () => {
    const keyed = {
      ...known,
      baseClassOf: new Map([["Life Flask", "Flask"], ...known.baseClassOf]),
      baseIdOfKey: new Map([["Metadata/Items/Flasks/Life1", "Life Flask"]]),
    };
    const res = itemSlotsFrom(
      {
        Flask: {
          order: 1,
          label: "Flask",
          itemClasses: [],
          partialBases: ["Metadata/Items/Flasks/Life1"],
        },
      },
      keyed,
    );
    expect(res.errors).toEqual([]);
    expect(res.slots[0]?.partialBases).toEqual(["Life Flask"]);
  });

  it("reports a partial base that is not in the catalog", () => {
    const res = itemSlotsFrom(
      { Flask: { order: 1, label: "Flask", itemClasses: [], partialBases: ["Nope"] } },
      known,
    );
    expect(res.errors).toContainEqual({
      kind: "itemSlot",
      id: "Flask",
      message: "base Nope is not in the catalog",
    });
  });
});
