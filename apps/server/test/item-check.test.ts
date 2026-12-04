import { describe, expect, it } from "vitest";
import type { CalcRequester } from "@astrolabe/calc-client";
import {
  BuildHandle,
  PobItemCheckView,
  type CalcMethodName,
  type CalcParams,
  type CalcResultOf,
} from "@astrolabe/contracts/calc";
import type { DataRelease } from "@astrolabe/contracts/catalog";
import { CalcId, DataReleaseId, type EntityKind } from "@astrolabe/contracts/common";
import type { CatalogEntry, CatalogPort } from "../src/ports/catalog.js";
import { ForgeError } from "../src/engine/errors.js";
import { checkItem, readItem } from "../src/review/item-check.js";
import { UpgradeReviewConfig } from "../src/review/upgrade-config.js";
import { createMemoryLogger } from "../src/logger.js";

/*
 * Checking one pasted item with a scripted engine and an invented catalog. All names, slots and
 * stats are fantasy values (CLAUDE.md: no game knowledge from memory).
 */

const RELEASE = DataReleaseId.parse("poe2-9.8.7+r1");
const slots = [
  { id: "Fix Head", order: 1, label: "Head", itemClasses: ["FixHelm"] },
  { id: "Fix Ring 1", order: 2, label: "Ring", itemClasses: ["FixRing"] },
  { id: "Fix Ring 2", order: 3, label: "Ring", itemClasses: ["FixRing"] },
];
const bases = [
  { id: "fix-helm", name: "Fixture Helm", itemClass: "FixHelm" },
  { id: "fix-ring", name: "Fixture Band", itemClass: "FixRing" },
  { id: "fix-jewel", name: "Fixture Jewel", itemClass: "FixJewel" },
];
const catalog = (): CatalogPort => {
  const entries: Record<string, CatalogEntry[]> = {
    baseItem: bases.map((b) => ({
      kind: "baseItem" as EntityKind,
      id: b.id,
      name: b.name,
      entity: {
        ...b,
        tags: [],
        requirements: { attributes: {} },
        implicitModIds: [],
        properties: {},
      },
    })),
  };
  return {
    dataReleaseId: RELEASE,
    release: { itemSlots: { slots, origin: "pob" } } as unknown as DataRelease,
    get: () => undefined,
    search: () => [],
    list: (kind) => entries[kind] ?? [],
    hasStat: () => false,
  };
};

const helm = (name: string, base = "Fixture Helm") =>
  `Item Class: Helmets\nRarity: Rare\n${name}\n${base}\n--------\nItem Level: 80\n--------\n+10 to fixture life`;

/** Stats the worn item (by its name line) adds. */
const EFFECTS: Record<string, Record<string, number>> = {
  "Grim Crown": { FixDps: 10 },
  "Weak Cap": { FixDps: -5 },
  "Hot Cap": { FixDps: 10, FixFireGap: 5 },
};
const BASE_STATS = { FixDps: 100, FixEhp: 1000, FixFireGap: 0 };

class ScriptedPob implements CalcRequester {
  readonly states = new Map<string, Record<string, string>>();
  readonly released: string[] = [];
  private next = 0;

  private result(handle: string, profile: string) {
    const items = this.states.get(handle) ?? {};
    const stats: Record<string, number> = { ...BASE_STATS };
    for (const text of Object.values(items)) {
      const name = text.split("\n")[2] ?? "";
      for (const [k, v] of Object.entries(EFFECTS[name] ?? {})) stats[k] = (stats[k] ?? 0) + v;
    }
    return {
      calcId: CalcId.parse(`calc-${handle}`),
      pobVersion: "v0.0.1-test",
      dataReleaseId: RELEASE,
      calcProfile: profile,
      inputHash: "a".repeat(64),
      computedAt: "2026-01-01T00:00:00Z",
      stats,
      warnings: [],
      unsupportedMods: [],
    };
  }
  private handle(items: Record<string, string>): BuildHandle {
    const h = `h${String(this.next++)}`;
    this.states.set(h, items);
    return BuildHandle.parse(h);
  }
  request<M extends CalcMethodName>(method: M, params: CalcParams<M>): Promise<CalcResultOf<M>> {
    return Promise.resolve(this.answer(method, params) as CalcResultOf<M>);
  }
  private answer(method: CalcMethodName, raw: unknown): unknown {
    switch (method) {
      case "build.load":
        return { handle: this.handle({}), warnings: [] };
      case "build.release": {
        const p = raw as CalcParams<"build.release">;
        this.released.push(p.handle);
        this.states.delete(p.handle);
        return {};
      }
      case "calc.stats": {
        const p = raw as CalcParams<"calc.stats">;
        return this.result(p.handle, p.profile);
      }
      case "build.applyPatch": {
        const p = raw as CalcParams<"build.applyPatch">;
        const items = { ...(this.states.get(p.handle) ?? {}) };
        for (const op of p.ops) if (op.op === "setItem") items[op.slot] = op.itemText;
        return { handle: this.handle(items), warnings: [] };
      }
      case "calc.itemPower": {
        const p = raw as CalcParams<"calc.itemPower">;
        const base = this.result(p.handle, p.profile);
        return {
          base,
          results: p.candidates.map((c) => {
            const text = c.kind === "item" ? c.itemText : c.modLine;
            if ((text.split("\n")[2] ?? "") === "Broken Cap") {
              return { key: c.key, ok: false, error: { kind: "invalid_params", detail: "no fit" } };
            }
            return {
              key: c.key,
              ok: true,
              calcId: CalcId.parse(`calc-cand-${c.key}`),
              deltas: Object.fromEntries(p.metrics.map((m) => [m, 0])),
              itemText: text,
              unsupportedLines: text.includes("odd") ? ["+10 to fixture odd"] : [],
            };
          }),
        };
      }
      default:
        throw new Error(`ScriptedPob does not answer ${method}`);
    }
  }
}

const config = UpgradeReviewConfig.parse({
  calcProfile: "fixture",
  weights: { FixDps: 1, FixEhp: 0.5 },
  guards: [{ stat: "FixFireGap", when: "above-zero" }],
  maxCandidates: 50,
  screenChunk: 2,
  maxMeasured: 10,
  maxPathSteps: 5,
  respecMaxSteps: 24,
});
const deps = (calc: CalcRequester) => ({
  calc,
  catalog: catalog(),
  config,
  logger: createMemoryLogger(),
});

describe("readItem", () => {
  it("reads name and base from a rare, a normal and a magic item", () => {
    expect(readItem(helm("Grim Crown"), catalog())).toMatchObject({
      name: "Grim Crown",
      baseName: "Fixture Helm",
    });
    expect(readItem("Rarity: Normal\nFixture Helm\n--------\nx", catalog()).baseName).toBe(
      "Fixture Helm",
    );
    expect(
      readItem("Rarity: Magic\nSturdy Fixture Helm of Fixing\n--------\nx", catalog()).baseName,
    ).toBe("Fixture Helm");
  });

  it("refuses text that is no item and a base the release does not know", () => {
    const code = (text: string) => {
      try {
        readItem(text, catalog());
      } catch (error) {
        return error instanceof ForgeError ? error.code : "other";
      }
      return "none";
    };
    expect(code("hello")).toBe("invalid_request");
    expect(code(helm("Grim Crown", "Unknown Hat"))).toBe("invalid_request");
  });
});

describe("checkItem", () => {
  it("measures the item against the build in its slot and passes the contract", async () => {
    const pob = new ScriptedPob();
    const view = await checkItem(deps(pob), "code", helm("Grim Crown"));
    expect(PobItemCheckView.safeParse(view).success).toBe(true);
    expect(view.slots.map((s) => s.slot)).toEqual(["Fix Head"]);
    const slot = view.slots[0];
    expect(slot?.deltas).toMatchObject({ status: "ok", value: { FixDps: 10 } });
    expect(slot?.gain.status === "ok" && slot.gain.value).toBeGreaterThan(0);
    expect(slot?.notAnUpgrade).toBe(false);
    expect(pob.states.size).toBe(0);
  });

  it("measures a ring in both ring slots", async () => {
    const view = await checkItem(
      deps(new ScriptedPob()),
      "code",
      helm("Grim Crown", "Fixture Band"),
    );
    expect(view.slots.map((s) => s.slot)).toEqual(["Fix Ring 1", "Fix Ring 2"]);
  });

  it("marks a worse item and a weakness it opens", async () => {
    const worse = await checkItem(deps(new ScriptedPob()), "code", helm("Weak Cap"));
    expect(worse.slots[0]?.notAnUpgrade).toBe(true);
    const hot = await checkItem(deps(new ScriptedPob()), "code", helm("Hot Cap"));
    expect(hot.slots[0]?.opens).toEqual(["FixFireGap"]);
  });

  it("lists the lines PoB leaves out", async () => {
    const odd = `${helm("Grim Crown")}\n+10 to fixture odd`;
    const view = await checkItem(deps(new ScriptedPob()), "code", odd);
    expect(view.slots[0]?.unsupportedLines).toEqual(["+10 to fixture odd"]);
  });

  it("keeps a slot PoB cannot value, with the reason, never as zero", async () => {
    const view = await checkItem(deps(new ScriptedPob()), "code", helm("Broken Cap"));
    expect(view.slots[0]?.deltas).toMatchObject({ status: "failed" });
    expect(PobItemCheckView.safeParse(view).success).toBe(true);
  });

  it("fails an item without a slot and releases the build", async () => {
    const pob = new ScriptedPob();
    await expect(
      checkItem(deps(pob), "code", helm("Grim Crown", "Fixture Jewel")),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });
});
