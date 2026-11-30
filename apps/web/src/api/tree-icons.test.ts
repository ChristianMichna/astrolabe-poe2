import { afterEach, describe, expect, it, vi } from "vitest";
import { loadTreeIconSheet } from "./guides";

const atlas = {
  cell: 96,
  columns: 2,
  width: 192,
  height: 96,
  icons: { "Fixture/A": 0 },
  missing: [],
  frameSets: [{ unallocated: 1, canAllocate: 1, allocated: 0 }],
  frames: { "Fixture/A": 0, "Fixture/B": 0 },
};

afterEach(() => vi.unstubAllGlobals());

function stub(index: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve(
        url.endsWith(".json")
          ? new Response(JSON.stringify(index), { status: 200 })
          : new Response(new Blob(["png"]), { status: 200 }),
      ),
    ),
  );
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(() => Promise.resolve({ width: 192, height: 96, close: vi.fn() })),
  );
}

describe("loadTreeIconSheet", () => {
  it("hands the node frames to the renderer with the icons", async () => {
    stub(atlas);
    const sheet = await loadTreeIconSheet();
    expect(sheet.icons).toEqual(atlas.icons);
    expect(sheet.frameSets).toEqual(atlas.frameSets);
    expect(sheet.frames).toEqual(atlas.frames);
  });

  it("reads an index without frames as icons without frames", async () => {
    const { cell, columns, width, height, icons, missing } = atlas;
    stub({ cell, columns, width, height, icons, missing });
    const sheet = await loadTreeIconSheet();
    expect(sheet.frameSets).toEqual([]);
    expect(sheet.frames).toEqual({});
  });
});
