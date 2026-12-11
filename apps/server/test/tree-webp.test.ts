import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildIconAtlas, findTreeDataDir } from "../src/tree-icons/atlas.js";
import { readTreeData } from "../src/tree-icons/tree-data.js";
import { decodeWebp, shrinkTo } from "../src/tree-icons/webp.js";
import { WEBP_DECODER_WASM_BASE64 } from "../src/tree-icons/webp-wasm.js";

const require = createRequire(import.meta.url);

/** A lossless WebP of the given pixels, made with the encoder of the same @jsquash/webp package. */
async function webp(width: number, height: number, pixel: (x: number, y: number) => number[]) {
  const encoder = await import("@jsquash/webp/encode.js");
  const wasm = await readFile(require.resolve("@jsquash/webp/codec/enc/webp_enc.wasm"));
  const { WebAssembly: wasmApi } = globalThis as unknown as {
    WebAssembly: { compile(bytes: Uint8Array): Promise<unknown> };
  };
  await encoder.init((await wasmApi.compile(wasm)) as never);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
  }
  return Buffer.from(
    await encoder.default({ data, width, height, colorSpace: "srgb" } as never, { lossless: 1 }),
  );
}

describe("embedded WebP decoder", () => {
  it("is the wasm file of the installed @jsquash/webp", async () => {
    const file = await readFile(require.resolve("@jsquash/webp/codec/dec/webp_dec.wasm"));
    expect(Buffer.from(WEBP_DECODER_WASM_BASE64, "base64").equals(file)).toBe(true);
  });

  it("decodes pixels and refuses other data", async () => {
    const bytes = await webp(4, 2, (x) => (x < 2 ? [255, 0, 0, 255] : [0, 255, 0, 128]));
    const picture = await decodeWebp(bytes, "test.webp");
    expect([picture.width, picture.height]).toEqual([4, 2]);
    expect([...picture.rgba.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
    expect([...picture.rgba.subarray(8, 12)]).toEqual([0, 255, 0, 128]);
    await expect(decodeWebp(Buffer.from("not a picture at all"), "x.webp")).rejects.toThrow(
      /not a WebP/,
    );
  });

  it("halves a picture until it fits", () => {
    const rgba = new Uint8Array(8 * 8 * 4).fill(200);
    const small = shrinkTo({ rgba, width: 8, height: 8 }, 2);
    expect([small.width, small.height]).toEqual([2, 2]);
    expect([...small.rgba.subarray(0, 4)]).toEqual([200, 200, 200, 200]);
  });
});

describe("WebP tree data (PoB 0.25)", () => {
  async function folder(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "tree-webp-"));
    const dir = join(root, "src", "TreeData", "1_0");
    await mkdir(dir, { recursive: true });
    // two 4x4 icons side by side (red, green) and two 4x4 frames (blue, white)
    await writeFile(
      join(dir, "skills.webp"),
      await webp(8, 4, (x) => (x < 4 ? [255, 0, 0, 255] : [0, 255, 0, 255])),
    );
    await writeFile(
      join(dir, "frame.webp"),
      await webp(8, 4, (x) => (x < 4 ? [0, 0, 255, 255] : [255, 255, 255, 255])),
    );
    await writeFile(
      join(dir, "tree.lua"),
      `return {
        nodes={
          [1]={ icon="a.png", name="One" },
          [2]={ icon="b.png", isNotable=true },
          [3]={ icon="none.png" },
        },
        nodeOverlay={
          Normal={ alloc="F1", path="F1", unalloc="F1" },
          Notable={ alloc="F2", path="F2", unalloc="F2" }
        },
        ddsCoords={},
        spriteCoords={
          ["skills.webp"]={ ["a.png"]={ h=4, w=4, x=0, y=0 }, ["b.png"]={ h=4, w=4, x=4, y=0 } },
          ["frame.webp"]={ F1={ h=4, w=4, x=0, y=0 }, F2={ h=4, w=4, x=4, y=0 } }
        }
      }`,
    );
    return root;
  }

  it("reads spriteCoords where ddsCoords stood", async () => {
    const root = await folder();
    const tree = (await readTreeData(join(root, "src", "TreeData", "1_0"))) as {
      ddsCoords: Record<string, Record<string, unknown>>;
    };
    expect(tree.ddsCoords["skills.webp"]?.["b.png"]).toEqual({ h: 4, w: 4, x: 4, y: 0 });
  });

  it("is the folder the server draws from, and builds the icon atlas from it", async () => {
    const root = await folder();
    const dir = await findTreeDataDir(root);
    expect(dir).toMatch(/1_0$/);
    const { index, missingFrames } = await buildIconAtlas(dir);
    expect(Object.keys(index.icons).sort()).toEqual(["1", "2"]); // node 3's picture is in no sheet
    expect(index.icons["1"]).not.toBe(index.icons["2"]);
    expect(Object.keys(index.frames).sort()).toEqual(["1", "2", "3"]);
    expect(missingFrames).toEqual([]);
  });
});
