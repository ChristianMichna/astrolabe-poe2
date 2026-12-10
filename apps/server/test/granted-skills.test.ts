import { describe, expect, it } from "vitest";
import { BuildState } from "@astrolabe/contracts/build";
import type { PassiveNode } from "@astrolabe/contracts/catalog";
import type { AscendancyId, PassiveNodeId } from "@astrolabe/contracts/common";
import { TreeGraph } from "@astrolabe/optimizer";
import { skillGrantingNodes, withPathsFirst } from "../src/calc/granted-skills.js";

const node = (id: string, connections: string[], lines: string[] = []): PassiveNode =>
  ({
    id,
    name: id,
    kind: "small",
    stats: lines.map((text) => ({ text })),
    unresolved: [],
    position: { groupId: "g", orbit: 0, orbitIndex: 0 },
    connections,
    arcs: [],
    classStartFor: [],
    ascendancyId: "FixAsc",
  }) as never as PassiveNode;

/** start - A1 - A2 on one branch, start - H1 - H2 (grants the hound) on the other. */
const nodes = [
  node("Start", ["A1", "H1"]),
  node("A1", ["Start", "A2"]),
  node("A2", ["A1"]),
  node("H1", ["Start", "H2"]),
  node("H2", ["H1"], ["Grants Skill: Fixture Hound"]),
  node("L", ["A2"], ["Grants Skill: Level 5 Fixture Other"]),
];
const names: Record<string, string> = { GemMain: "Fixture Main", GemHound: "Fixture Hound" };
const gemName = (id: string): string | undefined => names[id];
const unique = (): number => 1;
const state = (gems: string[]): BuildState =>
  BuildState.parse({
    classId: "FixClass",
    level: 90,
    tree: { allocated: [] },
    skills: gems.map((gemId, i) => ({
      key: `s${String(i)}`,
      role: i === 0 ? "main" : "secondary",
      gem: { gemId, level: 20 },
      supports: [],
    })),
    items: [],
  });

describe("skillGrantingNodes", () => {
  it("finds the node whose 'Grants Skill' line names a skill of the setups", () => {
    expect(skillGrantingNodes(nodes, state(["GemMain", "GemHound"]), gemName, unique)).toEqual({
      nodes: ["H2"],
      ambiguous: [],
    });
  });

  it("finds nothing when no setup uses the granted skill", () => {
    expect(skillGrantingNodes(nodes, state(["GemMain"]), gemName, unique).nodes).toEqual([]);
  });

  it("reads the level form of the line", () => {
    const other = { ...names, GemOther: "Fixture Other" };
    expect(
      skillGrantingNodes(
        nodes,
        state(["GemOther"]),
        (id) => other[id as keyof typeof other],
        unique,
      ).nodes,
    ).toEqual(["L"]);
  });

  it("never guesses a granted name that several gems share", () => {
    expect(skillGrantingNodes(nodes, state(["GemMain", "GemHound"]), gemName, () => 2)).toEqual({
      nodes: [],
      ambiguous: [{ nodeId: "H2", name: "Fixture Hound" }],
    });
  });
});

describe("withPathsFirst", () => {
  const graph = TreeGraph.buildAscendancy(
    nodes,
    "FixAsc" as AscendancyId,
    "Start" as PassiveNodeId,
  );

  it("puts the path to the granting node in front, so the first points take it", () => {
    const order = graph.allocationOrder(withPathsFirst(graph, ["A1", "A2", "H1", "H2"], ["H2"]));
    expect(order).toEqual(["H1", "H2", "A1", "A2"]);
  });

  it("keeps the order when the granting node is not part of the list", () => {
    expect(withPathsFirst(graph, ["A1", "A2"], ["H2"])).toEqual(["A1", "A2"]);
  });
});
