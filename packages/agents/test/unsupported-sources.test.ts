import { describe, expect, it } from "vitest";
import { UnsupportedModSource } from "@astrolabe/contracts/calc";
import type { CatalogPort } from "../src/ports.js";
import { describeUnsupportedSources } from "../src/unsupported-sources.js";

// Fantasy passive nodes: two with catalog names, one in the catalog without a name.
const NAMES: Record<string, string | undefined> = {
  fix_node: "Fixture Node",
  fix_socket: "Fixture Socket",
  fix_nameless: undefined,
};
const catalog = {
  get: (ref: { kind: string; id: string }) =>
    ref.kind === "passiveNode" && ref.id in NAMES
      ? { kind: "passiveNode", id: ref.id, name: NAMES[ref.id], entity: {} }
      : undefined,
} as never as CatalogPort;
/** Sources go through the contract, as the engine's results do. */
const say = (...sources: object[]) =>
  describeUnsupportedSources(
    catalog,
    sources.map((s) => UnsupportedModSource.parse(s)),
  );

describe("describeUnsupportedSources", () => {
  it("names an item by its slot and a passive by its catalog name", () => {
    expect(say({ kind: "item", slot: "Fixture Slot" })).toBe("the item in Fixture Slot");
    expect(say({ kind: "passive", nodeId: "fix_node" })).toBe("the passive Fixture Node");
  });

  it("names a tree jewel after its socket node when the catalog has it", () => {
    expect(say({ kind: "item", slot: "Jewel fix_socket" })).toBe(
      "the jewel in socket Fixture Socket",
    );
  });

  it("says a node is unknown instead of guessing a name", () => {
    expect(say({ kind: "passive", nodeId: "fix_missing" })).toBe(
      "the passive fix_missing (not in the catalog)",
    );
    expect(say({ kind: "item", slot: "Jewel fix_missing" })).toBe("the item in Jewel fix_missing");
    // A node in the catalog without a name is not called missing from it.
    expect(say({ kind: "passive", nodeId: "fix_nameless" })).toBe(
      "the passive fix_nameless (no catalog name)",
    );
    // A socket node without a catalog name keeps the slot as PoB names it.
    expect(say({ kind: "item", slot: "Jewel fix_nameless" })).toBe(
      "the item in Jewel fix_nameless",
    );
  });

  it("joins the sources as A, B and C in the engine's order", () => {
    expect(
      say(
        { kind: "item", slot: "Fixture Slot" },
        { kind: "passive", nodeId: "fix_node" },
        { kind: "item", slot: "Jewel fix_socket" },
      ),
    ).toBe(
      "the item in Fixture Slot, the passive Fixture Node and the jewel in socket Fixture Socket",
    );
    expect(say()).toBe("");
  });
});
