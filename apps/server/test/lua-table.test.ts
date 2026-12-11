import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseLuaTable } from "../src/tree-icons/lua-table.js";

describe("parseLuaTable", () => {
  it("reads named, quoted and numbered keys, lists, strings and numbers", () => {
    const value = parseLuaTable(`return {
      assets={ [1]="a.png", [2]="b.png" },
      ["max_x"]=-12.5e1, flag=true, none=nil,
      nodes={ [4]={ name="Say \\"hi\\"\\n" }, [16]={ skill=16 } },
      list={ 1, 2, 3 }, -- comment
    }`);
    expect(value).toEqual({
      assets: ["a.png", "b.png"],
      max_x: -125,
      flag: true,
      none: null,
      nodes: { "4": { name: 'Say "hi"\n' }, "16": { skill: 16 } },
      list: [1, 2, 3],
    });
  });

  it("rejects anything it does not know instead of guessing", () => {
    expect(() => parseLuaTable("return { a=foo() }")).toThrow(/line 1/);
    expect(() => parseLuaTable('return { a="x }')).toThrow(/unterminated/);
    expect(() => parseLuaTable("return { a=1 } extra")).toThrow(/after the table/);
    expect(() => parseLuaTable(`return ${"{".repeat(100)}`)).toThrow(/deeply/);
  });

  const real = join(process.cwd(), "../../.pob/PathOfBuilding-PoE2/src/TreeData/1_0/tree.lua");
  it.skipIf(!existsSync(real))("reads Path of Building's 1.0 passive tree", () => {
    const tree = parseLuaTable(readFileSync(real, "utf8")) as {
      nodes: Record<string, unknown>;
      spriteCoords: Record<string, Record<string, unknown>>;
      classes: unknown;
    };
    expect(Object.keys(tree.nodes).length).toBeGreaterThan(4000);
    expect(tree.spriteCoords["frame.webp"]?.AscendancyFrameMultichoiceAllocated).toEqual({
      h: 102,
      w: 103,
      x: 206,
      y: 213,
    });
    expect(Array.isArray(tree.classes)).toBe(true);
  });
});
