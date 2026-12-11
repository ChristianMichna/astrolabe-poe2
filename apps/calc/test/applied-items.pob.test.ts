import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CalcPool } from "../src/index.ts";
import { golden, havePob, install, startPobPool } from "./pob-setup.ts";

/*
 * Which items the "not calculated" lines come from, against the real PoB: only items PoB's own
 * calculation applies are named. The cases are built from the golden build by patching, with
 * ids read from PoB's own data (tree file, jewel bases), never written from memory. The lines
 * added to items are sentences PoB cannot parse, so it reports them; they are not game facts.
 */

const decode = (t: string): string =>
  t
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

/** Prints "<class>\t<ascendancy internalId>\t<node id>" of the first matching node (class and ascendancy empty for a normal node). */
const FIND_NODE = `
local tree = dofile(arg[1])
local field, needle = arg[2], arg[3]
local ids = {}
for id in pairs(tree.nodes) do ids[#ids + 1] = id end
table.sort(ids)
for _, id in ipairs(ids) do
  local node = tree.nodes[id]
  local hit = false
  if field == "name" then
    hit = node.name == needle
  else
    for _, s in ipairs(node.stats or {}) do
      if s:find(needle, 1, true) then hit = true end
    end
  end
  if hit and not node.ascendancyName then
    print("\\t\\t" .. tostring(id))
    return
  end
  if hit and node.ascendancyName then
    for _, c in ipairs(tree.classes) do
      for _, a in ipairs(c.ascendancies or {}) do
        if a.id == node.ascendancyName then
          print(c.name .. "\\t" .. a.internalId .. "\\t" .. tostring(id))
          return
        end
      end
    end
  end
end
`;

describe.skipIf(!havePob)("unsupported lines come only from items PoB applies", () => {
  let pool: CalcPool;
  let xml: string;

  beforeAll(async () => {
    pool = await startPobPool(1);
    xml = await golden("pobb-ljOBlCON5WGB");
  });

  afterAll(async () => {
    await pool.close();
  });

  /** The node of PoB's tree that has the stat (field "stat") or the name (field "name"); class and ascendancy only for ascendancy nodes. */
  async function treeNode(
    field: "stat" | "name",
    needle: string,
    version = /treeVersion="([^"]+)"/.exec(xml)?.[1] ?? "",
  ) {
    const dir = await mkdtemp(join(tmpdir(), "astrolabe-tree-"));
    const script = join(dir, "find-node.lua");
    await writeFile(script, FIND_NODE);
    const tree = join(install.srcDir, "TreeData", version, "tree.lua");
    let stdout: string;
    try {
      ({ stdout } = await promisify(execFile)(install.luajit, [script, tree, field, needle], {
        timeout: 60_000,
      }));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    const [classId, ascendancyId, nodeId] = (stdout.split(/\r?\n/)[0] ?? "").split("\t");
    expect(nodeId, `node with ${field} ${needle}`).toBeDefined();
    return { classId: classId ?? "", ascendancyId: ascendancyId ?? "", nodeId: nodeId ?? "" };
  }

  /** The text of the item equipped in a slot of the golden build, with extra lines at its end. */
  function itemText(slot: string, ...extra: string[]): string {
    const id = new RegExp(`<Slot name="${slot}" itemId="(\\d+)"`).exec(xml)?.[1];
    const body = new RegExp(`<Item id="${id ?? "none"}">([\\s\\S]*?)</Item>`).exec(xml)?.[1];
    expect(body, `item in ${slot}`).toBeDefined();
    const text = decode((body ?? "").replace(/<ModRange[^>]*\/>/g, "")).trim();
    return [text, ...extra].join("\n");
  }

  async function jewelText(line: string): Promise<string> {
    const bases = await readFile(join(install.srcDir, "Data", "Bases", "jewel.lua"), "utf8");
    const base =
      /itemBases\["([^"]+)"\] = \{\s*(?:name = "([^"]+)",)?/
        .exec(bases)
        ?.slice(1)
        .filter(Boolean)
        .pop() ?? "";
    return `Rarity: Magic\nTest Jewel\n${base}\nLevelReq: 1\nImplicits: 0\n${line}`;
  }

  /** The slots named as source of each line after the ops; `payload` is the build XML to start from. */
  async function sourcesAfter(ops: unknown[], payload = xml): Promise<Map<string, string[]>> {
    const { handle } = await pool.request("build.load", { format: "xml", payload });
    try {
      const patched = await pool.request("build.applyPatch", { handle, ops: ops as never });
      const res = await pool.request("calc.stats", { handle: patched.handle, profile: "as-saved" });
      await pool.request("build.release", { handle: patched.handle });
      return new Map(
        (res.unsupportedModSources ?? []).map((m) => [
          m.line,
          m.sources.map((s) => (s.kind === "item" ? s.slot : s.nodeId)),
        ]),
      );
    } finally {
      await pool.request("build.release", { handle });
    }
  }

  const setItem = (slot: string, text: string) => ({ op: "setItem", slot, itemText: text });

  it("counts Ring 3 once the tree gives the extra ring slot", async () => {
    const line = "Astrolabe test line on the third ring";
    const ring = setItem("Ring 3", itemText("Ring 1", line));
    expect((await sourcesAfter([ring])).has(line)).toBe(false);
    const node = await treeNode("stat", "Ring Slot");
    // The node of this tree belongs to an ascendancy; its class and ascendancy come with it.
    expect(node.ascendancyId).not.toBe("");
    const withNode = await sourcesAfter([
      { op: "setClass", classId: node.classId },
      { op: "setAscendancy", ascendancyId: node.ascendancyId },
      { op: "allocateNodes", nodeIds: [node.nodeId] },
      ring,
    ]);
    expect(withNode.get(line)).toEqual(["Ring 3"]);
  });

  it("counts a jewel in an item socket only while its parent item has the socket", async () => {
    const line = "Astrolabe test line on an item-socketed jewel";
    const jewel = setItem("Body Armour Jewel Socket 1", await jewelText(line));
    // `Sockets:` lists the item's sockets; "J" is a jewel socket (PoB's own item format).
    const socketed = itemText("Body Armour").replace(/^Sockets: .*\n/m, "");
    const withSocket = socketed.replace(/^Implicits:/m, "Sockets: J\nImplicits:");
    const has = await sourcesAfter([setItem("Body Armour", withSocket), jewel]);
    expect(has.get(line)).toEqual(["Body Armour Jewel Socket 1"]);
    const lacks = await sourcesAfter([setItem("Body Armour", socketed), jewel]);
    expect(lacks.has(line)).toBe(false);
  });

  it("counts a flask or charm only when PoB uses it", async () => {
    const flaskLine = "Astrolabe test line on a flask";
    const charmLine = "Astrolabe test line on a charm";
    const ops = [
      setItem("Flask 1", itemText("Flask 1", flaskLine)),
      setItem("Charm 1", itemText("Charm 1", charmLine)),
    ];
    const off = await sourcesAfter(ops);
    expect(off.has(flaskLine)).toBe(false);
    expect(off.has(charmLine)).toBe(false);
    const on = await sourcesAfter(
      ops,
      xml
        .replace('<Slot name="Flask 1"', '<Slot active="true" name="Flask 1"')
        .replace('<Slot name="Charm 1"', '<Slot active="true" name="Charm 1"'),
    );
    expect(on.get(flaskLine)).toEqual(["Flask 1"]);
    expect(on.get(charmLine)).toEqual(["Charm 1"]);
  });

  it("keeps the amulet's lines with the Necromantic Talisman, which moves its mods to the minions", async () => {
    const line = "Astrolabe test line on the amulet";
    const amulet = setItem("Amulet", itemText("Amulet", line));
    // PoB takes the amulet out of its item list once the keystone is allocated (CalcPerform), but its
    // mods still apply (to the minions), so its lines stay reported.
    const node = await treeNode("name", "Necromantic Talisman");
    expect((await sourcesAfter([amulet])).get(line)).toEqual(["Amulet"]);
    const withTalisman = await sourcesAfter([
      { op: "allocateNodes", nodeIds: [node.nodeId] },
      amulet,
    ]);
    expect(withTalisman.get(line)).toEqual(["Amulet"]);
  });
});
