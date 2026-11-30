import { z } from "zod";
import { PassiveGroup, PassiveNode } from "../catalog/entities.js";
import { PassiveNodeId } from "../common/ids.js";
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
      if (seen.has(id) || id in atlas.icons) {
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
