import { describe, expect, it } from "vitest";
import {
  BuildState,
  GemId,
  ModId,
  PassiveNodeId,
  SynergyCandidate,
  UniqueItemId,
  SynergyNote,
} from "@astrolabe/contracts";
import type { MechanicKey, MechanicsIndex } from "@astrolabe/contracts";
import {
  SynergyConfig,
  SynergyInputError,
  buildContext,
  SynergyLimitError,
  candidateId,
  createSynergyCandidateSource,
  createSynergyCatalog,
  deriveCandidates,
  prepareSynergyIndex,
  selectCandidates,
} from "../src/index.js";
import type { DeriveOptions, SynergyCatalog } from "../src/index.js";
import { RELEASE, config, fx, makeCatalog, makeIndex, ref, shippedConfig } from "./fixtures.js";
import type { EntityInput } from "./fixtures.js";

function derive(
  index: MechanicsIndex,
  options: DeriveOptions = {},
  catalog: SynergyCatalog = makeCatalog(index),
  cfg: SynergyConfig = config(),
) {
  return deriveCandidates(prepareSynergyIndex(index, catalog, cfg), options);
}

const pairs = (cs: readonly SynergyCandidate[]) =>
  cs.map((c) => [c.relation, ...c.members.map((m) => `${m.role}:${m.ref.id}`)].join(" "));

const key = (k: string) => k as MechanicKey;

/** A cursed affix with a drawback on mod:Fizz, and three entities that pay it off. */
const drawbackWorld: EntityInput[] = [
  { kind: "mod", id: "fizz-plain", lines: [{ facets: [fx.effect("mod:Fizz")] }] },
  { kind: "mod", id: "fizz-plain-2", lines: [{ facets: [fx.effect("mod:Fizz")] }] },
  { kind: "mod", id: "fizz-cursed", lines: [{ facets: [fx.effect("mod:Fizz", "negative")] }] },
  {
    kind: "uniqueItem",
    id: "Umbral Mirror",
    lines: [{ facets: [fx.effect("mod:Glow")] }, { facets: [fx.mentions("mod:Fizz")] }],
  },
  { kind: "passiveNode", id: "p-fizz-scaler", lines: [{ facets: [fx.scalesWith("mod:Fizz")] }] },
  {
    kind: "uniqueItem",
    id: "Still Lantern",
    lines: [{ support: "partial", facets: [fx.overrides("mod:Fizz")] }],
  },
];

describe("relations (ADR-0008)", () => {
  it("finds drawbacks against the usual sign and the entities that exploit or neutralize them", () => {
    const index = makeIndex(drawbackWorld, { "mod:Fizz": "positive" });
    const { candidates } = derive(index);
    expect(pairs(candidates).sort()).toEqual(
      [
        "exploitsDrawback provider:fizz-cursed consumer:Umbral Mirror",
        "exploitsDrawback provider:fizz-cursed consumer:p-fizz-scaler",
        "neutralizesDrawback provider:fizz-cursed consumer:Still Lantern",
        // the mention also links the plain affixes, weakly; measurement sorts it out
        "mentions provider:fizz-plain consumer:Umbral Mirror",
        "mentions provider:fizz-plain-2 consumer:Umbral Mirror",
      ].sort(),
    );
    const byConsumer = new Map(
      candidates.filter((c) => c.relation !== "mentions").map((c) => [c.members[1]?.ref.id, c]),
    );
    // scaling on the key is a strong link, a name mention a weak one
    expect(byConsumer.get("p-fizz-scaler")?.confidence).toBe("high");
    expect(byConsumer.get("Umbral Mirror")?.confidence).toBe("low");
    // only the line the relation rests on, and the weakest support of those lines
    expect(byConsumer.get("Umbral Mirror")?.members[1]?.lines).toEqual([1]);
    expect(byConsumer.get("Still Lantern")?.pobSupport).toBe("partial");
    expect(byConsumer.get("p-fizz-scaler")?.pobSupport).toBe("full");
    for (const c of candidates) {
      expect(SynergyCandidate.parse(c)).toEqual(c);
      expect(c.origin).toBe("mechanics");
      expect(c.keys).toEqual(["mod:Fizz"]);
      if (c.relation === "mentions") expect(c.confidence).toBe("low");
    }
  });

  it("never calls a range across zero a drawback, and keeps negated keys apart", () => {
    const index = makeIndex(
      [
        { kind: "mod", id: "fizz-mixed", lines: [{ facets: [fx.effect("mod:Fizz", "mixed")] }] },
        { kind: "passiveNode", id: "p-fizz", lines: [{ facets: [fx.scalesWith("mod:Fizz")] }] },
        { kind: "passiveNode", id: "p-gloom", lines: [{ facets: [fx.grants("condition:Gloom")] }] },
        {
          kind: "uniqueItem",
          id: "Bright Band",
          lines: [{ facets: [fx.requires("condition:Not/Gloom")] }],
        },
      ],
      { "mod:Fizz": "positive" },
    );
    const relations = derive(index).candidates.map((c) => c.relation);
    expect(relations).not.toContain("exploitsDrawback");
    expect(relations).not.toContain("enables");
  });

  it("calls nothing a drawback when the key has no usual sign", () => {
    const index = makeIndex(drawbackWorld);
    const { candidates } = derive(index);
    expect(candidates.filter((c) => c.relation.includes("Drawback"))).toEqual([]);
  });

  it("links a granted condition to the lines that need it (enables)", () => {
    const index = makeIndex([
      {
        kind: "passiveNode",
        id: "p-gloom-giver",
        lines: [{ facets: [fx.grants("condition:Gloom")] }],
      },
      {
        kind: "uniqueItem",
        id: "Gloom Band",
        lines: [{ facets: [fx.requires("condition:Gloom")] }],
      },
      { kind: "mod", id: "gloom-stacker", lines: [{ facets: [fx.scalesWith("condition:Gloom")] }] },
    ]);
    expect(pairs(derive(index).candidates).sort()).toEqual([
      "enables provider:p-gloom-giver consumer:Gloom Band",
      "enables provider:p-gloom-giver consumer:gloom-stacker",
    ]);
  });

  it("does not make enables through namespaces outside enablesNamespaces", () => {
    const index = makeIndex([
      { kind: "passiveNode", id: "p-a", lines: [{ facets: [fx.grants("condition:Gloom")] }] },
      { kind: "uniqueItem", id: "U", lines: [{ facets: [fx.requires("condition:Gloom")] }] },
    ]);
    const cfg = config({ enablesNamespaces: ["keystone"] });
    expect(derive(index, {}, makeCatalog(index), cfg).candidates).toEqual([]);
  });

  it("lets only configured kinds provide scales, and keeps the stronger relation for one pair", () => {
    const index = makeIndex([
      { kind: "mod", id: "spark-affix", lines: [{ facets: [fx.effect("multiplier:Spark")] }] },
      {
        kind: "uniqueItem",
        id: "Spark Crown",
        lines: [{ facets: [fx.effect("multiplier:Spark")] }],
      },
      {
        kind: "passiveNode",
        id: "p-spark-giver",
        lines: [{ facets: [fx.grants("multiplier:Spark"), fx.effect("multiplier:Spark")] }],
      },
      {
        kind: "passiveNode",
        id: "p-spark-user",
        lines: [{ facets: [fx.scalesWith("multiplier:Spark")] }],
      },
    ]);
    expect(pairs(derive(index).candidates).sort()).toEqual([
      "enables provider:p-spark-giver consumer:p-spark-user",
      "scales provider:Spark Crown consumer:p-spark-user",
    ]);
  });

  it("links mentions with low confidence", () => {
    const index = makeIndex([
      { kind: "uniqueItem", id: "Echo Idol", lines: [{ facets: [fx.mentions("mod:Hush")] }] },
      { kind: "passiveNode", id: "p-hush", lines: [{ facets: [fx.effect("mod:Hush", "flag")] }] },
    ]);
    const [c] = derive(index).candidates;
    expect(c?.relation).toBe("mentions");
    expect(c?.confidence).toBe("low");
  });

  it("links namesakes in equivalent namespaces, with low confidence and both keys", () => {
    const index = makeIndex(
      [
        { kind: "mod", id: "plain", lines: [{ facets: [fx.effect("mod:Hum")] }] },
        { kind: "mod", id: "cursed", lines: [{ facets: [fx.effect("mod:Hum", "negative")] }] },
        { kind: "passiveNode", id: "p-hum", lines: [{ facets: [fx.scalesWith("stat:Hum")] }] },
      ],
      { "mod:Hum": "positive" },
    );
    const [c] = derive(index).candidates;
    expect(c?.relation).toBe("exploitsDrawback");
    expect(c?.keys).toEqual(["mod:Hum", "stat:Hum"]);
    expect(c?.confidence).toBe("low");
    expect(
      derive(index, {}, makeCatalog(index), config({ equivalentNamespaces: [] })).candidates,
    ).toEqual([]);
  });

  it("makes item-condition candidates with the release's slot and rarity, never guessing", () => {
    const index = makeIndex([
      {
        kind: "passiveNode",
        id: "p-ring",
        lines: [
          {
            facets: [
              fx.effect("mod:Glimmer", "positive", 0),
              fx.requires("itemCondition:FABLED", 0),
              fx.requires("slot:Slot Gamma", 0),
              // another modifier of the same line, restricted elsewhere
              fx.requires("slot:Slot Omega", 1),
            ],
          },
        ],
      },
      {
        kind: "uniqueItem",
        id: "Loose Wish",
        lines: [{ facets: [fx.requires("itemCondition:FABLED")] }],
      },
    ]);
    const catalog = makeCatalog(index, { rarities: ["FABLED"], slots: ["Slot Gamma"] });
    const result = derive(index, {}, catalog);
    expect(result.candidates).toHaveLength(1);
    const [c] = result.candidates;
    expect(c?.relation).toBe("itemCondition");
    expect(c?.members).toEqual([
      { ref: ref("passiveNode", "p-ring"), role: "consumer", lines: [0] },
    ]);
    // the slot of the same PoB modifier, not the one of modifier 1
    expect(c?.requirement).toEqual({ slot: "Slot Gamma", rarity: "FABLED" });
    expect(c?.keys).toEqual(["itemCondition:FABLED", "slot:Slot Gamma"]);
    expect(result.skipped).toContainEqual(
      expect.objectContaining({
        key: "itemCondition:FABLED",
        reason: "itemConditionWithoutSlot",
        consumers: 1,
      }),
    );
    // a condition that is not a release rarity, or a release without rarities: reported
    const noRarity = derive(index, {}, makeCatalog(index, { slots: ["Slot Gamma"] }));
    expect(noRarity.candidates).toEqual([]);
    expect(noRarity.skipped).toContainEqual(
      expect.objectContaining({ reason: "unknownItemCondition" }),
    );
    // a slot the release does not have (or a release without slots): reported
    for (const slots of [["Slot Delta"], undefined]) {
      const unknownSlot = derive(index, {}, makeCatalog(index, { rarities: ["FABLED"], slots }));
      expect(unknownSlot.candidates).toEqual([]);
      expect(unknownSlot.skipped).toContainEqual(
        expect.objectContaining({ key: "slot:Slot Gamma", reason: "unknownSlot" }),
      );
    }
  });
});

describe("limits and catalog", () => {
  it("skips and reports keys that are too common instead of cutting silently", () => {
    const providers: EntityInput[] = ["a", "b", "c"].map((id) => ({
      kind: "passiveNode",
      id: `p-${id}`,
      lines: [{ facets: [fx.grants("condition:Common")] }],
    }));
    const index = makeIndex([
      ...providers,
      { kind: "uniqueItem", id: "Needy", lines: [{ facets: [fx.requires("condition:Common")] }] },
    ]);
    const result = derive(index, {}, makeCatalog(index), config({ maxProvidersPerKey: 2 }));
    expect(result.candidates).toEqual([]);
    expect(result.skipped).toEqual([
      {
        relation: "enables",
        key: "condition:Common",
        via: "requires+scalesWith",
        reason: "tooManyProviders",
        providers: 3,
        consumers: 1,
      },
    ]);
    const consumers = derive(index, {}, makeCatalog(index), config({ maxConsumersPerKey: 0 }));
    expect(consumers.skipped).toContainEqual(
      expect.objectContaining({ reason: "tooManyConsumers", consumers: 1 }),
    );
  });

  it("reports a too common namesake under its own provider key, per rule", () => {
    const index = makeIndex(
      [
        ...["a", "b"].map((id): EntityInput => ({
          kind: "mod",
          id: `cursed-${id}`,
          lines: [{ facets: [fx.effect("mod:Hum", "negative")] }],
        })),
        { kind: "mod", id: "plain", lines: [{ facets: [fx.effect("mod:Hum")] }] },
        { kind: "mod", id: "plain-2", lines: [{ facets: [fx.effect("mod:Hum")] }] },
        { kind: "mod", id: "plain-3", lines: [{ facets: [fx.effect("mod:Hum")] }] },
        {
          kind: "passiveNode",
          id: "p-hum",
          lines: [{ facets: [fx.scalesWith("stat:Hum"), fx.mentions("stat:Hum")] }],
        },
      ],
      { "mod:Hum": "positive" },
    );
    const result = derive(index, {}, makeCatalog(index), config({ maxProvidersPerKey: 1 }));
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          relation: "exploitsDrawback",
          key: "stat:Hum",
          providerKey: "mod:Hum",
          via: "scalesWith",
          providers: 2,
        }),
        expect.objectContaining({ relation: "exploitsDrawback", via: "mentions", providers: 2 }),
      ]),
    );
  });

  it("never puts an entity missing from the catalog into a candidate, and reports it", () => {
    const index = makeIndex(drawbackWorld, { "mod:Fizz": "positive" });
    const result = derive(index, {}, makeCatalog(index, { missing: ["Still Lantern"] }));
    expect(result.unknownEntities).toEqual([ref("uniqueItem", "Still Lantern")]);
    expect(result.candidates.some((c) => c.members.some((m) => m.ref.id === "Still Lantern"))).toBe(
      false,
    );
  });

  it("leaves unique-only mods to their unique and keeps rollable ones", () => {
    const index = makeIndex([
      { kind: "uniqueItem", id: "Self Crown", lines: [{ facets: [fx.grants("condition:Own")] }] },
      { kind: "mod", id: "self-crown-line", lines: [{ facets: [fx.requires("condition:Own")] }] },
      { kind: "mod", id: "self-crown-roll", lines: [{ facets: [fx.requires("condition:Own")] }] },
      { kind: "passiveNode", id: "p-own", lines: [{ facets: [fx.requires("condition:Own")] }] },
    ]);
    const catalog = makeCatalog(index, {
      uniqueMods: { "Self Crown": ["self-crown-line", "self-crown-roll"] },
      unrollable: ["self-crown-line"],
    });
    const result = derive(index, {}, catalog);
    // the rollable mod can sit on another item next to the unique: a real candidate
    expect(pairs(result.candidates).sort()).toEqual([
      "enables provider:Self Crown consumer:p-own",
      "enables provider:Self Crown consumer:self-crown-roll",
    ]);
    expect(result.representedByUnique).toEqual([ref("mod", "self-crown-line")]);
  });

  it("refuses an index and a catalog of different releases", () => {
    const index = makeIndex(drawbackWorld);
    const catalog = { ...makeCatalog(index), dataReleaseId: "poe2-0.0.2+r1" } as SynergyCatalog;
    expect(() => prepareSynergyIndex(index, catalog, config())).toThrow(SynergyInputError);
  });

  it("reports truncation at maxCandidates", () => {
    const index = makeIndex(drawbackWorld, { "mod:Fizz": "positive" });
    const result = derive(index, {}, makeCatalog(index), config({ maxCandidates: 1 }));
    expect(result.candidates).toHaveLength(1);
    expect(result.truncated).toBe(true);
  });
});

describe("ids and ranking", () => {
  it("hashes relation, keys and members into a stable id, independent of order and lines", () => {
    const members = [
      { ref: ref("mod", "x"), role: "provider" as const },
      { ref: ref("passiveNode", "y"), role: "consumer" as const },
    ];
    const keys = [key("condition:B"), key("condition:A")];
    const id = candidateId({ relation: "enables", keys, members });
    expect(id).toMatch(/^syn_[0-9a-f]{16}$/);
    expect(
      candidateId({
        relation: "enables",
        keys: [...keys].reverse(),
        members: [...members].reverse(),
      }),
    ).toBe(id);
    expect(candidateId({ relation: "scales", keys, members })).not.toBe(id);
    expect(
      candidateId({ relation: "enables", keys, members, requirement: { slot: "Slot Gamma" } }),
    ).not.toBe(id);
  });

  it("is deterministic: the same index in another order gives the same ranked list", () => {
    const a = makeIndex(drawbackWorld, { "mod:Fizz": "positive" });
    const b = makeIndex([...drawbackWorld].reverse(), { "mod:Fizz": "positive" });
    expect(derive(b).candidates).toEqual(derive(a).candidates);
  });

  it("ranks a link whose roles few entities play above a common one, per role", () => {
    const givers = (key: string, n: number, prefix: string): EntityInput[] =>
      Array.from({ length: n }, (_, i) => ({
        kind: "passiveNode",
        id: `${prefix}-${i}`,
        lines: [{ facets: [fx.grants(key)] }],
      }));
    const takers = (key: string, n: number, prefix: string): EntityInput[] =>
      Array.from({ length: n }, (_, i) => ({
        kind: "uniqueItem",
        id: `${prefix}-${i}`,
        lines: [{ facets: [fx.requires(key)] }],
      }));
    // Busy: three providers, one consumer; Crowd: one provider, three consumers; Rare: one each
    const index = makeIndex([
      ...givers("condition:Busy", 3, "busy-giver"),
      ...takers("condition:Busy", 1, "busy-taker"),
      ...givers("condition:Crowd", 1, "crowd-giver"),
      ...takers("condition:Crowd", 3, "crowd-taker"),
      ...givers("condition:Rare", 1, "rare-giver"),
      ...takers("condition:Rare", 1, "rare-taker"),
    ]);
    const ranked = derive(index).candidates.map((c) => c.keys[0]);
    expect(ranked[0]).toBe("condition:Rare");
    expect(ranked.slice(1).every((k) => k !== "condition:Rare")).toBe(true);
    // a crowded provider side weighs like a crowded consumer side
    const busy = ranked.indexOf(key("condition:Busy"));
    const crowd = ranked.indexOf(key("condition:Crowd"));
    expect(busy).toBeGreaterThan(0);
    expect(crowd).toBeGreaterThan(0);
  });

  it("ranks a link merged over several keys by its rarest key", () => {
    const index = makeIndex([
      ...["a", "b", "c"].map((id): EntityInput => ({
        kind: "passiveNode",
        id: `common-${id}`,
        lines: [{ facets: [fx.grants("condition:Common")] }],
      })),
      {
        kind: "passiveNode",
        id: "p-both",
        lines: [{ facets: [fx.grants("condition:Common"), fx.grants("condition:Rare")] }],
      },
      {
        kind: "uniqueItem",
        id: "Both Ring",
        lines: [{ facets: [fx.requires("condition:Common"), fx.requires("condition:Rare")] }],
      },
      { kind: "passiveNode", id: "p-solo", lines: [{ facets: [fx.grants("condition:Solo")] }] },
      ...["x", "y"].map((id): EntityInput => ({
        kind: "uniqueItem",
        id: `solo-taker-${id}`,
        lines: [{ facets: [fx.requires("condition:Solo")] }],
      })),
    ]);
    const ranked = pairs(derive(index).candidates);
    // p-both → Both Ring runs through Common (4 providers) and Rare (1): ranked by Rare
    expect(ranked[0]).toBe("enables provider:p-both consumer:Both Ring");
    expect(derive(index).candidates[0]?.keys).toEqual(["condition:Common", "condition:Rare"]);
  });

  it("drops candidates below minScore and counts them", () => {
    const index = makeIndex(drawbackWorld, { "mod:Fizz": "positive" });
    const result = derive(index, {}, makeCatalog(index), config({ minScore: 1000 }));
    expect(result.candidates).toEqual([]);
    expect(result.filtered.belowMinScore).toBe(5);
  });
});

describe("filter for the build", () => {
  const world: EntityInput[] = [
    { kind: "passiveNode", id: "p-asc-other", lines: [{ facets: [fx.grants("condition:Dusk")] }] },
    { kind: "passiveNode", id: "p-asc-own", lines: [{ facets: [fx.grants("condition:Dawn")] }] },
    { kind: "uniqueItem", id: "Dusk Ring", lines: [{ facets: [fx.requires("condition:Dusk")] }] },
    {
      kind: "uniqueItem",
      id: "Dawn Ring",
      lines: [
        {
          facets: [
            fx.requires("condition:Dawn", 0),
            fx.requires("skillType:Whirl", 0),
            // a restriction on another modifier of the line does not touch the candidate
            fx.requires("skillType:Spin", 1),
          ],
        },
      ],
    },
    { kind: "passiveNode", id: "p-noon", lines: [{ facets: [fx.grants("condition:Noon")] }] },
    { kind: "mod", id: "noon-mod", lines: [{ facets: [fx.requires("condition:Noon")] }] },
  ];
  const index = makeIndex(world);
  const catalog = makeCatalog(index, {
    ascendancy: { "p-asc-other": "asc-other", "p-asc-own": "asc-own" },
  });

  it("drops other ascendancies, foreign skill types, satisfied keys and what the build has", () => {
    const all = derive(index, {}, catalog).candidates;
    expect(all).toHaveLength(3);
    const own = derive(index, { build: { ascendancyId: "asc-own" } }, catalog);
    expect(pairs(own.candidates).sort()).toEqual([
      "enables provider:p-asc-own consumer:Dawn Ring",
      "enables provider:p-noon consumer:noon-mod",
    ]);
    expect(own.filtered.otherAscendancy).toBe(1);

    const keyed = derive(
      index,
      { build: { ascendancyId: "asc-own", satisfiedKeys: [key("condition:Noon")] } },
      catalog,
    );
    expect(keyed.candidates).toEqual([]);
    expect(keyed.filtered).toMatchObject({ restrictedToOtherBuild: 1, alreadyEnabled: 1 });

    const whirl = derive(
      index,
      { build: { ascendancyId: "asc-own", satisfiedKeys: [key("skillType:Whirl")] } },
      catalog,
    );
    expect(pairs(whirl.candidates)).toContain("enables provider:p-asc-own consumer:Dawn Ring");

    const present = derive(
      index,
      { build: { present: [ref("passiveNode", "p-noon"), ref("mod", "noon-mod")] } },
      catalog,
    );
    expect(present.filtered.allPresent).toBe(1);
  });

  it("ranks a candidate with a member the build already has higher", () => {
    const before = derive(index, {}, catalog).candidates.map((c) => c.members[0]?.ref.id);
    const last = before.at(-1);
    expect(last).toBeDefined();
    const boosted = derive(
      index,
      { build: { present: [ref("passiveNode", last ?? "")] } },
      catalog,
    ).candidates;
    expect(boosted[0]?.members[0]?.ref.id).toBe(last);
  });
});

describe("research notes", () => {
  const note = (
    id: string,
    entities: [string, string][],
    release = RELEASE,
    status: "valid" | "stale" = "valid",
  ) =>
    SynergyNote.parse({
      id,
      dataReleaseId: release,
      ...(status === "stale" ? { staleReason: "an invented entity changed" } : {}),
      entities: entities.map(([kind, eid]) => ({ kind, id: eid })),
      claim: [{ type: "text", text: "An invented paraphrase without numbers." }],
      source: {
        url: "https://example.invalid/note",
        title: "Invented source",
        retrievedAt: "2026-11-28T00:00:00Z",
      },
      status,
      createdAt: "2026-11-28T00:00:00Z",
    });

  it("attaches notes to matching candidates, adds research candidates beyond limits, reports unlinked notes", () => {
    const world: EntityInput[] = [
      ...["a", "b", "c"].map((id): EntityInput => ({
        kind: "passiveNode",
        id: `p-${id}`,
        lines: [{ facets: [fx.grants("condition:Common")] }],
      })),
      { kind: "uniqueItem", id: "Needy", lines: [{ facets: [fx.requires("condition:Common")] }] },
      { kind: "passiveNode", id: "p-rare", lines: [{ facets: [fx.grants("condition:Rare")] }] },
      { kind: "uniqueItem", id: "Rare Ring", lines: [{ facets: [fx.requires("condition:Rare")] }] },
    ];
    const index = makeIndex(world);
    const notes = [
      note("note_rare", [
        ["passiveNode", "p-rare"],
        ["uniqueItem", "Rare Ring"],
      ]),
      note("note_common", [
        ["passiveNode", "p-a"],
        ["uniqueItem", "Needy"],
      ]),
      note("note_lonely", [
        ["passiveNode", "p-b"],
        ["uniqueItem", "Rare Ring"],
      ]),
    ];
    const result = derive(index, { notes }, makeCatalog(index), config({ maxProvidersPerKey: 2 }));
    const byPair = new Map(result.candidates.map((c) => [pairs([c])[0], c]));
    expect(byPair.get("enables provider:p-rare consumer:Rare Ring")).toMatchObject({
      origin: "mechanics",
      noteIds: ["note_rare"],
    });
    expect(byPair.get("enables provider:p-a consumer:Needy")).toMatchObject({
      origin: "research",
      noteIds: ["note_common"],
    });
    expect(result.unlinkedNotes).toEqual(["note_lonely"]);
    // a note the index cannot link is still a question for the engine, without roles or keys
    const noted = result.candidates.find((c) => c.relation === "noted");
    expect(noted).toMatchObject({
      origin: "research",
      keys: [],
      confidence: "low",
      noteIds: ["note_lonely"],
    });
    expect(noted?.pobSupport).toBeUndefined();
    expect(noted?.members.map((m) => m.role)).toEqual(["member", "member"]);
    expect(SynergyCandidate.parse(noted)).toEqual(noted);
  });

  it("puts a note on the index candidate of its pair, even when it links through more keys", () => {
    const index = makeIndex([
      { kind: "passiveNode", id: "p-a", lines: [{ facets: [fx.grants("condition:Common")] }] },
      { kind: "passiveNode", id: "p-b", lines: [{ facets: [fx.grants("condition:Common")] }] },
      {
        kind: "passiveNode",
        id: "p-two",
        lines: [{ facets: [fx.grants("condition:Common"), fx.grants("condition:Rare")] }],
      },
      {
        kind: "uniqueItem",
        id: "Twin Ring",
        lines: [
          { facets: [fx.requires("condition:Common")] },
          { facets: [fx.requires("condition:Rare")] },
        ],
      },
    ]);
    const notes = [
      note("note_twin", [
        ["passiveNode", "p-two"],
        ["uniqueItem", "Twin Ring"],
      ]),
      note(
        "note_twin-stale",
        [
          ["passiveNode", "p-two"],
          ["uniqueItem", "Twin Ring"],
        ],
        RELEASE,
        "stale",
      ),
    ];
    const result = derive(index, { notes }, makeCatalog(index), config({ maxProvidersPerKey: 2 }));
    const twins = result.candidates.filter((c) => c.members.some((m) => m.ref.id === "p-two"));
    expect(twins).toHaveLength(1);
    expect(twins[0]).toMatchObject({
      origin: "mechanics",
      keys: ["condition:Rare"],
      noteIds: ["note_twin", "note_twin-stale"],
    });
  });

  it("reports notes naming an entity outside the catalog (G1) and accepts gems outside the index", () => {
    const index = makeIndex(drawbackWorld);
    const catalog = createSynergyCatalog({
      dataReleaseId: index.dataReleaseId,
      uniqueItems: [],
      passiveNodes: [{ id: PassiveNodeId.parse("p-fizz-scaler") }],
      mods: [{ id: ModId.parse("fizz-cursed"), spawnWeights: [] }],
      gems: [{ id: GemId.parse("gem-invented") }],
      otherRefs: [{ kind: "baseItem", id: "base-invented" }],
    });
    const notes = [
      note("note_base", [
        ["baseItem", "base-invented"],
        ["mod", "fizz-cursed"],
      ]),
      note("note_ghost", [
        ["mod", "fizz-cursed"],
        ["uniqueItem", "Not In Catalog"],
      ]),
      note("note_gem", [
        ["gem", "gem-invented"],
        ["passiveNode", "p-fizz-scaler"],
      ]),
    ];
    const result = derive(index, { notes }, catalog);
    expect(result.invalidNotes).toEqual(["note_ghost"]);
    expect(result.unlinkedNotes).toContain("note_base");
    expect(result.candidates.every((c) => !c.noteIds.includes("note_ghost" as never))).toBe(true);
    expect(result.candidates.find((c) => c.noteIds.some((n) => n === "note_gem"))).toMatchObject({
      relation: "noted",
      noteIds: ["note_gem"],
    });
  });

  it("keeps a note the index links only in part as a noted candidate with all its entities", () => {
    const index = makeIndex([
      { kind: "passiveNode", id: "p-g", lines: [{ facets: [fx.grants("condition:Glint")] }] },
      {
        kind: "uniqueItem",
        id: "Glint Ring",
        lines: [{ facets: [fx.requires("condition:Glint")] }],
      },
    ]);
    const catalog = createSynergyCatalog({
      dataReleaseId: index.dataReleaseId,
      uniqueItems: [{ id: UniqueItemId.parse("Glint Ring"), mods: [] }],
      passiveNodes: [{ id: PassiveNodeId.parse("p-g") }],
      mods: [],
      gems: [{ id: GemId.parse("gem-glint") }],
    });
    const notes = [
      note("note_part", [
        ["passiveNode", "p-g"],
        ["uniqueItem", "Glint Ring"],
        ["gem", "gem-glint"],
      ]),
    ];
    const result = derive(index, { notes }, catalog);
    expect(result.unlinkedNotes).toEqual([]);
    const withNote = result.candidates.filter((c) => c.noteIds.some((id) => id === "note_part"));
    expect(withNote.map((c) => c.relation).sort()).toEqual(["enables", "noted"]);
    expect(withNote.find((c) => c.relation === "noted")?.members).toHaveLength(3);
  });

  it("refuses notes of another release", () => {
    const index = makeIndex(drawbackWorld);
    const notes = [
      note(
        "note_other",
        [
          ["mod", "fizz-cursed"],
          ["passiveNode", "p-fizz-scaler"],
        ],
        "poe2-0.0.2+r1",
      ),
    ];
    expect(() => derive(index, { notes })).toThrow(SynergyInputError);
  });
});

describe("selection and the server port", () => {
  const index = makeIndex(drawbackWorld, { "mod:Fizz": "positive" });

  it("filters by refs, keys, relations and support, keeps rank, and reports truncation", () => {
    const { candidates } = derive(index);
    const sel = selectCandidates(candidates, { refs: [ref("mod", "fizz-cursed")], limit: 2 });
    expect(sel.candidates).toEqual(candidates.slice(0, 2));
    expect(sel.truncated).toBe(true);
    expect(() => selectCandidates(candidates, { limit: -1 })).toThrow();
    expect(
      selectCandidates(candidates, { relations: ["neutralizesDrawback"] }).candidates,
    ).toHaveLength(1);
    expect(selectCandidates(candidates, { keys: [key("mod:Other")] }).candidates).toEqual([]);
  });

  it("answers through the port with a catalog lookup and a build state, cached per index", () => {
    const entities = new Map(
      index.entities.map((e) => [
        `${e.ref.kind}:${e.ref.id}`,
        { entity: { id: e.ref.id, mods: [], spawnWeights: [{ weight: 1 }] } },
      ]),
    );
    const lookup = { get: (r: { kind: string; id: string }) => entities.get(`${r.kind}:${r.id}`) };
    const source = createSynergyCandidateSource(shippedConfig());
    const build = BuildState.parse({
      classId: "class-invented",
      level: 1,
      tree: { allocated: [{ nodeId: "p-fizz-scaler" }] },
      skills: [],
      items: [],
    });
    const input = { index, catalog: lookup, filter: {}, notes: [], build };
    const first = source.candidates(input);
    expect(first).toEqual(source.candidates(input));
    expect(first[0]?.members.some((m) => m.ref.id === "p-fizz-scaler")).toBe(true);
    expect(buildContext(build).present).toEqual([ref("passiveNode", "p-fizz-scaler")]);
  });

  it("filters before the candidate cap and refuses to cut silently", () => {
    const entities = new Map(
      index.entities.map((e) => [
        `${e.ref.kind}:${e.ref.id}`,
        { entity: { id: e.ref.id, mods: [], spawnWeights: [{ weight: 1 }] } },
      ]),
    );
    const lookup = { get: (r: { kind: string; id: string }) => entities.get(`${r.kind}:${r.id}`) };
    const source = createSynergyCandidateSource(config({ maxCandidates: 1 }));
    const all = derive(index).candidates;
    // the only neutralizing candidate is not the best overall, so a cap before the filter loses it
    expect(all[0]?.relation).not.toBe("neutralizesDrawback");
    const narrow = source.candidates({
      index,
      catalog: lookup,
      filter: { relations: ["neutralizesDrawback"] },
      notes: [],
    });
    expect(narrow).toEqual(all.filter((c) => c.relation === "neutralizesDrawback"));
    expect(narrow).toHaveLength(1);
    expect(() => source.candidates({ index, catalog: lookup, filter: {}, notes: [] })).toThrow(
      SynergyLimitError,
    );
    expect(source.lookup({ index, catalog: lookup, filter: {}, notes: [] }).truncated).toBe(true);
  });

  it("prepares again when rarities or slots change", () => {
    const ringIndex = makeIndex([
      {
        kind: "passiveNode",
        id: "p-ring",
        lines: [{ facets: [fx.requires("itemCondition:FABLED"), fx.requires("slot:Slot Gamma")] }],
      },
    ]);
    const lookup = { get: () => ({ entity: {} }) };
    const source = createSynergyCandidateSource(shippedConfig());
    const base = { index: ringIndex, catalog: lookup, filter: {}, notes: [] };
    expect(
      source.candidates({ ...base, rarityIds: ["FABLED"], slotIds: ["Slot Gamma"] }),
    ).toHaveLength(1);
    expect(source.candidates({ ...base, rarityIds: ["FABLED"], slotIds: ["Slot Delta"] })).toEqual(
      [],
    );
    expect(
      source.candidates({ ...base, rarityIds: ["FABLED"], slotIds: ["Slot Gamma"] }),
    ).toHaveLength(1);
  });

  it("keeps the item condition of a passive the build already has", () => {
    const ringIndex = makeIndex([
      {
        kind: "passiveNode",
        id: "p-ring",
        lines: [{ facets: [fx.requires("itemCondition:FABLED"), fx.requires("slot:Slot Gamma")] }],
      },
    ]);
    const catalog = makeCatalog(ringIndex, { rarities: ["FABLED"], slots: ["Slot Gamma"] });
    const result = derive(
      ringIndex,
      { build: { present: [ref("passiveNode", "p-ring")] } },
      catalog,
    );
    expect(result.candidates.map((c) => c.relation)).toEqual(["itemCondition"]);
  });

  it("throws when a catalog passive has an unreadable ascendancy", () => {
    const lookup = {
      get: (r: { kind: string }) => ({
        entity: r.kind === "passiveNode" ? { ascendancyId: 7 } : { mods: [], spawnWeights: [] },
      }),
    };
    const source = createSynergyCandidateSource(shippedConfig());
    const build = BuildState.parse({
      classId: "c",
      ascendancyId: "asc",
      level: 1,
      tree: { allocated: [] },
      skills: [],
      items: [],
    });
    expect(() =>
      source.candidates({ index, catalog: lookup, filter: {}, notes: [], build }),
    ).toThrow(SynergyInputError);
  });
});

describe("config", () => {
  it("the shipped config/synergy/candidates.json is valid", () => {
    expect(shippedConfig().version).toBe("synergy-candidates-1");
  });

  it("rejects a missing relation weight and a self-equivalent namespace", () => {
    const raw = { ...shippedConfig() };
    const weights: Partial<typeof raw.relationWeights> = { ...raw.relationWeights };
    delete weights.mentions;
    expect(SynergyConfig.safeParse({ ...raw, relationWeights: weights }).success).toBe(false);
    expect(
      SynergyConfig.safeParse({ ...raw, equivalentNamespaces: [["mod", "mod"]] }).success,
    ).toBe(false);
    expect(
      SynergyConfig.safeParse({ ...raw, supportWeights: { ...raw.supportWeights, typo: 1 } })
        .success,
    ).toBe(false);
  });
});
