import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { TreeIconAtlas } from "@astrolabe/contracts/guide";
import { decodeBc1 } from "../src/tree-icons/bc1.js";
import { decodeBc7 } from "../src/tree-icons/bc7.js";
import { buildIconAtlas, findTreeDataDir, frameNamesOf } from "../src/tree-icons/atlas.js";
import { encodePng } from "../src/tree-icons/png.js";
import type { CatalogPort } from "../src/ports/catalog.js";
import { withCatalogIds } from "../src/tree-icons/catalog-ids.js";
import { treeIconSource, type TreeIconSource } from "../src/tree-icons/source.js";
import { CalcFake } from "../src/calc/calc-fake.js";
import { PersistedCalc } from "../src/calc/persisted-calc.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { createApp } from "../src/http/app.js";
import { createMemoryLogger } from "../src/logger.js";
import { createPocPipeline } from "../src/pipelines/poc-pipeline.js";
import { RunStore } from "../src/store/run-store.js";
import { CONFIG, RELEASE, fixtureCatalog } from "./fixtures.js";

/** A BC1 block that is one solid colour (565 value `c`). */
function solidBlock(c: number): number[] {
  return [c & 255, c >> 8, c & 255, c >> 8, 0, 0, 0, 0];
}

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

/** DDS texture array of 8x8 slices, each one solid colour, one mip level (BC1 or BC7). */
function sheet(colours: number[], format: "BC1" | "BC7" = "BC1"): Buffer {
  const header = Buffer.alloc(148);
  header.write("DDS ", 0, "latin1");
  header.writeUInt32LE(8, 12); // height
  header.writeUInt32LE(8, 16); // width
  header.writeUInt32LE(1, 28); // mip levels
  header.write("DX10", 84, "latin1");
  header.writeUInt32LE(format === "BC1" ? 71 : 98, 128);
  header.writeUInt32LE(colours.length, 140);
  const block = (c: number) =>
    format === "BC1" ? solidBlock(c) : solidBc7Block(c & 127, (c >> 7) & 127, 0, 127);
  const blocks = colours.flatMap((c) => [...block(c), ...block(c), ...block(c), ...block(c)]);
  return Buffer.concat([header, Buffer.from(blocks)]);
}

async function treeFolder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "tree-icons-"));
  for (const version of ["0_4", "0_10"])
    await mkdir(join(root, "src", "TreeData", version), { recursive: true });
  const dir = join(root, "src", "TreeData", "0_10");
  const name = "skills_8_8_BC1.dds.zst";
  const frames = "group-background_8_8_BC7.dds.zst";
  await writeFile(join(dir, name), zstdCompressSync(sheet([0xf800, 0x07e0])));
  await writeFile(join(dir, frames), zstdCompressSync(sheet([1, 2, 3, 4, 5, 6], "BC7")));
  const normal = { alloc: "N+", path: "N~", unalloc: "N-" };
  await writeFile(
    join(dir, "tree.json"),
    JSON.stringify({
      nodes: {
        "1": { icon: "a.dds" },
        "2": { icon: "b.dds", isNotable: true },
        "3": { icon: "a.dds", classesStart: ["Somebody"] },
        "4": { icon: "elsewhere.dds", nodeOverlay: { alloc: "O+", path: "O~", unalloc: "O-" } },
        "5": { isOnlyImage: true },
        "6": { icon: "a.dds", isKeystone: true },
      },
      ddsCoords: {
        [name]: { "a.dds": 1, "b.dds": 2 },
        [frames]: { "N+": 1, "N~": 2, "N-": 3, "O+": 4, "O~": 5, "O-": 6, unused: 1 },
        "other_BC7.dds.zst": { "x.dds": 1 },
      },
      nodeOverlay: { Normal: normal, Keystone: { alloc: "K+", path: "K~", unalloc: "K-" } },
    }),
  );
  return root;
}

describe("decodeBc1", () => {
  it("decodes a solid red block", () => {
    const pixels = decodeBc1(Uint8Array.from(solidBlock(0xf800)), 0, 4, 4);
    expect([...pixels.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
    expect(pixels).toHaveLength(64);
  });
  it("refuses a slice that reaches past the data", () => {
    expect(() => decodeBc1(new Uint8Array(4), 0, 4, 4)).toThrow(/past the end/);
  });
});

describe("decodeBc7", () => {
  it("decodes a solid mode 6 block", () => {
    const pixels = decodeBc7(Uint8Array.from(solidBc7Block(127, 64, 0, 100)), 0, 4, 4);
    expect([...pixels.subarray(0, 4)]).toEqual([254, 128, 0, 200]);
    expect([...pixels.subarray(60, 64)]).toEqual([254, 128, 0, 200]);
  });
  it("decodes the reserved mode as transparent black", () => {
    expect([...decodeBc7(new Uint8Array(16), 0, 4, 4).subarray(0, 4)]).toEqual([0, 0, 0, 0]);
  });
  it("refuses a slice that reaches past the data", () => {
    expect(() => decodeBc7(new Uint8Array(15), 0, 4, 4)).toThrow(/past the end/);
  });
});

describe("frameNamesOf", () => {
  const types = {
    Normal: { alloc: "N+", path: "N~", unalloc: "N-" },
    Notable: { alloc: "T+", path: "T~", unalloc: "T-" },
    Keystone: { alloc: "K+", path: "K~", unalloc: "K-" },
    Socket: { alloc: "S+", path: "S~", unalloc: "S-" },
  };
  it("follows the node type the way Path of Building does", () => {
    expect(frameNamesOf({}, types)?.alloc).toBe("N+");
    expect(frameNamesOf({ isNotable: true }, types)?.alloc).toBe("T+");
    expect(frameNamesOf({ isKeystone: true, isNotable: true }, types)?.alloc).toBe("K+");
    expect(frameNamesOf({ isJewelSocket: true, isNotable: true }, types)?.alloc).toBe("S+");
  });
  it("prefers the node's own frames and draws none on class starts and art-only nodes", () => {
    const own = { alloc: "A+", path: "A~", unalloc: "A-" };
    expect(frameNamesOf({ isNotable: true, nodeOverlay: own }, types)).toEqual(own);
    expect(frameNamesOf({ classesStart: ["X"] }, types)).toBeUndefined();
    expect(frameNamesOf({ isOnlyImage: true }, types)).toBeUndefined();
  });
  it("gives an ascendancy start one fixed frame in every state", () => {
    const names = frameNamesOf({ isAscendancyStart: true, nodeOverlay: types.Normal }, types);
    expect(names?.alloc).toBe(names?.unalloc);
    expect(names?.alloc).not.toBe("N+");
  });
});

describe("encodePng", () => {
  it("writes a PNG header with the size", () => {
    const png = encodePng(new Uint8Array(2 * 3 * 4), 2, 3);
    expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(2);
    expect(png.readUInt32BE(20)).toBe(3);
  });
});

describe("buildIconAtlas", () => {
  it("picks the newest tree folder by number, not by text", async () => {
    const root = await treeFolder();
    expect(await findTreeDataDir(root)).toMatch(/0_10$/);
  });

  it("skips a newer tree folder that has no tree.json (PoB 0.25's WebP-only 1_0)", async () => {
    const root = await treeFolder();
    const newer = join(root, "src", "TreeData", "1_0");
    await mkdir(newer, { recursive: true });
    await writeFile(join(newer, "tree.lua"), "return {}");
    expect(await findTreeDataDir(root)).toMatch(/0_10$/);
  });

  it("gives nodes with the same icon one cell and leaves out nodes without a picture", async () => {
    const root = await treeFolder();
    const { index, png } = await buildIconAtlas(await findTreeDataDir(root));
    expect(index.icons["1"]).toBe(index.icons["3"]);
    expect(index.icons["2"]).not.toBe(index.icons["1"]);
    expect(Object.keys(index.icons).sort()).toEqual(["1", "2", "3", "6"]);
    expect(png.readUInt32BE(16)).toBe(index.width);
  });

  it("gives framed nodes their frame cells and lists frames no sheet holds", async () => {
    const root = await treeFolder();
    const { index, missingFrames } = await buildIconAtlas(await findTreeDataDir(root));
    // 2 icons + 6 frames ("unused" is not wanted)
    expect(index.columns * (index.height / index.cell)).toBeGreaterThanOrEqual(8);
    expect(Object.keys(index.frames).sort()).toEqual(["1", "4"]);
    const normal = index.frameSets[index.frames["1"] ?? -1];
    const own = index.frameSets[index.frames["4"] ?? -1];
    expect(normal).toBeDefined();
    expect(own).toBeDefined();
    expect(new Set(Object.values(normal ?? {})).size).toBe(3);
    expect(own).not.toEqual(normal);
    // no frame: class start (3), art only (5); the notable type (2) has no frames in this tree
    // data and the keystone frames (6) are in no sheet
    expect(missingFrames).toEqual(["K+", "K-", "K~"]);
  });

  it("keeps the frame art's own transparency and masks icons round", async () => {
    const root = await treeFolder();
    const { index, png } = await buildIconAtlas(await findTreeDataDir(root));
    const { inflateSync } = await import("node:zlib");
    const rows = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33))); // the one IDAT chunk
    const stride = index.width * 4 + 1;
    const alphaAt = (cell: number, x: number, y: number) => {
      const left = (cell % index.columns) * index.cell;
      const top = Math.floor(cell / index.columns) * index.cell;
      return rows[(top + y) * stride + 1 + (left + x) * 4 + 3];
    };
    const frameCell = index.frameSets[index.frames["1"] ?? -1]?.allocated ?? -1;
    expect(alphaAt(frameCell, 0, 0)).toBe(254); // mode 6 alpha 127 -> 254, corner kept
    expect(alphaAt(index.icons["1"] ?? -1, 0, 0)).toBe(0); // round mask
  });

  it("finds later slices behind mip levels whose size is not a multiple of 4", async () => {
    // 12x12 BC7 slices with 3 mips (12, 6, 3): 9 + 4 + 1 blocks, not 9 + 1 + 0 (rounded down)
    const blocksPerSlice = 9 + 4 + 1;
    const header = Buffer.alloc(148);
    header.write("DDS ", 0, "latin1");
    header.writeUInt32LE(12, 12);
    header.writeUInt32LE(12, 16);
    header.writeUInt32LE(3, 28);
    header.write("DX10", 84, "latin1");
    header.writeUInt32LE(98, 128);
    header.writeUInt32LE(2, 140);
    // the top level in colour `r`, the smaller levels black: a slice read from the wrong offset
    // starts with black blocks
    const slice = (r: number) =>
      Array.from({ length: blocksPerSlice }, (_, block) =>
        solidBc7Block(block < 9 ? r : 0, 0, 0, 127),
      ).flat();
    const root = await treeFolder();
    const dir = await findTreeDataDir(root);
    const frames = "group-background_12_12_BC7.dds.zst";
    await writeFile(
      join(dir, frames),
      zstdCompressSync(Buffer.concat([header, Buffer.from([...slice(10), ...slice(100)])])),
    );
    await writeFile(
      join(dir, "tree.json"),
      JSON.stringify({
        nodes: { "1": { icon: "a.dds" } },
        ddsCoords: {
          "skills_8_8_BC1.dds.zst": { "a.dds": 1 },
          [frames]: { first: 1, second: 2 },
        },
        nodeOverlay: { Normal: { alloc: "second", path: "first", unalloc: "first" } },
      }),
    );
    const { index, png } = await buildIconAtlas(dir);
    const { inflateSync } = await import("node:zlib");
    const rows = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    // a pixel in the top left block of the slice
    const redAt = (cell: number) => {
      const left = (cell % index.columns) * index.cell;
      const top = Math.floor(cell / index.columns) * index.cell;
      const at = index.cell / 8;
      return rows[(top + at) * (index.width * 4 + 1) + 1 + (left + at) * 4];
    };
    const set = index.frameSets[index.frames["1"] ?? -1];
    expect(redAt(set?.unallocated ?? -1)).toBe(20); // slice 1: 7-bit 10 -> 20
    expect(redAt(set?.allocated ?? -1)).toBe(200); // slice 2: 7-bit 100 -> 200
  });

  it("refuses a sheet whose header claims absurd sizes", async () => {
    const root = await treeFolder();
    const dir = await findTreeDataDir(root);
    const broken = sheet([0xf800]);
    broken.writeUInt32LE(4_000_000_000, 28); // mip levels
    await writeFile(join(dir, "skills_8_8_BC1.dds.zst"), zstdCompressSync(broken));
    await expect(buildIconAtlas(dir)).rejects.toThrow(/implausible header/);
  });

  it("does not keep a failure: a later request builds again", async () => {
    const root = await mkdtemp(join(tmpdir(), "tree-icons-empty-"));
    const source = treeIconSource(root);
    await expect(source()).rejects.toThrow("Could not build");
    const real = await treeFolder();
    const again = treeIconSource(real);
    expect((await again()).index.cell).toBeGreaterThan(0);
  });
});

describe("withCatalogIds", () => {
  const node = (id: string, pobNodeId?: number) => ({
    id,
    name: id,
    kind: "small",
    stats: [],
    position: { groupId: "g1", orbit: 0, orbitIndex: 0 },
    connections: [],
    ...(pobNodeId === undefined ? {} : { pobNodeId }),
  });
  const catalog = {
    list: (kind: string) =>
      kind === "passiveNode"
        ? [node("Cat/A", 10), node("Cat/B", 11), node("Cat/C"), { id: "Broken", entity: {} }].map(
            (entity) => ({ kind, id: entity.id, entity }),
          )
        : [],
  } as unknown as CatalogPort;
  const index = {
    cell: 96,
    columns: 2,
    width: 192,
    height: 96,
    icons: { "10": 1 },
    frameSets: [{ unallocated: 0, canAllocate: 0, allocated: 1 }],
    frames: { "10": 0, "11": 0, "12": 0 },
  };

  it("re-keys by catalog id and lists catalog nodes that have no picture", () => {
    const atlas = TreeIconAtlas.parse(withCatalogIds(index, catalog));
    expect(atlas.icons).toEqual({ "Cat/A": 1 });
    expect(atlas.missing).toEqual(["Cat/B", "Cat/C"]);
  });

  it("re-keys frames too, also for nodes without an icon, and keeps the frame sets", () => {
    const atlas = TreeIconAtlas.parse(withCatalogIds(index, catalog));
    expect(atlas.frames).toEqual({ "Cat/A": 0, "Cat/B": 0 });
    expect(atlas.frameSets).toEqual(index.frameSets);
  });
});

describe("GET /api/tree/icons.*", () => {
  const token = "e".repeat(64);
  const headers = { host: "127.0.0.1:1", authorization: `Bearer ${token}` };
  function app(treeIcons?: TreeIconSource) {
    const store = new RunStore(":memory:");
    const catalog = fixtureCatalog();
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
      ...(treeIcons === undefined ? {} : { treeIcons }),
    });
  }
  const get = (a: ReturnType<typeof app>, url: string) => a.inject({ method: "GET", url, headers });

  it("answers 404 with a reason when the server has no Path of Building folder", async () => {
    const res = await get(app(), "/api/tree/icons.json");
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("no_icons");
  });

  it("answers 503 and not an empty atlas when building fails", async () => {
    const res = await get(
      app(() => Promise.reject(new Error("no sheets"))),
      "/api/tree/icons.png",
    );
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("icons_unavailable");
  });

  it("serves the index and the picture", async () => {
    const root = await treeFolder();
    const a = app(treeIconSource(root));
    const index = await get(a, "/api/tree/icons.json");
    expect(TreeIconAtlas.parse(index.json()).columns).toBeGreaterThan(0);
    const png = await get(a, "/api/tree/icons.png");
    expect(png.headers["content-type"]).toBe("image/png");
    expect(png.rawPayload.subarray(1, 4).toString("latin1")).toBe("PNG");
  });
});
