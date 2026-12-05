import { describe, expect, it } from "vitest";
import { BuildState, type ItemSpec } from "@astrolabe/contracts/build";
import { StageConfig } from "../src/config.js";
import type { PipelineContext } from "../src/pipeline.js";
import { createForgePipeline } from "../src/pipeline-forge.js";
import {
  type S7Config,
  alternativeFindings,
  alternativeMeasureFindings,
  weightedChange,
  geared,
  gearKey,
  gearTask,
  itemEntities,
  resolveS7,
  tiersOf,
} from "../src/stages/s7-gear.js";

const s7: S7Config = {
  slots: [{ id: "SlotA", classes: ["ClassX"], partialBases: ["FixPartial"] }, { id: "SlotB" }],
  requiredSlots: ["SlotA", "SlotB"],
  tiers: [
    { id: "low", label: "Low" },
    { id: "mid", label: "Mid" },
    { id: "high", label: "High" },
  ],
  calcProfiles: ["default"],
  objective: { weights: { M: 1 }, calcProfile: "default" },
};
const unique: ItemSpec = { kind: "unique", uniqueId: "FixUnique" as never };
const crafted: ItemSpec = {
  kind: "crafted",
  baseItemId: "FixBase" as never,
  rarity: "FixRare" as never,
  mods: [{ modId: "FixMod" as never, rollFraction: 0.5, required: true }],
  socketables: [{ kind: "craftingAction", id: "FixAction" as never }],
};
const text = (t: string) => [{ type: "text" as const, text: t }];
const choice = (slot: string, target: ItemSpec) => ({
  slot,
  priority: "core" as const,
  target,
  acquisition: "trade" as const,
  rationale: [{ reason: text("Fits") }],
});

describe("s7 config", () => {
  it("rejects duplicate tier ids", () => {
    const tiers = [
      { id: "a", label: "A" },
      { id: "a", label: "B" },
    ];
    const cfg = {
      calcProfiles: ["default"],
      objective: { weights: { M: 1 }, calcProfile: "default" },
      tiers,
    };
    expect(StageConfig.shape.s7.safeParse(cfg).success).toBe(false);
    expect(StageConfig.shape.s7.safeParse({ ...cfg, tiers: tiers.slice(0, 1) }).success).toBe(true);
  });
});

describe("S7 gear", () => {
  it("plans the tiers from the leveling to the endgame tier, in config order", () => {
    expect(tiersOf(s7, { leveling: "low", endgame: "mid" })?.map((t) => t.id)).toEqual([
      "low",
      "mid",
    ]);
    expect(tiersOf(s7, { leveling: "mid", endgame: "high" })?.map((t) => t.id)).toEqual([
      "mid",
      "high",
    ]);
    expect(tiersOf(s7, { leveling: "mid", endgame: "low" })).toBeUndefined();
    expect(tiersOf(s7, { leveling: "low", endgame: "nope" })).toBeUndefined();
    expect(gearKey("mid")).toBe("S7.gear-mid");
  });

  it("lists every catalog entity of an item spec", () => {
    expect(itemEntities(unique)).toEqual([
      { path: "/uniqueId", ref: { kind: "uniqueItem", id: "FixUnique" } },
    ]);
    expect(itemEntities(crafted).map((e) => [e.path, e.ref.kind])).toEqual([
      ["/baseItemId", "baseItem"],
      ["/mods/0/modId", "mod"],
      ["/socketables/0/id", "craftingAction"],
    ]);
  });

  it("puts the chosen items on the target build", () => {
    const state = BuildState.parse({
      classId: "FixClassA",
      level: 20,
      tree: { allocated: [] },
      skills: [],
      items: [],
    });
    const out = geared(state, { slots: [choice("SlotA", unique)] });
    expect(out.items).toEqual([{ slot: "SlotA", item: unique }]);
    expect(out.level).toBe(20);
  });

  describe("check", () => {
    const make = (earlier: { tier: string; gear: unknown }[] = []) =>
      gearTask(
        {
          run: { request: {}, interventions: [] },
          result: () => undefined,
          latest: () => undefined,
        } as never as PipelineContext,
        { promptVersion: "t" } as StageConfig,
        s7,
        { id: "low", label: "Low" },
        {} as never,
        { state: { items: [] } } as never,
        earlier as never,
        { status: "notMeasured", note: "n" },
      );
    const checkCtx = (over: { ssf?: boolean; calc?: unknown; known?: boolean } = {}) =>
      ({
        run: {
          request: { exclusions: [], mode: { ssf: over.ssf ?? false, hardcore: false } },
          interventions: [],
        },
        catalog: {
          get: () =>
            over.known === false
              ? undefined
              : { entity: { itemClass: "ClassX", baseItemId: "FixBase" } },
        },
        calc: over.calc ?? {
          calculate: () => Promise.resolve({ default: { status: "ok", calcId: "calc-1" } }),
        },
      }) as never;
    const full = { slots: [choice("SlotA", unique), choice("SlotB", unique)] };

    it("lets only the last tier answer the research requirements", async () => {
      const answered = {
        ...full,
        requirements: [{ id: "r", status: "met", reason: [{ type: "text", text: "x" }] }],
      };
      const codes = (await make().check?.(answered as never, checkCtx()))?.map((f) => f.code);
      expect(codes).toEqual(["requirements_not_this_tier"]);
    });

    it("accepts a complete gear set and calculates it with the configured profiles", async () => {
      const calculate = (input: { profiles: string[]; state: { items: unknown[] } }) => {
        expect(input.profiles).toEqual(["default"]);
        expect(input.state.items).toHaveLength(2);
        return Promise.resolve({ default: { status: "ok", calcId: "calc-1" } });
      };
      expect(await make().check?.(full, checkCtx({ calc: { calculate } }))).toEqual([]);
    });

    it("rejects a tier that repeats the previous tier slot for slot", async () => {
      const findings = await make([{ tier: "start", gear: full }]).check?.(
        structuredClone(full),
        checkCtx({ calc: { calculate: () => Promise.reject(new Error("no")) } }),
      );
      expect(findings?.map((f) => f.code)).toEqual(["tier_unchanged"]);
    });

    it("finds a repeated tier whatever the order of its slots", async () => {
      const reversed = { slots: [...full.slots].reverse() };
      const findings = await make([{ tier: "start", gear: full }]).check?.(reversed, checkCtx());
      expect(findings?.map((f) => f.code)).toEqual(["tier_unchanged"]);
    });

    it("does not compare the first tier or an unreadable earlier tier", async () => {
      expect(await make().check?.(full, checkCtx())).toEqual([]);
      expect(await make([{ tier: "start", gear: "broken" }]).check?.(full, checkCtx())).toEqual([]);
    });

    it("accepts a tier that changes at least one slot of the previous tier", async () => {
      const changed = {
        slots: [choice("SlotA", unique), choice("SlotB", { ...unique, uniqueId: "U2" as never })],
      };
      expect(await make([{ tier: "start", gear: full }]).check?.(changed, checkCtx())).toEqual([]);
    });

    it("rejects unknown, duplicate and missing slots before any calculation", async () => {
      const bad = {
        slots: [choice("SlotA", unique), choice("SlotA", unique), choice("Zzz", unique)],
      };
      const findings = await make().check?.(
        bad,
        checkCtx({ calc: { calculate: () => Promise.reject(new Error("no")) } }),
      );
      expect(findings?.map((f) => f.code)).toEqual([
        "unknown_or_duplicate_slot",
        "unknown_or_duplicate_slot",
        "missing_slot",
      ]);
    });

    it("rejects an item whose base class the slot does not accept", async () => {
      const entities = {
        FixBase: { itemClass: "ClassY" },
        FixPartial: { itemClass: "ClassY" },
        FixUnique: { baseItemId: "FixBase" },
      } as Record<string, unknown>;
      const ctx = {
        ...(checkCtx() as object),
        catalog: {
          get: (r: { id: string }) => ({ entity: entities[r.id] }),
          release: { rarities: { rarities: [{ id: "FixRare", name: "Fix" }] } },
        },
      } as never;
      const wrong = { slots: [choice("SlotA", unique), choice("SlotB", unique)] };
      const findings = await make().check?.(wrong, ctx);
      expect(findings?.map((f) => f.code)).toEqual(["item_not_allowed_in_slot"]);
      const partial: ItemSpec = { ...(crafted as object), baseItemId: "FixPartial" } as never;
      const ok = { slots: [choice("SlotA", partial), choice("SlotB", unique)] };
      expect(await make().check?.(ok, ctx)).toEqual([]);
    });

    it("checks the alternatives like the target: catalog, class and rarity", async () => {
      const entities = {
        FixBase: { itemClass: "ClassX" },
        WrongBase: { itemClass: "ClassY" },
        FixUnique: { baseItemId: "FixBase" },
      } as Record<string, unknown>;
      const ctx = {
        ...(checkCtx() as object),
        catalog: {
          get: (r: { id: string }) => ({ entity: entities[r.id] }),
          release: { rarities: { rarities: [{ id: "FixRare", name: "Fix" }] } },
        },
      } as never;
      const wrongClass: ItemSpec = { ...(crafted as object), baseItemId: "WrongBase" } as never;
      const wrongRarity: ItemSpec = { ...(crafted as object), rarity: "Nope" } as never;
      const gear = {
        slots: [
          { ...choice("SlotA", unique), alternatives: [wrongClass, wrongRarity] },
          choice("SlotB", unique),
        ],
      };
      const findings = await make().check?.(gear, ctx);
      expect(findings?.map((f) => [f.code, f.path])).toEqual([
        ["unknown_rarity", "/slots/0/alternatives/1/rarity"],
        ["item_not_allowed_in_slot", "/slots/0/alternatives/0"],
      ]);
      expect(
        make()
          .entities?.(gear as never)
          .map((e) => e.path),
      ).toContain("/slots/0/alternatives/1/baseItemId");
    });

    it("flags an item whose base class cannot be resolved", async () => {
      const noBase = {
        ...(checkCtx() as object),
        catalog: { get: () => ({ entity: {} }) },
      } as never;
      const bad = await make().check?.(
        { slots: [choice("SlotA", unique), choice("SlotB", unique)] },
        noBase,
      );
      expect(bad?.map((f) => f.code)).toEqual(["base_unresolved"]);
    });

    it("rejects a rarity that is not an id of the release", async () => {
      const withRarities = (ids: string[]) =>
        ({
          ...(checkCtx() as object),
          catalog: {
            get: () => ({ entity: {} }),
            release: { rarities: { rarities: ids.map((id) => ({ id, name: id })) } },
          },
        }) as never;
      const slots = { slots: [choice("SlotA", crafted), choice("SlotB", unique)] };
      const bad = (await make().check?.(slots, withRarities(["normal", "rare"])))?.filter(
        (f) => f.code === "unknown_rarity",
      );
      expect(bad).toHaveLength(1);
      expect(bad?.[0]).toMatchObject({ path: "/slots/0/target/rarity" });
      expect(bad?.[0]?.message).toContain("normal, rare");
      const none = await make().check?.(slots, {
        ...(checkCtx() as object),
        catalog: { get: () => ({ entity: {} }) },
      } as never);
      expect(none?.filter((f) => f.code === "rarity_unchecked")).toMatchObject([
        { severity: "warning" },
      ]);
      const ok = await make().check?.(slots, withRarities(["FixRare"]));
      expect(ok?.map((f) => f.code) ?? []).not.toContain("unknown_rarity");
    });

    it("rejects trade items in solo self-found mode", async () => {
      const findings = await make().check?.(full, checkCtx({ ssf: true }));
      expect(findings?.map((f) => f.code)).toEqual(["trade_in_ssf", "trade_in_ssf"]);
    });

    it("reports a failed or missing calculation", async () => {
      const failed = {
        calculate: () =>
          Promise.resolve({ default: { status: "failed", error: { code: "x", message: "boom" } } }),
      };
      expect((await make().check?.(full, checkCtx({ calc: failed })))?.map((f) => f.code)).toEqual([
        "calc_failed",
      ]);
      const empty = { calculate: () => Promise.resolve({}) };
      expect((await make().check?.(full, checkCtx({ calc: empty })))?.map((f) => f.code)).toEqual([
        "calc_missing",
      ]);
    });
  });
});

describe("S7 alternatives", () => {
  const rules = {
    ...s7,
    slots: [...s7.slots, { id: "SlotC", dependsOnSlot: "SlotA" }, { id: "Minor" }],
    alternatives: { min: 2, max: 3, minUniques: 1, examples: 2, exemptSlots: ["Minor"] },
  };
  const entities: Record<
    string,
    { id?: string; name?: string; itemClass?: string; baseItemId?: string }
  > = {
    FixBase: { itemClass: "ClassX" },
    OtherBase: { itemClass: "ClassY" },
    PartialBase: { itemClass: "ClassZ" },
    FixPartial: { itemClass: "ClassZ" },
    FixUnique: { id: "FixUnique", name: "Fix Unique", baseItemId: "FixBase" },
    U2: { id: "U2", name: "Second Unique", baseItemId: "FixBase" },
    U3: { id: "U3", name: "Third Unique", baseItemId: "OtherBase" },
    U4: { id: "U4", name: "Fourth Unique", baseItemId: "FixPartial" },
    U5: { id: "U5", name: "Fifth Unique", baseItemId: "PartialBase" },
  };
  const ctx = (uniques = ["FixUnique", "U2", "U3"], exclusions: object[] = []) =>
    ({
      run: { request: { exclusions }, interventions: [] },
      catalog: {
        get: (r: { id: string }) =>
          entities[r.id] === undefined ? undefined : { entity: entities[r.id] },
        list: () => uniques.map((id) => ({ entity: entities[id] })),
      },
    }) as never as PipelineContext;
  const u = (id: string): ItemSpec => ({ kind: "unique", uniqueId: id as never });
  const withAlts = (target: ItemSpec, alternatives: ItemSpec[]) => ({
    slots: [{ ...choice("SlotA", target), alternatives }],
  });
  const codes = (c: unknown, over = ctx()) =>
    alternativeFindings(c as never, rules, over).map((f) => f.code);

  it("asks for nothing without the config block", () => {
    expect(alternativeFindings(withAlts(crafted, []) as never, s7, ctx())).toEqual([]);
  });

  it("accepts two to three alternatives with a unique that fits the slot", () => {
    expect(codes(withAlts(crafted, [u("U2"), crafted]))).toEqual(["alternative_repeated"]);
    expect(
      codes(withAlts(crafted, [u("U2"), { ...crafted, baseItemId: "OtherBase" as never }])),
    ).toEqual([]);
  });

  it("counts alternatives against min and max", () => {
    expect(codes(withAlts(crafted, [u("U2")]))).toEqual(["too_few_alternatives"]);
    const many = [
      u("U2"),
      u("FixUnique"),
      u("U3"),
      { ...crafted, baseItemId: "OtherBase" as never },
    ];
    expect(codes(withAlts(crafted, many as ItemSpec[]))).toEqual(["too_many_alternatives"]);
    // An older answer without the field counts as none.
    expect(codes({ slots: [choice("SlotA", crafted)] })).toEqual([
      "too_few_alternatives",
      "alternative_unique_missing",
    ]);
  });

  it("asks for a unique only where the catalog has one the slot accepts, and names examples", () => {
    const rares = withAlts(u("FixUnique"), [
      { ...crafted, baseItemId: "OtherBase" as never },
      crafted,
    ]);
    const found = alternativeFindings(rares as never, rules, ctx());
    expect(found.map((f) => f.code)).toEqual(["alternative_unique_missing"]);
    // U3 sits on a base the slot does not take; the target itself is not an example.
    expect(found[0]?.message).toContain("Second Unique");
    expect(found[0]?.message).not.toContain("Third Unique");
    expect(found[0]?.message).not.toContain("Fix Unique,");
    expect(codes(rares, ctx(["FixUnique", "U3"]))).toEqual([]);
  });

  const rares = [{ ...crafted, baseItemId: "OtherBase" as never }, crafted];

  it("offers only uniques of the target's item class", () => {
    // Target in ClassY: U3 is the only unique of that class, so it is the example, not U2.
    const other = {
      slots: [
        {
          ...choice("SlotB", { ...crafted, baseItemId: "OtherBase" as never }),
          alternatives: [crafted, { ...crafted, mods: [] }],
        },
      ],
    };
    const found = alternativeFindings(other as never, rules, ctx());
    expect(found.map((f) => f.code)).toEqual(["alternative_unique_missing"]);
    expect(found[0]?.message).toContain("Third Unique");
    expect(found[0]?.message).not.toContain("Second Unique");
    // A target on a partial base opens only the uniques on the slot's partial bases.
    const partial = withAlts({ ...crafted, baseItemId: "FixPartial" as never }, rares);
    const msg = alternativeFindings(partial as never, rules, ctx(["U4", "U5"]))[0]?.message;
    expect(msg).toContain("Fourth Unique");
    expect(msg).not.toContain("Fifth Unique");
  });

  it("leaves out uniques the player excluded and targets of other slots", () => {
    const one = withAlts(u("FixUnique"), rares);
    expect(codes(one, ctx(["FixUnique", "U2"], [{ kind: "uniqueItem", id: "U2" }]))).toEqual([]);
    const two = {
      slots: [...one.slots, { ...choice("SlotB", u("U2")), alternatives: rares }],
    };
    expect(codes(two, ctx(["FixUnique", "U2"]))).toEqual([]);
  });

  it("tells the task how many alternatives and which slots are exempt", () => {
    const task = gearTask(
      {
        run: { request: {}, interventions: [] },
        result: () => undefined,
        latest: () => undefined,
      } as never as PipelineContext,
      { promptVersion: "t" } as StageConfig,
      rules,
      { id: "low", label: "Low" },
      {} as never,
      { state: { items: [] } } as never,
      [],
      { status: "notMeasured", note: "n" },
    );
    expect((task.context as { alternatives?: unknown }).alternatives).toEqual({
      min: 2,
      max: 3,
      minUniques: 1,
      exemptSlots: ["Minor"],
    });
  });

  it("waives the unique when enough open uniques are listed as clearly weaker", () => {
    const measured = {
      ...rules,
      alternatives: { ...rules.alternatives, measure: { maxLoss: 0.4, waiverChecks: 2 } },
    };
    const slot = (weakUniques: string[]) => ({
      slots: [{ ...choice("SlotA", u("FixUnique")), alternatives: rares, weakUniques }],
    });
    const run = (c: unknown) =>
      alternativeFindings(c as never, measured, ctx(["FixUnique", "U2"])).map((f) => f.code);
    // Only one open unique (U2), so one is enough.
    expect(run(slot(["U2"]))).toEqual([]);
    expect(run(slot([]))).toEqual(["alternative_unique_missing"]);
    expect(run(slot(["U3"]))).toEqual(["weak_unique_unfit", "alternative_unique_missing"]);
    // Without the PoB check a waiver cannot be confirmed, so it does not count.
    expect(
      alternativeFindings(slot(["U2"]) as never, rules, ctx(["FixUnique", "U2"])).map(
        (f) => f.code,
      ),
    ).toEqual(["alternative_unique_missing"]);
  });

  it("asks a dependent slot for no unique and an exempt slot for nothing", () => {
    expect(codes({ slots: [{ ...choice("SlotC", u("FixUnique")), alternatives: rares }] })).toEqual(
      [],
    );
    expect(codes({ slots: [choice("Minor", crafted)] })).toEqual([]);
  });
});

describe("S7 alternatives measured with PoB", () => {
  const rules: S7Config = {
    ...s7,
    objective: { weights: { M: 1, D: 1 }, calcProfile: "default" },
    alternatives: {
      min: 1,
      max: 3,
      minUniques: 0,
      examples: 2,
      exemptSlots: ["SlotB"],
      measure: { maxLoss: 0.4, waiverChecks: 2 },
    },
  };
  const u = (id: string): ItemSpec => ({ kind: "unique", uniqueId: id as never });
  const base = { M: 100, D: 100 };
  // Fantasy values per unique worn in SlotA; the target is FixUnique.
  const statsOf: Record<string, Record<string, number>> = {
    U2: { M: 90, D: 100 },
    Weak: { M: 10, D: 40 },
    Pricey: { M: 95, D: 100 },
  };
  // Fantasy catalog: every unique sits on FixBase (ClassX), Other on a ClassY base.
  const entities: Record<string, { baseItemId?: string; itemClass?: string }> = {
    FixBase: { itemClass: "ClassX" },
    OtherBase: { itemClass: "ClassY" },
    Other: { baseItemId: "OtherBase" },
  };
  const catalog = {
    get: (r: { kind: string; id: string }) => ({
      entity: entities[r.id] ?? (r.kind === "uniqueItem" ? { baseItemId: "FixBase" } : {}),
    }),
  };
  const ctx = (
    over: {
      prices?: Record<string, number>;
      priceFails?: boolean;
      failing?: string;
      ssf?: boolean;
    } = {},
  ) => {
    const calls: string[] = [];
    const context = {
      run: { request: { mode: { ssf: over.ssf ?? false, hardcore: false } }, interventions: [] },
      catalog,
      calc: {
        calculate: (input: { state: { items: { slot: string; item: ItemSpec }[] } }) => {
          const worn = input.state.items.find((x) => x.slot === "SlotA")?.item;
          const id = worn?.kind === "unique" ? worn.uniqueId : "crafted";
          calls.push(id);
          if (id === over.failing) {
            return Promise.resolve({
              default: { status: "failed", error: { code: "x", message: "fixture failure" } },
            });
          }
          return Promise.resolve({ default: { status: "ok", calcId: `calc-${id}` } });
        },
        getResult: (calcId: string) =>
          Promise.resolve({ stats: statsOf[calcId.slice("calc-".length)] ?? base }),
      },
      ...(over.prices === undefined && over.priceFails !== true
        ? {}
        : {
            economy: {
              price: (input: { items: { id: string }[] }) =>
                over.priceFails === true
                  ? Promise.reject(new Error("fixture price failure"))
                  : Promise.resolve({
                      prices: input.items.map((item) => ({
                        item: { kind: "uniqueItem", id: item.id },
                        price:
                          over.prices?.[item.id] === undefined
                            ? { status: "uncalibrated", reason: "r" }
                            : {
                                status: "ok",
                                value: { amount: over.prices[item.id], currencyItemId: "FixCoin" },
                              },
                      })),
                    }),
            },
          }),
    };
    return { calls, context: context as never as PipelineContext };
  };
  const choiceWith = (alternatives: ItemSpec[]) => ({
    slots: [
      { ...choice("SlotA", u("FixUnique")), alternatives },
      { ...choice("SlotB", crafted), alternatives: [u("Weak")] },
    ],
  });
  const state = { items: [] } as never;
  const run = async (
    alternatives: ItemSpec[],
    over: Parameters<typeof ctx>[0] = { prices: {} },
  ) => {
    const { calls, context } = ctx(over);
    const found = await alternativeMeasureFindings(
      choiceWith(alternatives) as never,
      rules,
      state,
      base,
      context,
    );
    return { codes: found.map((f) => f.code), found, calls };
  };

  it("weighs the change of every objective output against the target", () => {
    expect(weightedChange({ M: 1, D: 1 }, base, { M: 90, D: 100 })).toEqual({ value: -0.05 });
    expect(weightedChange({ M: 1 }, { M: 0 }, { M: 1 })).toHaveProperty("reason");
    expect(weightedChange({ M: 1 }, base, {})).toHaveProperty("reason");
  });

  it("passes a playable alternative and measures nothing in an exempt slot", async () => {
    const { codes, calls } = await run([u("U2")]);
    expect(codes).toEqual([]);
    expect(calls).toEqual(["U2"]);
  });

  it("rejects a clearly weaker alternative with the measured loss", async () => {
    const { codes, found } = await run([u("U2"), u("Weak")]);
    expect(codes).toEqual(["alternative_too_weak"]);
    expect(found[0]?.path).toBe("/slots/0/alternatives/1");
    expect(found[0]?.message).toContain("75%");
  });

  it("rejects a unique that costs more than the target and is not stronger", async () => {
    const prices = { FixUnique: 5, Pricey: 50, U2: 1 };
    expect((await run([u("Pricey"), u("U2")], { prices })).codes).toEqual([
      "alternative_too_expensive",
    ]);
    // Unknown prices are not a verdict either way.
    expect((await run([u("Pricey")], { prices: { Pricey: 50 } })).codes).toEqual([]);
  });

  it("reports a failed measurement or price lookup instead of passing silently", async () => {
    expect((await run([u("U2")], { failing: "U2", prices: {} })).codes).toEqual([
      "alternative_calc_failed",
    ]);
    expect((await run([u("U2")], {})).found).toMatchObject([
      { code: "alternative_price_unchecked", severity: "warning" },
    ]);
    // Solo self-found has no market, so no prices are asked for.
    expect((await run([u("U2")], { ssf: true })).codes).toEqual([]);
    expect((await run([u("U2")], { priceFails: true })).found).toMatchObject([
      { code: "alternative_price_unchecked", severity: "warning" },
    ]);
  });

  it("checks every weakUniques entry is clearly weaker", async () => {
    const withWeak = (ids: string[]) => ({
      slots: [{ ...choice("SlotA", u("FixUnique")), alternatives: [], weakUniques: ids }],
    });
    const { context } = ctx({ prices: {} });
    const codes = async (ids: string[]) =>
      (await alternativeMeasureFindings(withWeak(ids) as never, rules, state, base, context)).map(
        (f) => f.code,
      );
    expect(await codes(["Weak"])).toEqual([]);
    expect(await codes(["U2"])).toEqual(["weak_unique_playable"]);
  });

  it("does not measure another item class alone in a slot tied to another slot", async () => {
    const tied: S7Config = {
      ...rules,
      slots: [...rules.slots, { id: "SlotC", dependsOnSlot: "SlotA" }],
    };
    const { calls, context } = ctx({ prices: {} });
    const found = await alternativeMeasureFindings(
      {
        slots: [{ ...choice("SlotA", u("FixUnique")), alternatives: [u("Other"), u("U2")] }],
      } as never,
      tied,
      state,
      base,
      context,
    );
    expect(found.map((f) => f.code)).toEqual(["alternative_not_measured"]);
    expect(calls).toEqual(["U2"]);
  });

  it("measures nothing, with a warning, when the target's objective is zero", async () => {
    const { calls, context } = ctx({ prices: {} });
    const found = await alternativeMeasureFindings(
      choiceWith([u("Weak")]) as never,
      rules,
      state,
      { M: 0, D: 100 },
      context,
    );
    expect(found).toMatchObject([{ code: "alternatives_not_measured", severity: "warning" }]);
    expect(calls).toEqual([]);
  });

  it("measures nothing without the measure block", async () => {
    const { calls, context } = ctx();
    const withoutMeasure = { min: 1, max: 3, minUniques: 0, examples: 2, exemptSlots: [] };
    expect(
      await alternativeMeasureFindings(
        choiceWith([u("Weak")]) as never,
        { ...rules, alternatives: withoutMeasure },
        state,
        base,
        context,
      ),
    ).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe("S7 request check", () => {
  it("stops at the start when the budget tiers are not a configured ascending range", () => {
    const config = {
      s7: { tiers: s7.tiers, calcProfiles: s7.calcProfiles },
    } as unknown as StageConfig;
    const plan = (budget: { leveling: string; endgame: string }) =>
      createForgePipeline(config).plan({
        run: { request: { budget }, interventions: [] },
        result: () => undefined,
        latest: () => undefined,
      } as never as PipelineContext);
    expect(plan({ leveling: "mid", endgame: "low" })).toMatchObject({
      kind: "blocked",
      error: { code: "unknown_budget_tier" },
    });
  });
});

describe("resolveS7", () => {
  const base = {
    tiers: s7.tiers,
    calcProfiles: ["default"],
    objective: { weights: { M: 1 }, calcProfile: "default" },
  };
  const release = (slots: object[]) =>
    ({ id: "poe2-fix+r1", itemSlots: { slots, origin: "pob-data" } }) as never;
  const slot = (id: string, order: number, extra: object = {}) => ({
    id,
    order,
    label: id,
    itemClasses: ["ClassX"],
    ...extra,
  });

  it("uses the release slots in PoB order and requires the non-optional, non-dependent ones", () => {
    const out = resolveS7(
      base,
      release([
        slot("B", 2, { dependsOnSlot: "A" }),
        slot("A", 1),
        slot("C", 3, { optional: true }),
      ]),
    );
    if (typeof out === "string") throw new Error(out);
    expect(out.slots.map((s) => s.id)).toEqual(["A", "B", "C"]);
    expect(out.requiredSlots).toEqual(["A"]);
  });

  it("names a missing slot list or unknown required slot instead of guessing", () => {
    expect(typeof resolveS7(base, undefined)).toBe("string");
    expect(resolveS7({ ...base, requiredSlots: ["Z"] }, release([slot("A", 1)]))).toMatch(/Z/);
  });

  it("rejects an override slot the release does not have", () => {
    expect(resolveS7({ ...base, slots: ["Typo"] }, release([slot("A", 1)]))).toMatch(/Typo/);
  });

  it("does not require swap weapon set slots by default", () => {
    const out = resolveS7(base, release([slot("A", 1), slot("A Swap", 2, { weaponSet: 2 })]));
    if (typeof out === "string") throw new Error(out);
    expect(out.requiredSlots).toEqual(["A"]);
  });

  it("lets the config override the slots without class rules", () => {
    const out = resolveS7({ ...base, slots: ["Q"] }, undefined);
    if (typeof out === "string") throw new Error(out);
    expect(out.slots).toEqual([{ id: "Q" }]);
    expect(out.requiredSlots).toEqual(["Q"]);
  });
});
