import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync, zstdCompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { CatalogShard } from "@astrolabe/contracts/catalog";
import { TreeBackdrop } from "@astrolabe/contracts/guide";
import {
  buildBackdrop,
  buildPortrait,
  pngSize,
  readConnector,
} from "../src/tree-icons/backdrop.js";
import { decodeLevel, levelFor, readSheet, readSheetSlice } from "../src/tree-icons/dds.js";
import { encodePng } from "../src/tree-icons/png.js";
import { pobAscendancyNames, withCatalogBackdrop } from "../src/tree-icons/catalog-ids.js";
import { treeBackdropSource, type TreeBackdropSource } from "../src/tree-icons/source.js";
import { MemoryCatalog } from "../src/catalog/memory-catalog.js";
import type { CatalogPort } from "../src/ports/catalog.js";
import { CalcFake } from "../src/calc/calc-fake.js";
import { PersistedCalc } from "../src/calc/persisted-calc.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createApp } from "../src/http/app.js";
import { createMemoryLogger } from "../src/logger.js";
import { createPocPipeline } from "../src/pipelines/poc-pipeline.js";
import { RunStore } from "../src/store/run-store.js";
import { CONFIG, RELEASE, SHARDS } from "./fixtures.js";

// Fantasy tree data: names and numbers are made up; only the layout follows the engine's files.

/**
 * A BC7 mode 6 block that is one solid colour: 7-bit endpoints (both the same) and p-bit 0, so
 * each channel decodes to `2 * value`.
 */
function solidBc7Block(r: number, g: number, b: number, a: number): number[] {
  const bits: number[] = [0, 0, 0, 0, 0, 0, 1]; // mode 6
  const push = (value: number, count: number) => {
    for (let i = 0; i < count; i++) bits.push((value >> i) & 1);
  };
  for (const channel of [r, g, b, a]) {
    push(channel, 7);
    push(channel, 7);
  }
  push(0, 2); // p-bits
  while (bits.length < 128) bits.push(0); // indices: all endpoint 0
  const block = new Array<number>(16).fill(0);
  bits.forEach((bit, i) => (block[i >> 3] = (block[i >> 3] ?? 0) | (bit << (i & 7))));
  return block;
}

/**
 * BC7 texture array of `edge` x `edge` slices with `mips` levels. Level L of slice S is one solid
 * colour with red `S * 10 + L` (7-bit), so a test can tell slices and levels apart.
 */
function sheet(slices: number, edge: number, mips: number): Buffer {
  const header = Buffer.alloc(148);
  header.write("DDS ", 0, "latin1");
  header.writeUInt32LE(edge, 12);
  header.writeUInt32LE(edge, 16);
  header.writeUInt32LE(mips, 28);
  header.write("DX10", 84, "latin1");
  header.writeUInt32LE(98, 128);
  header.writeUInt32LE(slices, 140);
  const bytes: number[] = [];
  for (let s = 1; s <= slices; s++) {
    for (let level = 0; level < mips; level++) {
      const blocks = Math.ceil(Math.max(1, edge >> level) / 4) ** 2;
      for (let b = 0; b < blocks; b++) bytes.push(...solidBc7Block(s * 10 + level, 0, 0, 127));
    }
  }
  return Buffer.concat([header, Buffer.from(bytes)]);
}

const solidPng = (width: number, height: number) =>
  encodePng(new Uint8Array(width * height * 4).fill(200), width, height);

const LOOKS = ["LookA", "LookB", "LookC"] as const;
const STATES = ["Normal", "Intermediate", "Active"] as const;

interface FolderOptions {
  /** Leave out the connector pictures of this look. */
  dropLook?: string;
}

async function treeFolder(options: FolderOptions = {}): Promise<{ root: string; dir: string }> {
  const root = await mkdtemp(join(tmpdir(), "tree-backdrop-"));
  const dir = join(root, "src", "TreeData", "0_1");
  await mkdir(dir, { recursive: true });
  // tile, rings and effects in one sheet (16 px, 3 mips); portraits in another
  await writeFile(join(dir, "art_16_16_BC7.dds.zst"), zstdCompressSync(sheet(5, 16, 3)));
  await writeFile(join(dir, "portraits_12_12_BC7.dds.zst"), zstdCompressSync(sheet(2, 12, 2)));
  const assets: Record<string, string[]> = {};
  for (const look of LOOKS) {
    STATES.forEach((state, at) => {
      const file = `${look}_line${String(at)}.png`;
      assets[`${look}LineConnector${state}`] = [file];
    });
    if (look === options.dropLook) continue;
    for (let at = 0; at < STATES.length; at++) {
      await writeFile(join(dir, `${look}_line${String(at)}.png`), solidPng(40, 6));
    }
  }
  const background = { image: "PortraitOne", x: 0, y: 0, width: 500, height: 500 };
  await writeFile(
    join(dir, "tree.json"),
    JSON.stringify({
      assets,
      connectionArt: { default: "LookA", ascendancy: "LookB" },
      classes: [
        {
          name: "ClassOne",
          background: {
            ...background,
            active: { width: 700, height: 700 },
            bg: { width: 650, height: 650 },
          },
          ascendancies: [
            { name: "Asc One", background: { ...background, x: 900, y: -40, width: 300 } },
            { name: "Asc Two", background: { ...background, image: "NoSuchPortrait" } },
          ],
        },
      ],
      ddsCoords: {
        "art_16_16_BC7.dds.zst": {
          Background2: 1,
          BGTree: 2,
          BGTreeActive: 3,
          "effect/one": 4,
          "effect/two": 5,
        },
        "portraits_12_12_BC7.dds.zst": { PortraitOne: 2 },
      },
      nodes: {
        "10": { activeEffectImage: "effect/one" },
        "11": { activeEffectImage: "effect/two", connectionArt: "LookC" },
        "12": { activeEffectImage: "effect/gone" },
        "20": { ascendancyName: "Asc One" },
      },
    }),
  );
  return { root, dir };
}

/** RGBA rows of a PNG made by encodePng (one IDAT, filter "none"). */
function pngPixel(png: Buffer, width: number, x: number, y: number): number[] {
  const rows = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
  const at = y * (width * 4 + 1) + 1 + x * 4;
  return [...rows.subarray(at, at + 4)];
}

const LIMITS = { maxDecompressedBytes: 1 << 20, maxEdge: 64, maxMips: 8, maxSlices: 16 };

describe("dds", () => {
  it("picks the most detailed mip level that fits", () => {
    const sizes = { width: 776, height: 768, mips: 10 };
    expect(levelFor(sizes, 800)).toBe(0);
    expect(levelFor(sizes, 400)).toBe(1);
    expect(levelFor(sizes, 200)).toBe(2);
    expect(levelFor({ width: 8, height: 8, mips: 2 }, 1)).toBe(1);
  });

  it("decodes a mip level of a slice, cut to its size when it is not a multiple of 4", async () => {
    const { dir } = await treeFolder();
    const art = await readSheet(dir, "art_16_16_BC7.dds.zst", LIMITS);
    const top = decodeLevel(art, 2, 0, "ring");
    expect([top.width, top.height, top.rgba[0]]).toEqual([16, 16, 40]); // 7-bit 20 -> 40
    const second = decodeLevel(art, 4, 1, "effect");
    expect([second.width, second.rgba[0]]).toEqual([8, 82]); // 41 -> 82
    const portraits = await readSheet(dir, "portraits_12_12_BC7.dds.zst", LIMITS);
    const cut = decodeLevel(portraits, 2, 1, "portrait"); // 6 x 6, decoded as 8 x 8
    expect([cut.width, cut.height, cut.rgba.length, cut.rgba[0]]).toEqual([6, 6, 144, 42]);
  });

  it("reads one slice of a sheet without the others, with the same pixels", async () => {
    const { dir } = await treeFolder();
    const whole = await readSheet(dir, "art_16_16_BC7.dds.zst", LIMITS);
    const one = await readSheetSlice(dir, "art_16_16_BC7.dds.zst", 4, LIMITS);
    expect(one.data.length).toBeLessThan(whole.data.length);
    expect(decodeLevel(one, 4, 1, "x").rgba).toEqual(decodeLevel(whole, 4, 1, "x").rgba);
    expect(() => decodeLevel(one, 3, 0, "x")).toThrow(/only slice 4/);
    await expect(readSheetSlice(dir, "art_16_16_BC7.dds.zst", 6, LIMITS)).rejects.toThrow(
      /no slice 6/,
    );
  });

  it("refuses a sheet that decompresses past its limit", async () => {
    const { dir } = await treeFolder();
    const small = { ...LIMITS, maxDecompressedBytes: 500 };
    await expect(readSheetSlice(dir, "art_16_16_BC7.dds.zst", 1, small)).rejects.toThrow(
      /more than its limit/,
    );
    await expect(readSheet(dir, "art_16_16_BC7.dds.zst", small)).rejects.toThrow();
  });
});

describe("buildBackdrop", () => {
  it("packs tile, rings and effects and places them in the index", async () => {
    const { dir } = await treeFolder();
    const built = await buildBackdrop(dir);
    const { index } = built;
    expect(index.centre).toMatchObject({ x: 0, y: 0, portraitSize: 500, ringSize: 650 });
    expect(index.centre.litRingSize).toBe(700);
    expect(index.effects).toHaveLength(2);
    expect(index.nodeEffects).toEqual({ "10": 0, "11": 1 });
    // each picture lies where the index says: red is 2 * (slice * 10 + level 0)
    const red = (rect: { x: number; y: number }) =>
      pngPixel(built.png, index.width, rect.x, rect.y)[0];
    expect(red(index.tile)).toBe(20);
    expect(red(index.centre.ring)).toBe(40);
    expect(red(index.centre.litRing)).toBe(60);
    expect(index.effects.map(red)).toEqual([80, 100]);
  });

  it("lists connector looks with their sizes and the nodes with a look of their own", async () => {
    const { dir } = await treeFolder();
    const { index, connectorFiles } = await buildBackdrop(dir);
    expect(Object.keys(index.connectors).sort()).toEqual(["LookA", "LookB", "LookC"]);
    expect(index.connectors["LookA"]?.active).toEqual({ length: 40, width: 6 });
    expect([index.defaultConnector, index.ascendancyConnector]).toEqual(["LookA", "LookB"]);
    expect(index.nodeConnectors).toEqual({ "11": "LookC" });
    expect(connectorFiles["LookC"]?.intermediate).toBe("LookC_line1.png");
  });

  it("lists what the tree data names but its files lack, and leaves it out", async () => {
    const { index, portraits } = await buildBackdrop((await treeFolder()).dir);
    expect(index.missing).toEqual(["NoSuchPortrait", "effect/gone"]);
    expect(index.ascendancies).toEqual({ "Asc One": { x: 900, y: -40, size: 300 } });
    expect(portraits).toEqual({ "Asc One": "PortraitOne" });
  });

  it("lists connector pictures that are named but absent; their nodes get the default look", async () => {
    const { index } = await buildBackdrop((await treeFolder({ dropLook: "LookC" })).dir);
    expect(index.missing).toContain("LookC_line0.png");
    expect(Object.keys(index.connectors).sort()).toEqual(["LookA", "LookB"]);
    expect(index.nodeConnectors).toEqual({});
  });

  it("fails without the pictures of the default look, instead of drawing nothing", async () => {
    const { dir } = await treeFolder({ dropLook: "LookA" });
    await expect(buildBackdrop(dir)).rejects.toThrow(/no connector pictures for LookA/);
  });

  it("builds a portrait from its slice alone", async () => {
    const { dir } = await treeFolder();
    const png = await buildPortrait(dir, "PortraitOne");
    expect(pngSize(png, "portrait")).toEqual({ width: 12, height: 12 });
    expect(pngPixel(png, 12, 0, 0)[0]).toBe(40);
    await expect(buildPortrait(dir, "Nobody")).rejects.toThrow(/no picture Nobody/);
  });

  it("serves connector pictures only when they are PNG files", async () => {
    const { dir } = await treeFolder();
    expect(pngSize(await readConnector(dir, "LookA_line0.png"), "x")).toEqual({
      width: 40,
      height: 6,
    });
    await writeFile(join(dir, "fake.png"), "not a picture");
    await expect(readConnector(dir, "fake.png")).rejects.toThrow(/not a PNG/);
  });
});

/** Catalog with two nodes and an ascendancy whose start node is the PoB node 20. */
function catalogWithAscendancy(): MemoryCatalog {
  const node = (id: string, pobNodeId: number) => ({
    id,
    name: id,
    kind: "small",
    stats: [],
    position: { groupId: "g1", orbit: 0, orbitIndex: 0 },
    connections: [],
    pobNodeId,
  });
  const shards = SHARDS.map((shard) =>
    shard.kind === "ascendancy"
      ? CatalogShard.parse({
          ...shard,
          entities: [
            ...shard.entities,
            {
              id: "Asc/One",
              name: "Fantasy One",
              classId: "FixClassA",
              startNodeId: "Cat/Start",
              nodeIds: [],
            },
          ],
        })
      : shard,
  );
  const nodes = CatalogShard.parse({
    schemaVersion: 1,
    dataReleaseId: RELEASE,
    kind: "passiveNode",
    entities: [node("Cat/Ten", 10), node("Cat/Eleven", 11), node("Cat/Start", 20)],
  });
  return new MemoryCatalog(RELEASE, [...shards.filter((s) => s.kind !== "passiveNode"), nodes]);
}

describe("file names from the tree data", () => {
  it("only reads plain file names of the tree data folder", async () => {
    const { dir } = await treeFolder();
    const file = join(dir, "tree.json");
    const tree = JSON.parse(await readFile(file, "utf8")) as {
      ddsCoords: Record<string, Record<string, number>>;
      assets: Record<string, string[]>;
    };
    tree.ddsCoords["../art_16_16_BC7.dds.zst"] = { Sneaky: 1 };
    tree.assets.LookCLineConnectorNormal = ["../LookC_line0.png"];
    await writeFile(file, JSON.stringify(tree));
    await expect(buildPortrait(dir, "Sneaky")).rejects.toThrow(/no picture Sneaky/);
    await expect(readConnector(dir, "../tree.json")).rejects.toThrow(/not a file name/);
    const built = await buildBackdrop(dir);
    expect(built.index.missing).toContain("LookCLineConnectorNormal");
  });
});

describe("withCatalogBackdrop", () => {
  it("re-keys effects, looks and ascendancies by catalog id", async () => {
    const built = await buildBackdrop((await treeFolder()).dir);
    const catalog = catalogWithAscendancy() as CatalogPort;
    const { backdrop: raw, unmatched } = withCatalogBackdrop(built, catalog);
    const backdrop = TreeBackdrop.parse(raw);
    expect(unmatched).toEqual({ nodes: [], ascendancies: [] });
    expect(backdrop.nodeEffects).toEqual({ "Cat/Ten": 0, "Cat/Eleven": 1 });
    expect(backdrop.nodeConnectors).toEqual({ "Cat/Eleven": "LookC" });
    expect(backdrop.ascendancies).toEqual({ "Asc/One": { x: 900, y: -40, size: 300 } });
    expect(pobAscendancyNames(built, catalog).get("FixAscA1")).toBeUndefined();
  });

  it("returns what the catalog does not know instead of dropping it silently", async () => {
    const built = await buildBackdrop((await treeFolder()).dir);
    const { backdrop, unmatched } = withCatalogBackdrop(
      built,
      new MemoryCatalog(RELEASE, []) as CatalogPort,
    );
    expect(backdrop.nodeEffects).toEqual({});
    expect(backdrop.ascendancies).toEqual({});
    const pobNodes = new Set([
      ...Object.keys(built.index.nodeEffects),
      ...Object.keys(built.index.nodeConnectors),
    ]);
    expect(new Set(unmatched.nodes)).toEqual(pobNodes);
    expect(unmatched.nodes.length).toBeGreaterThan(0);
    expect(unmatched.ascendancies).toEqual(Object.keys(built.index.ascendancies));
    expect(unmatched.ascendancies.length).toBeGreaterThan(0);
  });
});

describe("GET /api/tree/backdrop*", () => {
  const token = "f".repeat(64);
  const headers = { host: "127.0.0.1:1", authorization: `Bearer ${token}` };
  function app(treeBackdrop?: TreeBackdropSource) {
    const store = new RunStore(":memory:");
    const catalog = catalogWithAscendancy();
    const calc = new PersistedCalc(new CalcFake({ dataReleaseId: RELEASE }), store);
    return createApp({
      engine: new ForgeEngine({
        store,
        catalog,
        calc,
        config: CONFIG,
        pipelines: [createPocPipeline(CONFIG.pipelines.poc)],
        calcProfiles: ["default"],
      }),
      catalog,
      calc,
      calcProfiles: ["default"],
      waitLongPollSeconds: 0,
      logger: createMemoryLogger(),
      port: 1,
      allowedOrigins: [],
      defaultPipelineId: "poc",
      accessToken: token,
      ...(treeBackdrop === undefined ? {} : { treeBackdrop }),
    });
  }
  const get = (a: ReturnType<typeof app>, url: string) => a.inject({ method: "GET", url, headers });

  it("answers 404 with a reason when the server has no Path of Building folder", async () => {
    const res = await get(app(), "/api/tree/backdrop.json");
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("no_backdrop");
  });

  it("answers 503 and not an empty backdrop when building fails", async () => {
    const failing: TreeBackdropSource = {
      backdrop: () => Promise.reject(new Error("no sheets")),
      connector: () => Promise.reject(new Error("unused")),
      portrait: () => Promise.reject(new Error("unused")),
    };
    const res = await get(app(failing), "/api/tree/backdrop.png");
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("backdrop_unavailable");
  });

  it("serves the index, the picture, connectors and portraits", async () => {
    const a = app(treeBackdropSource((await treeFolder()).root));
    const index = TreeBackdrop.parse((await get(a, "/api/tree/backdrop.json")).json());
    expect(Object.values(index.ascendancies).map((a) => a.size)).toEqual([300]);
    for (const url of [
      "/api/tree/backdrop.png",
      "/api/tree/backdrop/connector/LookB/active.png",
      `/api/tree/backdrop/ascendancy/${encodeURIComponent("Asc/One")}.png`,
    ]) {
      const res = await get(a, url);
      expect(res.statusCode, url).toBe(200);
      expect(res.headers["content-type"]).toBe("image/png");
    }
  });

  it("answers 404 for names it does not list, and never reads them as paths", async () => {
    const a = app(treeBackdropSource((await treeFolder()).root));
    for (const url of [
      "/api/tree/backdrop/connector/LookB/active",
      "/api/tree/backdrop/connector/LookB/glowing.png",
      "/api/tree/backdrop/connector/toString/active.png",
      "/api/tree/backdrop/connector/LookB/constructor.png",
      `/api/tree/backdrop/connector/${encodeURIComponent("../tree.json")}/active.png`,
      "/api/tree/backdrop/ascendancy/FixAscA1.png",
      `/api/tree/backdrop/ascendancy/${encodeURIComponent("../../tree.json")}`,
    ]) {
      const res = await get(a, url);
      expect(res.statusCode, url).toBe(404);
    }
  });
});
