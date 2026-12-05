import { describe, expect, it } from "vitest";
import { GROUPS, node } from "./fixtures.test-util";
import { pathTo, refund, rootsOf } from "./tree-edit";
import { buildTreeView } from "./tree-model";

/*
 * Made-up graph: start S of Fakeclass, T start of another class.
 *   S – a – b – c – e
 *        \– d –/
 *   T – t – c
 */
function view() {
  return buildTreeView(
    [
      node({ id: "1", x: 0, classStartFor: ["Fakeclass"], connections: ["10"] }),
      node({ id: "2", x: 900, classStartFor: ["Other"], connections: ["20"] }),
      node({ id: "10", x: 100, connections: ["11", "13"] }),
      node({ id: "11", x: 200, connections: ["12"] }),
      node({ id: "13", x: 200, y: 100, connections: ["12"] }),
      node({ id: "12", x: 300, connections: ["14"] }),
      node({ id: "14", x: 400 }),
      node({ id: "20", x: 800, connections: ["12"] }),
    ],
    GROUPS,
  );
}

describe("pathTo", () => {
  const v = view();
  const roots = rootsOf(v, "Fakeclass");

  it("finds the class start of the class only", () => {
    expect([...roots]).toEqual(["1"]);
  });

  it("takes the shortest path from the start, the lower id on a tie, the target last", () => {
    expect(pathTo(v, roots, new Set(), "12")).toEqual(["10", "11", "12"]);
  });

  it("starts from the allocated tree", () => {
    expect(pathTo(v, roots, new Set(["10", "13"]), "14")).toEqual(["12", "14"]);
    expect(pathTo(v, roots, new Set(["10"]), "10")).toEqual([]);
  });

  it("never runs through another class's start", () => {
    expect(pathTo(v, roots, new Set(), "20")).toEqual(["10", "11", "12", "20"]);
    expect(pathTo(v, roots, new Set(), "2")).toBeUndefined();
  });
});

describe("pathTo with an unlock condition", () => {
  // S – a – b – c, the first passive of the ascendancy "k" unlocks "locked" next to b
  const locked = () =>
    buildTreeView(
      [
        node({ id: "1", x: 0, classStartFor: ["Fakeclass"], connections: ["10"] }),
        node({ id: "10", x: 100, connections: ["11"] }),
        node({ id: "11", x: 200, connections: ["12", "13"] }),
        node({ id: "12", x: 300, name: "Locked", unlockedBy: { nodeIds: ["99"] } }),
        node({ id: "13", x: 300, y: 100, connections: ["14"] }),
        node({ id: "14", x: 400, unlockedBy: { nodeIds: ["99"] } }),
        node({ id: "99", x: 0, y: 500, name: "The Key", ascendancyId: "k" }),
      ],
      GROUPS,
    );
  const v = locked();
  const roots = rootsOf(v, "Fakeclass");

  it("offers no path to a passive whose unlocking passive is not allocated", () => {
    expect(pathTo(v, roots, new Set(["10", "11"]), "12")).toBeUndefined();
  });

  it("names the passives that unlock it", () => {
    expect(v.nodes.get("12")?.unlockedBy).toEqual({ nodeIds: ["99"], names: ["The Key"] });
    expect(v.nodes.get("10")?.unlockedBy).toBeUndefined();
  });

  it("takes it once the unlocking passive is allocated, even from another view", () => {
    expect(pathTo(v, roots, new Set(["99"]), "12")).toEqual(["10", "11", "12"]);
  });

  it("never runs through a locked passive", () => {
    expect(pathTo(v, roots, new Set(), "14")).toBeUndefined();
    expect(pathTo(v, roots, new Set(["99"]), "14")).toEqual(["10", "11", "13", "14"]);
  });
});

describe("refund", () => {
  const v = view();
  const roots = rootsOf(v, "Fakeclass");

  it("drops what hangs only on the refunded passive", () => {
    const kept = refund(v, roots, new Set(["10", "11", "12", "14"]), "11");
    expect([...kept].sort()).toEqual(["10"]);
  });

  it("keeps what another branch still connects", () => {
    const kept = refund(v, roots, new Set(["10", "11", "13", "12", "14"]), "11");
    expect([...kept].sort()).toEqual(["10", "12", "13", "14"]);
  });

  it("leaves passives of other views alone", () => {
    const kept = refund(v, roots, new Set(["10", "11", "999"]), "11");
    expect([...kept].sort()).toEqual(["10", "999"]);
  });
});
