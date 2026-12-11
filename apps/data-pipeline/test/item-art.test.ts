import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  exportItemArt,
  planGemArt,
  planItemArt,
  planUniqueArt,
  readItemArtIndex,
  toolOutputName,
  type FileRunner,
} from "../src/gamedata/item-art.ts";

const config = { pathPrefix: "Art/2DItems/", maxFailedShare: 0.2 };
const baseItems = [
  { _index: 0, Name: "Fixture Helm", ItemVisualIdentity: 0 },
  { _index: 1, Name: "Fixture Boots", ItemVisualIdentity: 1 },
  { _index: 2, Name: "Fixture Ring", ItemVisualIdentity: null },
  { _index: 3, Name: "Fixture Map", ItemVisualIdentity: 2 },
];
const visuals = [
  { _index: 0, Id: "a", DDSFile: "Art/2DItems/Armours/Helmets/FixtureHelm.dds" },
  { _index: 1, Id: "b", DDSFile: "Art/2DItems/Armours/Boots/FixtureBoots.dds" },
  { _index: 2, Id: "c", DDSFile: "Art/Other/FixtureMap.dds" },
];

describe("planItemArt", () => {
  it("plans the image of each wanted base item and says why one is missing", () => {
    const plan = planItemArt(
      baseItems,
      visuals,
      new Set(["Fixture Helm", "Fixture Boots", "Fixture Ring", "Fixture Map", "Unknown"]),
      config,
    );
    expect(plan.jobs).toEqual([
      {
        kind: "baseItem",
        name: "Fixture Boots",
        source: "Art/2DItems/Armours/Boots/FixtureBoots.dds",
        file: "Armours_Boots_FixtureBoots.png",
      },
      {
        kind: "baseItem",
        name: "Fixture Helm",
        source: "Art/2DItems/Armours/Helmets/FixtureHelm.dds",
        file: "Armours_Helmets_FixtureHelm.png",
      },
    ]);
    expect(plan.missing.map((m) => m.name).sort()).toEqual([
      "Fixture Map",
      "Fixture Ring",
      "Unknown",
    ]);
  });
});

describe("planGemArt", () => {
  const rows = [
    { _index: 0, Id: "Fixture/Gems/Bolt", Name: "Bolt", ItemVisualIdentity: 3 },
    { _index: 1, Id: "Fixture/Gems/Plain", Name: "Plain", ItemVisualIdentity: null },
    { _index: 2, Id: "Fixture/Gems/Odd", Name: "Odd", ItemVisualIdentity: 2 },
  ];
  const gemVisuals = [...visuals, { _index: 3, Id: "d", DDSFile: "Art/2DItems/Gems/Bolt.dds" }];

  it("finds a gem's image by its id and says why one is missing", () => {
    const plan = planGemArt(
      rows,
      gemVisuals,
      new Set(["Fixture/Gems/Bolt", "Fixture/Gems/Plain", "Fixture/Gems/Odd", "Fixture/Gems/Gone"]),
      config,
    );
    expect(plan.jobs).toEqual([
      {
        kind: "gem",
        name: "Fixture/Gems/Bolt",
        source: "Art/2DItems/Gems/Bolt.dds",
        file: "Gems_Bolt.png",
      },
    ]);
    expect(plan.missing.map((m) => [m.name, m.reason])).toEqual([
      ["Fixture/Gems/Gone", "no base item with this id in the game data"],
      ["Fixture/Gems/Odd", "image Art/Other/FixtureMap.dds is outside Art/2DItems/"],
      ["Fixture/Gems/Plain", "the gem has no image in the game data"],
    ]);
  });
});

describe("planUniqueArt", () => {
  const words = [
    { _index: 0, Text: "fixture helm of doom", Text2: "Doom Helm" },
    { _index: 1, Text: "x", Text2: "Alt Helm" },
  ];
  const layout = [
    { _index: 0, WordsKey: 0, ItemVisualIdentityKey: 0, IsAlternateArt: false },
    { _index: 1, WordsKey: 1, ItemVisualIdentityKey: 1, IsAlternateArt: true },
  ];

  it("takes the image of the regular layout row, by either name column", () => {
    const plan = planUniqueArt(
      { layout, words, wanted: new Set(["Doom Helm", "Alt Helm", "Nameless"]) },
      visuals,
      config,
    );
    expect(plan.jobs.map((j) => [j.kind, j.name, j.file])).toEqual([
      ["uniqueItem", "Doom Helm", "Armours_Helmets_FixtureHelm.png"],
    ]);
    expect(plan.missing.map((m) => m.name)).toEqual(["Alt Helm", "Nameless"]);
  });
});

describe("exportItemArt", () => {
  const patch = { version: "9.9.9", url: "https://example.invalid/9.9.9/" };

  it("keeps what converts, isolates the file that fails and lists it", async () => {
    const broken = visuals[1]?.DDSFile as string;
    const calls: number[] = [];
    const run: FileRunner = async ({ sources, workDir }) => {
      calls.push(sources.length);
      if (sources.includes(broken)) throw new Error("imagemagick exited with code 1.");
      // like the real tool, every run starts with an empty files directory
      await rm(join(workDir, "files"), { recursive: true, force: true });
      await mkdir(join(workDir, "files"), { recursive: true });
      for (const s of sources) await writeFile(join(workDir, "files", toolOutputName(s)), "png");
    };
    const outDir = join(await mkdtemp(join(tmpdir(), "art-test-")), "art");
    const index = await exportItemArt({
      config,
      patch,
      tool: { version: "1.0.0", run },
      baseItems,
      visuals,
      wanted: new Set(["Fixture Helm", "Fixture Boots"]),
      outDir,
      timeoutMs: 1000,
      now: new Date("2026-01-01T00:00:00Z"),
    });
    expect(index.items).toEqual({ "Fixture Helm": "Armours_Helmets_FixtureHelm.png" });
    expect(index.gems).toEqual({});
    expect(index.failed).toEqual([
      {
        kind: "baseItem",
        name: "Fixture Boots",
        reason: expect.stringContaining("imagemagick") as string,
      },
    ]);
    expect(await readFile(join(outDir, "Armours_Helmets_FixtureHelm.png"), "utf8")).toBe("png");
    expect(await readItemArtIndex(outDir)).toEqual(index);
    expect(calls[0]).toBe(2);
  });

  it("files gem images under gems and lists a gem whose image fails as a gem", async () => {
    const gemRows = [
      ...baseItems,
      { _index: 4, Id: "Fixture/Gems/Bolt", Name: "Bolt", ItemVisualIdentity: 3 },
      { _index: 5, Id: "Fixture/Gems/Spark", Name: "Spark", ItemVisualIdentity: 4 },
    ];
    const gemVisuals = [
      ...visuals,
      { _index: 3, Id: "d", DDSFile: "Art/2DItems/Gems/Bolt.dds" },
      { _index: 4, Id: "e", DDSFile: "Art/2DItems/Gems/Spark.dds" },
    ];
    const broken = "Art/2DItems/Gems/Spark.dds";
    const run: FileRunner = async ({ sources, workDir }) => {
      if (sources.includes(broken)) throw new Error("imagemagick exited with code 1.");
      await rm(join(workDir, "files"), { recursive: true, force: true });
      await mkdir(join(workDir, "files"), { recursive: true });
      for (const s of sources) await writeFile(join(workDir, "files", toolOutputName(s)), "png");
    };
    const outDir = join(await mkdtemp(join(tmpdir(), "art-test-")), "art");
    const index = await exportItemArt({
      config,
      patch,
      tool: { version: "1.0.0", run },
      baseItems: gemRows,
      visuals: gemVisuals,
      wanted: new Set(),
      gems: new Set(["Fixture/Gems/Bolt", "Fixture/Gems/Spark"]),
      outDir,
      timeoutMs: 1000,
    });
    expect(index.items).toEqual({});
    expect(index.gems).toEqual({ "Fixture/Gems/Bolt": "Gems_Bolt.png" });
    expect(index.failed).toEqual([
      {
        kind: "gem",
        name: "Fixture/Gems/Spark",
        reason: expect.stringContaining("imagemagick") as string,
      },
    ]);
    expect(await readItemArtIndex(outDir)).toEqual(index);
  });

  it("stops starting runs when the time budget is used up and lists the rest as failed", async () => {
    const run: FileRunner = async ({ sources, workDir }) => {
      await rm(join(workDir, "files"), { recursive: true, force: true });
      await mkdir(join(workDir, "files"), { recursive: true });
      for (const s of sources) await writeFile(join(workDir, "files", toolOutputName(s)), "png");
    };
    const lines: string[] = [];
    const outDir = join(await mkdtemp(join(tmpdir(), "art-test-")), "art");
    const index = await exportItemArt({
      config,
      patch,
      tool: { version: "1.0.0", run },
      baseItems,
      visuals,
      wanted: new Set(["Fixture Helm"]),
      outDir,
      timeoutMs: 1000,
      budgetMs: -1,
      onProgress: (line) => lines.push(line),
    });
    expect(index.items).toEqual({});
    expect(index.failed[0]?.reason).toMatch(/time budget/);
    expect(lines.at(-1)).toMatch(/1 of 1 files tried, 0 read, 1 failed, 0 tool runs/);
  });

  it("stops with the tool's own message when it converts nothing in the first runs", async () => {
    const many = Array.from({ length: 130 }, (_, at) => ({
      _index: at,
      Id: `Fixture/Many/${String(at)}`,
      Name: `Many ${String(at)}`,
      ItemVisualIdentity: at,
    }));
    const manyVisuals = many.map((row, at) => ({
      _index: at,
      Id: `v${String(at)}`,
      DDSFile: `Art/2DItems/Many/${String(row._index)}.dds`,
    }));
    const run: FileRunner = async () => {
      throw new Error("magick: command not found");
    };
    const outDir = join(await mkdtemp(join(tmpdir(), "art-test-")), "art");
    await expect(
      exportItemArt({
        config,
        patch,
        tool: { version: "1.0.0", run },
        baseItems: many,
        visuals: manyVisuals,
        wanted: new Set(many.map((row) => row.Name)),
        outDir,
        timeoutMs: 1000,
      }),
    ).rejects.toThrow(/none of the first 120 files.*magick: command not found/s);
  });

  it("does not list a file as converted when the tool wrote nothing", async () => {
    const run: FileRunner = async () => undefined;
    const outDir = join(await mkdtemp(join(tmpdir(), "art-test-")), "art");
    const index = await exportItemArt({
      config,
      patch,
      tool: { version: "1.0.0", run },
      baseItems,
      visuals,
      wanted: new Set(["Fixture Helm"]),
      outDir,
      timeoutMs: 1000,
    });
    expect(index.items).toEqual({});
    expect(index.failed[0]?.reason).toMatch(/no converted image/);
  });
});

describe("readItemArtIndex", () => {
  it("reads an index written before gems had art as one without gem images", async () => {
    const dir = await mkdtemp(join(tmpdir(), "art-test-"));
    await writeFile(
      join(dir, "index.json"),
      JSON.stringify({
        format: "astrolabe-item-art/1",
        patch: { version: "9.9.9" },
        tool: { name: "pathofexile-dat", version: "1.0.0" },
        createdAt: "2026-01-01T00:00:00.000Z",
        items: {},
        uniques: {},
        failed: [],
      }),
    );
    expect((await readItemArtIndex(dir)).gems).toEqual({});
  });
});
