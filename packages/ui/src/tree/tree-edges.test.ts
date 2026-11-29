import { describe, expect, it } from "vitest";
import { GROUPS, sampleTree } from "./fixtures.test-util";
import { splitEdges } from "./tree-edges";
import { buildTreeView } from "./tree-model";

const none = new Set<string>();
const pair = (e: { a: string; b: string }) => [e.a, e.b].sort().join("-");

describe("splitEdges", () => {
  it("lights the edge from the ascendancy start without the start being listed", () => {
    const inset = buildTreeView(sampleTree(), GROUPS, {
      include: (n) => n.ascendancyId === "Fake1",
    });
    const split = splitEdges(inset, { allocated: new Set(["x2"]), added: none, refunded: none });
    expect(split.kept.map(pair)).toEqual(["x1-x2"]);
  });

  it("leaves the ascendancy start dark while nothing next to it is allocated", () => {
    const inset = buildTreeView(sampleTree(), GROUPS, {
      include: (n) => n.ascendancyId === "Fake1",
    });
    const split = splitEdges(inset, { allocated: none, added: none, refunded: none });
    expect([...split.kept, ...split.fresh, ...split.refunded]).toEqual([]);
  });

  it("marks the edges of new points as fresh and keeps the class start rule", () => {
    const main = buildTreeView(sampleTree(), GROUPS, { include: (n) => !n.ascendancyId });
    const split = splitEdges(main, {
      allocated: new Set(["a", "b"]),
      added: new Set(["b"]),
      refunded: none,
    });
    expect(split.kept.map(pair)).toEqual(["S-a"]);
    expect(split.fresh.map(pair)).toEqual(["a-b"]);
  });
});
