import { z } from "zod";
import { PassiveGroup, PassiveNode } from "../catalog/entities.js";
import { AscendancyId, PassiveNodeId } from "../common/ids.js";
import { DataReleaseId } from "../common/version.js";

/**
 * The passive tree of the data release the server runs with (server: GET /api/tree): every
 * node and group with its geometry, so the window can draw a guide's allocation. An entry the
 * server cannot read as a node or group is not left out silently; it is listed in `skipped`.
 */
export const PassiveTreeData = z.object({
  dataReleaseId: DataReleaseId,
  passiveNodes: z.array(PassiveNode),
  passiveGroups: z.array(PassiveGroup),
  /** `<kind>:<id>` of catalog entries that did not match their schema and are not in the lists. */
  skipped: z.array(z.string().min(1)),
});
export type PassiveTreeData = z.infer<typeof PassiveTreeData>;

/** Index of a cell in the node icon atlas (row-major, from 0). */
const AtlasCell = z.number().int().nonnegative();

/**
 * The frame drawn around a node, one cell per state, as the engine's tree data assigns it to the
 * node's type (or to the node itself, e.g. in an ascendancy). Frame cells are not round-masked;
 * they keep the transparency of the source art.
 */
export const TreeNodeFrames = z.object({
  /** Not allocated. */
  unallocated: AtlasCell,
  /** Not allocated, on the path to an allocation. */
  canAllocate: AtlasCell,
  allocated: AtlasCell,
});
export type TreeNodeFrames = z.infer<typeof TreeNodeFrames>;

/**
 * Index of the node icon atlas (server: GET /api/tree/icons.json; the picture is
 * GET /api/tree/icons.png). The atlas is a grid of square cells, row by row; a cell holds the
 * round-masked icon of one or more passive nodes, or one node frame. The picture is built from
 * the passive tree data of the engine at run time and is not part of the data release.
 */
export const TreeIconAtlas = z
  .object({
    /** Edge length of one cell in pixels. */
    cell: z.number().int().positive(),
    /** Cells per row. */
    columns: z.number().int().positive(),
    /** Width of the picture in pixels; `cell * columns`. */
    width: z.number().int().positive(),
    /** Height of the picture in pixels; a whole number of rows. */
    height: z.number().int().positive(),
    /** Catalog node id to cell index (row-major, from 0). */
    icons: z.record(PassiveNodeId, AtlasCell),
    /** Catalog node ids without a picture; they stay without one, never get a stand-in. */
    missing: z.array(PassiveNodeId),
    /** The distinct frames of the atlas (since 0.47.0). */
    frameSets: z.array(TreeNodeFrames).default([]),
    /**
     * Catalog node id to its index in `frameSets` (since 0.47.0). A node without an entry has no
     * frame in the engine's tree data (e.g. class starts) and is drawn without one.
     */
    frames: z.record(PassiveNodeId, z.number().int().nonnegative()).default({}),
  })
  .superRefine((atlas, ctx) => {
    if (atlas.width !== atlas.cell * atlas.columns) {
      ctx.addIssue({ code: "custom", path: ["width"], message: "width must be cell * columns" });
    }
    if (atlas.height % atlas.cell !== 0) {
      ctx.addIssue({
        code: "custom",
        path: ["height"],
        message: "height must be a whole number of rows",
      });
      return;
    }
    const cells = atlas.columns * (atlas.height / atlas.cell);
    for (const [id, index] of Object.entries(atlas.icons)) {
      if (index >= cells) {
        ctx.addIssue({
          code: "custom",
          path: ["icons", id],
          message: `cell ${index} is outside the picture (${cells} cells)`,
        });
      }
    }
    atlas.frameSets.forEach((set, at) => {
      for (const [state, index] of Object.entries(set)) {
        if (index >= cells) {
          ctx.addIssue({
            code: "custom",
            path: ["frameSets", at, state],
            message: `cell ${index} is outside the picture (${cells} cells)`,
          });
        }
      }
    });
    for (const [id, set] of Object.entries(atlas.frames)) {
      if (set >= atlas.frameSets.length) {
        ctx.addIssue({
          code: "custom",
          path: ["frames", id],
          message: `frame set ${set} does not exist (${atlas.frameSets.length} sets)`,
        });
      }
    }
    const seen = new Set<string>();
    atlas.missing.forEach((id, at) => {
      if (seen.has(id) || Object.hasOwn(atlas.icons, id)) {
        ctx.addIssue({
          code: "custom",
          path: ["missing", at],
          message: `node ${id} is listed twice or also has a picture`,
        });
      }
      seen.add(id);
    });
  });

export type TreeIconAtlas = z.infer<typeof TreeIconAtlas>;

/** A rectangle of the backdrop picture, in pixels from its top left corner. */
export const BackdropRect = z.object({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type BackdropRect = z.infer<typeof BackdropRect>;

/** A length in tree units (the unit of node positions). */
const TreeLength = z.number().positive();

/**
 * One connector picture: a straight strip that is repeated along a connection and bent along an
 * arc. `length` is the distance in tree units after which it repeats, `width` the thickness of the
 * drawn connection. The picture is GET /api/tree/backdrop/connector/<art>/<state>.png.
 */
export const TreeConnectorImage = z.object({ length: TreeLength, width: TreeLength });
export type TreeConnectorImage = z.infer<typeof TreeConnectorImage>;

/** The connector pictures of one look, per state of the connection. */
export const TreeConnectorArt = z.object({
  /** Neither end allocated. */
  normal: TreeConnectorImage,
  /** On a path that is being allocated. */
  intermediate: TreeConnectorImage,
  /** Both ends allocated. */
  active: TreeConnectorImage,
});
export type TreeConnectorArt = z.infer<typeof TreeConnectorArt>;

/** Names an object already has; a look by such a name would resolve to the object's own members. */
const RESERVED_NAMES: ReadonlySet<string> = new Set(
  Object.getOwnPropertyNames(Object.prototype).concat("prototype"),
);

/** Name of a connector look; it is part of the picture's URL. */
const ConnectorArtName = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/)
  .refine((name) => !RESERVED_NAMES.has(name), { message: "reserved name" });

/**
 * What the engine draws behind and between the nodes of the passive tree (server:
 * GET /api/tree/backdrop.json, since 0.48.0): the picture GET /api/tree/backdrop.png with the
 * background tile, the ring around the tree's centre and the node effects; the connector pictures
 * (one URL each, see TreeConnectorImage); and per ascendancy the place of its portrait (the
 * picture is GET /api/tree/backdrop/ascendancy/<ascendancyId>.png; the window encodes the id
 * with encodeURIComponent, the server only looks it up and never uses it as a path). Like the
 * icon atlas it is built from the engine's tree data at run time and is not part of the data
 * release. Sizes in tree units are half extents, as the engine draws them.
 */
export const TreeBackdrop = z
  .object({
    /** Size of the backdrop picture in pixels. */
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    /** The background pattern; repeated across the view in screen space. */
    tile: BackdropRect,
    /** The tree's centre: the ascendancy portrait, a lit ring that points to the class start, and the ring. */
    centre: z.object({
      x: z.number(),
      y: z.number(),
      /** Half extent of the portrait drawn in the centre. */
      portraitSize: TreeLength,
      ring: BackdropRect,
      ringSize: TreeLength,
      litRing: BackdropRect,
      litRingSize: TreeLength,
    }),
    /** Pictures drawn under nodes (the glow of notables, the art of group centres). */
    effects: z.array(BackdropRect),
    /** Catalog node id to its index in `effects`. */
    nodeEffects: z.record(PassiveNodeId, z.number().int().nonnegative()),
    connectors: z.record(ConnectorArtName, TreeConnectorArt),
    /** The look of connections in the main tree and in an ascendancy. */
    defaultConnector: ConnectorArtName,
    ascendancyConnector: ConnectorArtName,
    /** Nodes with a look of their own; it applies to every connection of the node. */
    nodeConnectors: z.record(PassiveNodeId, ConnectorArtName),
    /** Ascendancy id to the centre and half extent of its portrait in its part of the tree. */
    ascendancies: z.record(
      AscendancyId,
      z.object({ x: z.number(), y: z.number(), size: TreeLength }),
    ),
    /** Names of pictures the engine's tree data refers to but its files lack; they are not drawn. */
    missing: z.array(z.string().min(1)),
  })
  .superRefine((backdrop, ctx) => {
    const inside = (rect: BackdropRect, path: (string | number)[]) => {
      if (rect.x + rect.width > backdrop.width || rect.y + rect.height > backdrop.height) {
        ctx.addIssue({ code: "custom", path, message: "rectangle is outside the picture" });
      }
    };
    inside(backdrop.tile, ["tile"]);
    inside(backdrop.centre.ring, ["centre", "ring"]);
    inside(backdrop.centre.litRing, ["centre", "litRing"]);
    backdrop.effects.forEach((rect, at) => inside(rect, ["effects", at]));
    for (const [id, index] of Object.entries(backdrop.nodeEffects)) {
      if (index >= backdrop.effects.length) {
        ctx.addIssue({
          code: "custom",
          path: ["nodeEffects", id],
          message: `effect ${index} does not exist (${backdrop.effects.length} effects)`,
        });
      }
    }
    const known = (name: string, path: (string | number)[]) => {
      if (!Object.hasOwn(backdrop.connectors, name)) {
        ctx.addIssue({ code: "custom", path, message: `connector look ${name} does not exist` });
      }
    };
    known(backdrop.defaultConnector, ["defaultConnector"]);
    known(backdrop.ascendancyConnector, ["ascendancyConnector"]);
    for (const [id, name] of Object.entries(backdrop.nodeConnectors)) {
      known(name, ["nodeConnectors", id]);
    }
    const seen = new Set<string>();
    backdrop.missing.forEach((name, at) => {
      if (seen.has(name)) {
        ctx.addIssue({ code: "custom", path: ["missing", at], message: `${name} is listed twice` });
      }
      seen.add(name);
    });
  });
export type TreeBackdrop = z.infer<typeof TreeBackdrop>;
