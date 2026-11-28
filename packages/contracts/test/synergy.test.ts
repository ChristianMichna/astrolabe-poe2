import { describe, expect, it } from "vitest";
import {
  CatalogManifest,
  LineMechanics,
  MechanicFacet,
  MechanicKey,
  MechanicsIndex,
  SynergyCandidate,
  SynergyLookupInput,
  SynergyMeasurement,
  SynergyNote,
  mechanicKey,
  splitMechanicKey,
  synergyCandidateKey,
} from "../src/index.js";

// Fantasy names only: these tests check shapes, not game facts.
const RELEASE = "poe2-0.1+r1";
const index = {
  schemaVersion: 1,
  dataReleaseId: RELEASE,
  pobVersion: "0.1.0",
  keys: [
    { key: "mod:ExampleResist", usualPolarity: "positive" },
    { key: "condition:ExampleState" },
  ],
  entities: [
    {
      ref: { kind: "uniqueItem", id: "Example Unique, Example Base" },
      lines: [
        {
          line: 0,
          text: "example line",
          support: "full",
          facets: [
            {
              relation: "effect",
              key: "mod:ExampleResist",
              modifier: 0,
              polarity: "negative",
              pobModType: "BASE",
            },
          ],
        },
        {
          line: 1,
          text: "example line",
          support: "none",
          facets: [],
          unparsed: "an effect the engine does not know",
        },
      ],
    },
    {
      ref: { kind: "passiveNode", id: "1234" },
      lines: [
        {
          line: 0,
          text: "example line",
          support: "partial",
          facets: [{ relation: "requires", key: "condition:ExampleState", modifier: 0 }],
          unparsed: "rest",
        },
      ],
    },
  ],
};

const providerRef = { kind: "uniqueItem", id: "Example Unique, Example Base" };

const candidate = {
  id: "syn_0123456789abcdef",
  relation: "exploitsDrawback",
  keys: ["mod:ExampleResist"],
  members: [
    {
      ref: { kind: "uniqueItem", id: "Example Unique, Example Base" },
      role: "provider",
      lines: [0],
    },
    { ref: { kind: "passiveNode", id: "1234" }, role: "consumer", lines: [0] },
  ],
  pobSupport: "partial",
  confidence: "high",
  origin: "mechanics",
};

describe("mechanic keys", () => {
  it("accepts known namespaces, names with spaces, and round-trips", () => {
    const key = mechanicKey("keystone", "Example Keystone");
    expect(splitMechanicKey(key)).toEqual({ namespace: "keystone", name: "Example Keystone" });
  });

  it.each(["unknown:X", "mod:", "mod: X", "mod:X ", "mod:a\nb", "Mod:X"])("rejects %j", (raw) => {
    expect(MechanicKey.safeParse(raw).success).toBe(false);
  });

  it("an effect facet needs a polarity", () => {
    expect(MechanicFacet.safeParse({ relation: "effect", key: "mod:X", modifier: 0 }).success).toBe(
      false,
    );
    expect(
      MechanicFacet.safeParse({ relation: "requires", key: "condition:X", modifier: 0 }).success,
    ).toBe(true);
  });

  it("lines PoB does not support carry no facets, full lines no unparsed rest", () => {
    expect(
      LineMechanics.safeParse({
        line: 0,
        text: "example line",
        support: "none",
        facets: [{ relation: "requires", key: "condition:X", modifier: 0 }],
      }).success,
    ).toBe(false);
    expect(
      LineMechanics.safeParse({ line: 0, text: "x", support: "full", facets: [], unparsed: "x" })
        .success,
    ).toBe(false);
  });
});

describe("mechanics index", () => {
  it("validates", () => {
    expect(MechanicsIndex.safeParse(index).error).toBeUndefined();
  });

  it("rejects facets with unlisted keys, duplicate keys and duplicate entities", () => {
    expect(MechanicsIndex.safeParse({ ...index, keys: index.keys.slice(0, 1) }).success).toBe(
      false,
    );
    expect(
      MechanicsIndex.safeParse({ ...index, keys: [...index.keys, index.keys[0]] }).success,
    ).toBe(false);
    expect(
      MechanicsIndex.safeParse({ ...index, entities: [...index.entities, index.entities[0]] })
        .success,
    ).toBe(false);
  });

  it("covers only uniques, passives and mods", () => {
    const gem = { ...index.entities[1], ref: { kind: "gem", id: "x" } };
    expect(MechanicsIndex.safeParse({ ...index, entities: [gem] }).success).toBe(false);
  });

  it("manifest indexes default to empty and must be unique per kind", () => {
    const manifest = {
      schemaVersion: 1,
      release: {
        id: RELEASE,
        gameVersion: "0.1",
        pobVersion: "0.1.0",
        pipelineRevision: 1,
        sourceHashes: {},
        createdAt: "2026-11-28T00:00:00Z",
      },
      shards: [],
    };
    expect(CatalogManifest.parse(manifest).indexes).toEqual([]);
    const entry = { kind: "mechanics", path: "mechanics.json", sha256: "a".repeat(64), count: 2 };
    expect(CatalogManifest.safeParse({ ...manifest, indexes: [entry] }).error).toBeUndefined();
    expect(CatalogManifest.safeParse({ ...manifest, indexes: [entry, entry] }).success).toBe(false);
  });
});

describe("synergy candidates", () => {
  it("validates", () => {
    expect(SynergyCandidate.safeParse(candidate).error).toBeUndefined();
  });

  it("needs a provider and a consumer, unique members", () => {
    const [provider] = candidate.members;
    expect(SynergyCandidate.safeParse({ ...candidate, members: [provider] }).success).toBe(false);
    expect(
      SynergyCandidate.safeParse({ ...candidate, members: [...candidate.members, provider] })
        .success,
    ).toBe(false);
  });

  it("itemCondition needs a requirement and only a consumer", () => {
    const consumer = candidate.members[1];
    const ok = {
      ...candidate,
      relation: "itemCondition",
      keys: ["itemCondition:ExampleSlot"],
      members: [consumer],
      requirement: { slot: "Example Slot", rarity: "normal" },
    };
    expect(SynergyCandidate.safeParse(ok).error).toBeUndefined();
    expect(SynergyCandidate.safeParse({ ...ok, requirement: undefined }).success).toBe(false);
    expect(
      SynergyCandidate.safeParse({ ...candidate, requirement: { slot: "Example Slot" } }).success,
    ).toBe(false);
  });

  it("mentions are always low confidence", () => {
    expect(SynergyCandidate.safeParse({ ...candidate, relation: "mentions" }).success).toBe(false);
    expect(
      SynergyCandidate.safeParse({ ...candidate, relation: "mentions", confidence: "low" }).success,
    ).toBe(true);
  });
});

describe("candidate keys", () => {
  it("do not depend on the order of keys and members, nor on lines", () => {
    const parsed = SynergyCandidate.parse(candidate);
    const reordered = {
      ...parsed,
      members: [...parsed.members].reverse().map((m) => ({ ...m, lines: [7] })),
    };
    expect(synergyCandidateKey(reordered)).toBe(synergyCandidateKey(parsed));
    expect(synergyCandidateKey({ ...parsed, relation: "scales" })).not.toBe(
      synergyCandidateKey(parsed),
    );
  });

  it("research candidates may lack keys, lines and roles but name their notes", () => {
    const research = {
      ...candidate,
      origin: "research",
      keys: [],
      members: candidate.members.map((m) => ({ ref: m.ref, role: "member" })),
    };
    expect(SynergyCandidate.safeParse(research).success).toBe(false);
    expect(
      SynergyCandidate.safeParse({ ...research, noteIds: ["note_example-combo"] }).error,
    ).toBeUndefined();
    expect(SynergyCandidate.safeParse({ ...candidate, keys: [] }).success).toBe(false);
  });
});

describe("mechanic facets", () => {
  it("only keystone and skill keys name an entity of the matching kind", () => {
    const facet = { relation: "grants", key: "keystone:Example", modifier: 0 };
    expect(
      MechanicFacet.safeParse({ ...facet, entity: { kind: "passiveNode", id: "1" } }).success,
    ).toBe(true);
    expect(MechanicFacet.safeParse({ ...facet, entity: { kind: "gem", id: "1" } }).success).toBe(
      false,
    );
    expect(
      MechanicFacet.safeParse({ ...facet, key: "mod:X", entity: { kind: "passiveNode", id: "1" } })
        .success,
    ).toBe(false);
  });

  it("flag modifiers have no sign", () => {
    const facet = { relation: "effect", key: "mod:X", modifier: 0, pobModType: "FLAG" };
    expect(MechanicFacet.safeParse({ ...facet, polarity: "flag" }).success).toBe(true);
    expect(MechanicFacet.safeParse({ ...facet, polarity: "positive" }).success).toBe(false);
  });
});

describe("synergy measurements", () => {
  const base = {
    candidateId: candidate.id,
    dataReleaseId: RELEASE,
    pobVersion: "0.1.0",
    calcProfile: "mapping",
    objective: "CombinedDPS",
  };
  const calc = (n: number) => ({ calcId: `calc-${String(n)}`, stat: "CombinedDPS" });

  it("a measured verdict carries baseline and variants as calc references only", () => {
    const ok = {
      ...base,
      verdict: "synergy",
      decidedBy: { config: "config/synergy/discovery.json", revision: "1" },
      placements: [
        { ref: providerRef, slot: "Example Slot" },
        { ref: candidate.members[1]?.ref ?? providerRef },
      ],
      baseline: calc(1),
      variants: [
        { members: [providerRef], calc: calc(2) },
        { members: candidate.members.map((m) => m.ref), calc: calc(3) },
      ],
    };
    expect(SynergyMeasurement.safeParse(ok).error).toBeUndefined();
    expect(SynergyMeasurement.safeParse({ ...ok, variants: ok.variants.slice(0, 1) }).success).toBe(
      false,
    );
    // the last variant must hold every placed member, and every number is the objective stat
    expect(
      SynergyMeasurement.safeParse({ ...ok, variants: [ok.variants[0], ok.variants[0]] }).success,
    ).toBe(false);
    expect(
      SynergyMeasurement.safeParse({ ...ok, baseline: { ...ok.baseline, stat: "Life" } }).success,
    ).toBe(false);
    expect(
      SynergyMeasurement.safeParse({ ...ok, placements: [...ok.placements, ok.placements[0]] })
        .success,
    ).toBe(false);
  });

  it("uncalibrated needs a reason, failed an error", () => {
    expect(
      SynergyMeasurement.safeParse({ ...base, verdict: "uncalibrated", reason: "not calculated" })
        .success,
    ).toBe(true);
    expect(SynergyMeasurement.safeParse({ ...base, verdict: "uncalibrated" }).success).toBe(false);
    expect(SynergyMeasurement.safeParse({ ...base, verdict: "failed" }).success).toBe(false);
  });
});

describe("synergy notes and lookup", () => {
  it("a note names at least two entities and a https source", () => {
    const note = {
      id: "note_example-combo",
      dataReleaseId: RELEASE,
      entities: candidate.members.map((m) => m.ref),
      claim: [{ type: "text", text: "Works together." }],
      source: {
        url: "https://example.org/guide",
        title: "Example",
        retrievedAt: "2026-11-28T00:00:00Z",
      },
      status: "valid",
      createdAt: "2026-11-28T00:00:00Z",
    };
    expect(SynergyNote.safeParse(note).error).toBeUndefined();
    expect(SynergyNote.safeParse({ ...note, entities: note.entities.slice(0, 1) }).success).toBe(
      false,
    );
    expect(SynergyNote.safeParse({ ...note, status: "stale" }).success).toBe(false);
    expect(
      SynergyNote.safeParse({ ...note, status: "stale", staleReason: "an entity changed" }).success,
    ).toBe(true);
  });

  it("lookup needs something to look up", () => {
    expect(SynergyLookupInput.safeParse({}).success).toBe(false);
    expect(SynergyLookupInput.parse({ keys: ["mod:ExampleResist"] }).limit).toBe(20);
  });
});
