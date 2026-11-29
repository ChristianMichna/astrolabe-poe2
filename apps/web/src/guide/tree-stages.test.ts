import { describe, expect, it } from "vitest";
import type { ProgressionStage } from "@astrolabe/contracts/build";
import { buildTimeline, stateAt } from "@astrolabe/ui";
import { treeStageInputs } from "./tree-stages";

interface StagePart {
  key: string;
  label: string;
  levelRange: [number, number];
  allocationOrder: string[];
  respecs: string[];
  ascendancy: string[];
}

function stage(p: StagePart): ProgressionStage {
  const { ascendancy, ...rest } = p;
  return {
    ...rest,
    state: { tree: { allocated: [], ascendancy } },
  } as unknown as ProgressionStage;
}

describe("treeStageInputs", () => {
  const stages = [
    stage({
      key: "early",
      label: "Early",
      levelRange: [1, 10],
      allocationOrder: ["N1"],
      respecs: [],
      ascendancy: [],
    }),
    stage({
      key: "late",
      label: "Late",
      levelRange: [11, 20],
      allocationOrder: ["N2"],
      respecs: [],
      ascendancy: ["A1", "A2"],
    }),
    stage({
      key: "end",
      label: "End",
      levelRange: [21, 30],
      allocationOrder: ["N3"],
      respecs: [],
      ascendancy: ["A1", "A2", "A3"],
    }),
  ];

  it("appends the ascendancy nodes a stage adds after its main tree points", () => {
    expect(treeStageInputs(stages).map((s) => s.allocationOrder)).toEqual([
      ["N1"],
      ["N2", "A1", "A2"],
      ["N3", "A3"],
    ]);
  });

  it("lets the timeline show the ascendancy nodes as allocated", () => {
    const timeline = buildTimeline(treeStageInputs(stages));
    expect(timeline.issues).toEqual([]);
    const end = stateAt(timeline, timeline.steps.length);
    expect([...end.allocated]).toEqual(["N1", "N2", "A1", "A2", "N3", "A3"]);
  });

  it("refunds an ascendancy node a later stage no longer carries", () => {
    const changed = [
      ...stages.slice(0, 2),
      stage({
        key: "end",
        label: "End",
        levelRange: [21, 30],
        allocationOrder: ["N3"],
        respecs: [],
        ascendancy: ["A1", "A3"],
      }),
    ];
    const inputs = treeStageInputs(changed);
    expect(inputs[2]?.respecs).toEqual(["A2"]);
    expect(inputs[2]?.allocationOrder).toEqual(["N3", "A3"]);
    const timeline = buildTimeline(inputs);
    expect(timeline.issues).toEqual([]);
    expect([...stateAt(timeline, timeline.steps.length).allocated]).toEqual([
      "N1",
      "N2",
      "A1",
      "N3",
      "A3",
    ]);
  });
});
