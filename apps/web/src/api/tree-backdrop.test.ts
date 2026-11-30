import { afterEach, describe, expect, it, vi } from "vitest";
import { loadTreeBackdrop } from "./guides";

// Fantasy values: the loader is checked, not the engine's art.
const image = { length: 300, width: 12 };
const look = { normal: image, intermediate: image, active: image };
const index = {
  width: 64,
  height: 32,
  tile: { x: 0, y: 0, width: 16, height: 16 },
  centre: {
    x: 5,
    y: -5,
    portraitSize: 700,
    ring: { x: 16, y: 0, width: 16, height: 16 },
    ringSize: 900,
    litRing: { x: 32, y: 0, width: 16, height: 16 },
    litRingSize: 950,
  },
  effects: [{ x: 48, y: 0, width: 16, height: 16 }],
  nodeEffects: { "node-a": 0 },
  connectors: { "look-a": look, "look-b": look },
  defaultConnector: "look-a",
  ascendancyConnector: "look-b",
  nodeConnectors: {},
  ascendancies: { "asc/one": { x: 1200, y: -300, size: 650 } },
  missing: [],
};

interface FakeBitmap {
  width: number;
  height: number;
  url: string;
  close: ReturnType<typeof vi.fn>;
}

afterEach(() => vi.unstubAllGlobals());

function stub(options: { failing?: string } = {}) {
  const made: FakeBitmap[] = [];
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      urls.push(url);
      if (url === options.failing) return Promise.resolve(new Response(null, { status: 503 }));
      return Promise.resolve(
        url.endsWith(".json")
          ? new Response(JSON.stringify(index), { status: 200 })
          : new Response(url, { status: 200 }),
      );
    }),
  );
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async (source: Blob | FakeBitmap) => {
      const url = "text" in source ? await source.text() : `tile of ${source.url}`;
      const bitmap = { width: 64, height: 32, url, close: vi.fn() };
      made.push(bitmap);
      return bitmap;
    }),
  );
  return { made, urls };
}

const urlOf = (picture: unknown) => (picture as FakeBitmap).url;

describe("loadTreeBackdrop", () => {
  it("puts the portrait in the centre of the main tree and in the ascendancy's place", async () => {
    const { made, urls } = stub();
    const backdrop = await loadTreeBackdrop("asc/one");
    expect(urls).toContain("/api/tree/backdrop/ascendancy/asc%2Fone.png");
    expect(backdrop.main.centre?.litRingSize).toBe(950);
    expect(backdrop.main.portrait).toMatchObject({ x: 5, y: -5, size: 700 });
    expect(backdrop.ascendancy.centre).toBeUndefined();
    expect(backdrop.ascendancy.portrait).toMatchObject({ x: 1200, y: -300, size: 650 });
    expect(urlOf(backdrop.main.tile)).toBe("tile of /api/tree/backdrop.png");
    expect(backdrop.bitmaps).toHaveLength(made.length);
  });

  it("loads every connector picture by look and state", async () => {
    stub();
    const backdrop = await loadTreeBackdrop("asc/one");
    const pictures = backdrop.main.connectors["look-b"];
    expect(urlOf(pictures?.intermediate.image)).toBe(
      "/api/tree/backdrop/connector/look-b/intermediate.png",
    );
    expect(pictures?.active.length).toBe(300);
    expect(backdrop.ascendancy.connectors).toBe(backdrop.main.connectors);
  });

  it("draws an ascendancy the server has no portrait for without one", async () => {
    const { urls } = stub();
    const backdrop = await loadTreeBackdrop("asc/other");
    expect(urls.some((url) => url.includes("/ascendancy/"))).toBe(false);
    expect(backdrop.main.portrait).toBeUndefined();
    expect(backdrop.ascendancy.portrait).toBeUndefined();
  });

  it("fails as a whole when a picture fails, and closes what it loaded", async () => {
    const { made } = stub({ failing: "/api/tree/backdrop/connector/look-a/active.png" });
    await expect(loadTreeBackdrop("asc/one")).rejects.toThrow(/HTTP 503 for the tree connections/);
    expect(made.length).toBeGreaterThan(0);
    for (const bitmap of made) expect(bitmap.close).toHaveBeenCalled();
  });
});
