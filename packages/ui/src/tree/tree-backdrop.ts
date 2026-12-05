import type { TreeConnectorArt } from "@astrolabe/contracts/guide";
import type { TreeBackdropArt } from "./renderer";
import type { TreeArc, TreeEdgeView, TreeNodeView } from "./tree-model";

/*
 * Geometry of what Path of Building draws behind and between the nodes (PassiveTree.lua,
 * BuildConnector and BuildArc; PassiveTreeView.lua, the background and connector drawing;
 * v0.23.1). Pure functions, so the renderer stays thin and this stays testable without WebGL.
 */

/** The states a connection is drawn in, as the contract names its pictures. */
export type ConnectorState = keyof TreeConnectorArt;

/** The looks a connection can take; names as the backdrop index gives them. */
export interface ConnectorLooks {
  readonly defaultConnector: string;
  readonly ascendancyConnector: string;
  /** Nodes with a look of their own. */
  readonly nodeConnectors: Readonly<Record<string, string>>;
}

/**
 * The look of a connection: a node's own look (either end), else the ascendancy look inside an
 * ascendancy, else the default (PassiveTree.lua, BuildConnector).
 */
export function connectorLook(a: TreeNodeView, b: TreeNodeView, looks: ConnectorLooks): string {
  const own = (id: string) =>
    Object.hasOwn(looks.nodeConnectors, id) ? looks.nodeConnectors[id] : undefined;
  return (
    own(a.id) ??
    own(b.id) ??
    (a.ascendancyId !== undefined ? looks.ascendancyConnector : looks.defaultConnector)
  );
}

/**
 * Half extent in tree units of the effect picture under a node: Path of Building sizes notable,
 * keystone and group-centre art to 380 (GetNodeTargetSize, `effect` and OnlyImage).
 */
export const EFFECT_SIZE = 380;

/**
 * Opacity of a node's effect picture: group-centre art always faint, the glow under a node full
 * once it is allocated and faint before (PassiveTreeView.lua: alpha 0.15).
 */
export function effectAlpha(n: TreeNodeView, lit: boolean): number {
  if (n.shape === "decoration") return IDLE_EFFECT_ALPHA;
  return lit ? 1 : IDLE_EFFECT_ALPHA;
}
const IDLE_EFFECT_ALPHA = 0.15;

/**
 * Repeats of the background tile: one per 100 screen pixels (PassiveTreeView.lua draws
 * Background2 with texture coordinates of viewport size / 100).
 */
export const TILE_SCREEN_PX = 100;

/**
 * Rotation of the lit ring around the tree's centre so its mark points to the class start
 * (PassiveTreeView.lua: pi / 2 + atan2 of the start relative to the centre).
 */
export function litRingRotation(
  centre: { x: number; y: number },
  start: { x: number; y: number },
): number {
  return Math.PI / 2 + Math.atan2(start.y - centre.y, start.x - centre.x);
}

/** Vertices, texture coordinates and triangles of connector strips; one mesh per look and state. */
export class StripBuilder {
  private readonly positions: number[] = [];
  private readonly uvs: number[] = [];
  private readonly indices: number[] = [];

  /**
   * @param halfWidth half the drawn thickness in tree units
   * @param repeat tree units after which the picture repeats along the connection
   */
  constructor(
    private readonly halfWidth: number,
    private readonly repeat: number,
  ) {}

  get empty(): boolean {
    return this.indices.length === 0;
  }

  /** A straight connection: one quad, the picture repeated along it. */
  line(a: { x: number; y: number }, b: { x: number; y: number }): void {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length === 0) return;
    const nx = (-dy / length) * this.halfWidth;
    const ny = (dx / length) * this.halfWidth;
    const u = length / this.repeat;
    this.strip([
      [a.x + nx, a.y + ny, a.x - nx, a.y - ny, 0],
      [b.x + nx, b.y + ny, b.x - nx, b.y - ny, u],
    ]);
  }

  /**
   * An arc: the straight connector picture bent along the orbit, in steps of at most `ARC_STEP`
   * radians. Path of Building draws arcs with pictures of their own per orbit (`<Look>Orbit<n>`,
   * up to about 1333 px square); bending the strip comes close at a fraction of the memory
   * (ADR-0009).
   */
  arc(arc: TreeArc): void {
    let sweep = arc.end - arc.start;
    if (arc.anticlockwise) {
      while (sweep > 0) sweep -= 2 * Math.PI;
    } else {
      while (sweep < 0) sweep += 2 * Math.PI;
    }
    const steps = Math.max(1, Math.ceil(Math.abs(sweep) / ARC_STEP));
    const inner = arc.r - this.halfWidth;
    const outer = arc.r + this.halfWidth;
    const rows: [number, number, number, number, number][] = [];
    for (let i = 0; i <= steps; i++) {
      const angle = arc.start + (sweep * i) / steps;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const u = (Math.abs(sweep) * arc.r * i) / steps / this.repeat;
      rows.push([
        arc.cx + cos * outer,
        arc.cy + sin * outer,
        arc.cx + cos * inner,
        arc.cy + sin * inner,
        u,
      ]);
    }
    this.strip(rows);
  }

  /** Connects rows of (left x, left y, right x, right y, u) into quads. */
  private strip(rows: readonly (readonly [number, number, number, number, number])[]): void {
    const first = this.positions.length / 2;
    for (const [lx, ly, rx, ry, u] of rows) {
      this.positions.push(lx, ly, rx, ry);
      this.uvs.push(u, 0, u, 1);
    }
    for (let i = 0; i < rows.length - 1; i++) {
      const at = first + i * 2;
      this.indices.push(at, at + 1, at + 2, at + 1, at + 3, at + 2);
    }
  }

  build(): { positions: Float32Array; uvs: Float32Array; indices: Uint32Array } {
    return {
      positions: Float32Array.from(this.positions),
      uvs: Float32Array.from(this.uvs),
      indices: Uint32Array.from(this.indices),
    };
  }
}

/** Largest angle of one arc step: 5 degrees keeps the bend smooth on the widest orbits. */
const ARC_STEP = Math.PI / 36;

/** Adds one connection of the view to a strip builder (arc where the release gives one). */
export function addConnection(
  builder: StripBuilder,
  edge: TreeEdgeView,
  nodes: ReadonlyMap<string, TreeNodeView>,
): void {
  const a = nodes.get(edge.a);
  const b = nodes.get(edge.b);
  if (a === undefined || b === undefined) return;
  if (edge.arc !== undefined) builder.arc(edge.arc);
  else builder.line(a, b);
}

/**
 * The backdrop of a tree that has its ascendancy drawn in it (as Path of Building draws it): the
 * main backdrop plus the ascendancy's portrait at its own place. Without a portrait, the main one.
 */
export function backdropWithAscendancy(backdrop: {
  readonly main: TreeBackdropArt;
  readonly ascendancy?: TreeBackdropArt;
}): TreeBackdropArt {
  const portrait = backdrop.ascendancy?.portrait;
  return portrait === undefined
    ? backdrop.main
    : { ...backdrop.main, ascendancyPortrait: portrait };
}
