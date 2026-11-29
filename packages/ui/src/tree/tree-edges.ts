import type { PassiveTreeView, TreeEdgeView, TreeNodeShape } from "./tree-model";

/** The parts of a highlight the edge split needs (see TreeHighlight in renderer.ts). */
export interface EdgeHighlight {
  readonly allocated: ReadonlySet<string>;
  readonly added: ReadonlySet<string>;
  readonly refunded: ReadonlySet<string>;
}

export interface EdgeSplit {
  readonly kept: TreeEdgeView[];
  readonly fresh: TreeEdgeView[];
  readonly refunded: TreeEdgeView[];
}

/**
 * Start nodes count as allocated without being listed: the class start of the main tree and the
 * ascendancy start of the inset (the build state's ascendancy list, as the optimizer writes it,
 * leaves the start out).
 */
const IMPLICIT: ReadonlySet<TreeNodeShape> = new Set<TreeNodeShape>([
  "classStart",
  "ascendancyStart",
]);

/** Splits the edges of a view into allocated (kept or new in this stage) and refunded ones. */
export function splitEdges(view: PassiveTreeView, h: EdgeHighlight): EdgeSplit {
  const kept: TreeEdgeView[] = [];
  const fresh: TreeEdgeView[] = [];
  const refunded: TreeEdgeView[] = [];
  const on = (id: string): boolean => {
    const shape = view.nodes.get(id)?.shape;
    return (shape !== undefined && IMPLICIT.has(shape)) || h.allocated.has(id);
  };
  for (const edge of view.edges) {
    const aOn = on(edge.a);
    const bOn = on(edge.b);
    if (edge.classStart && !(h.allocated.has(edge.a) || h.allocated.has(edge.b))) continue;
    if (aOn && bOn) {
      (h.added.has(edge.a) || h.added.has(edge.b) ? fresh : kept).push(edge);
    } else if (
      (h.refunded.has(edge.a) || h.refunded.has(edge.b)) &&
      (aOn || bOn || (h.refunded.has(edge.a) && h.refunded.has(edge.b)))
    ) {
      refunded.push(edge);
    }
  }
  return { kept, fresh, refunded };
}

/**
 * Ascendancy starts to draw as allocated: listed nowhere in the build, they count as allocated once
 * a node next to them is (a class start is drawn by its own frame and is not filled).
 */
export function implicitStarts(view: PassiveTreeView, h: EdgeHighlight): string[] {
  const out = new Set<string>();
  for (const edge of view.edges) {
    for (const [start, other] of [
      [edge.a, edge.b],
      [edge.b, edge.a],
    ] as const) {
      if (view.nodes.get(start)?.shape === "ascendancyStart" && h.allocated.has(other)) {
        if (!h.allocated.has(start)) out.add(start);
      }
    }
  }
  return [...out];
}
