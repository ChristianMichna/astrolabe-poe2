import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CatalogShard, DataRelease } from "@astrolabe/contracts/catalog";
import { DataReleaseId } from "@astrolabe/contracts/common";
import { MemoryCatalog } from "../src/catalog/memory-catalog.js";

/*
 * Fantasy release for the synergy tests: invented entities, mechanic keys and notes (CLAUDE.md:
 * no game knowledge from memory). Only shapes and the app's own rules are tested.
 */
export const SYN_RELEASE = DataReleaseId.parse("poe2-9.8.7+r2");
export const SYN_PREVIOUS = DataReleaseId.parse("poe2-9.8.7+r1");
export const POB = "v9.9.9";

const raw = [
  {
    kind: "uniqueItem",
    entities: [
      {
        id: "FixUniqueA",
        name: "Fixture Unique A",
        baseItemId: "FixBase",
        mods: [
          { stats: [], text: "fixture drawback line" },
          { stats: [], text: "fixture odd line" },
        ],
      },
      {
        id: "FixUniqueB",
        name: "Fixture Unique B",
        baseItemId: "FixBase",
        mods: [{ stats: [], text: "fixture payoff line" }],
      },
    ],
  },
  {
    kind: "passiveNode",
    entities: [
      {
        id: "FixNodeA",
        name: "Fixture Node A",
        kind: "notable",
        stats: [{ text: "fixture node line" }],
        position: { groupId: "g1", orbit: 0, orbitIndex: 0 },
        connections: [],
      },
    ],
  },
  {
    kind: "characterClass",
    entities: [
      {
        id: "FixClassA",
        name: "Fixture Class A",
        baseAttributes: {},
        startNodeId: "FixNodeA",
        ascendancyIds: [],
      },
    ],
  },
];

export const SYN_SHARDS = raw.map((s) =>
  CatalogShard.parse({ schemaVersion: 1, dataReleaseId: SYN_RELEASE, ...s }),
);

export function releaseFacts(
  id: DataReleaseId,
  extra: Partial<Record<"previousReleaseId" | "diffPath", string>> = {},
): DataRelease {
  return DataRelease.parse({
    id,
    gameVersion: "9.8.7",
    pobVersion: POB,
    pipelineRevision: Number(/\+r(\d+)$/.exec(id)?.[1]),
    sourceHashes: {},
    createdAt: "2026-01-01T00:00:00Z",
    ...extra,
  });
}

export function synergyCatalog(): MemoryCatalog {
  return new MemoryCatalog(SYN_RELEASE, SYN_SHARDS, releaseFacts(SYN_RELEASE));
}

export function fixtureIndex(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    dataReleaseId: SYN_RELEASE,
    pobVersion: POB,
    keys: [
      { key: "mod:FixtureResist", usualPolarity: "positive" },
      { key: "condition:FixtureState" },
    ],
    entities: [
      {
        ref: { kind: "uniqueItem", id: "FixUniqueA" },
        lines: [
          {
            line: 0,
            text: "fixture drawback line",
            support: "full",
            facets: [
              {
                modifier: 0,
                relation: "effect",
                key: "mod:FixtureResist",
                polarity: "negative",
                pobModType: "BASE",
              },
            ],
          },
          {
            line: 1,
            text: "fixture odd line",
            support: "none",
            facets: [],
            unparsed: "fixture odd line",
          },
        ],
      },
      {
        ref: { kind: "uniqueItem", id: "FixUniqueB" },
        lines: [
          {
            line: 0,
            text: "fixture payoff line",
            support: "full",
            facets: [{ modifier: 0, relation: "scalesWith", key: "mod:FixtureResist" }],
          },
        ],
      },
      {
        ref: { kind: "passiveNode", id: "FixNodeA" },
        lines: [
          {
            line: 0,
            text: "fixture node line",
            support: "partial",
            facets: [{ modifier: 0, relation: "requires", key: "condition:FixtureState" }],
            unparsed: "rest",
          },
        ],
      },
    ],
  };
}

export interface ReleaseDirOptions {
  /** The index file content; absent = the manifest lists no index. */
  index?: unknown;
  /** Hash written to the manifest instead of the real one. */
  sha256?: string;
  /** Entity count written to the manifest instead of the real one. */
  count?: number;
  path?: string;
}

/** Writes the fixture release (shards, manifest and optionally a mechanics index) to a temp dir. */
export function writeSynergyRelease(options: ReleaseDirOptions = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "astrolabe-synergy-"));
  const shards = raw.map((s) => {
    const text = JSON.stringify({ schemaVersion: 1, dataReleaseId: SYN_RELEASE, ...s });
    const path = `${s.kind}.json`;
    writeFileSync(join(dir, path), text);
    return { kind: s.kind, path, sha256: sha(text), count: s.entities.length };
  });
  const indexes: unknown[] = [];
  if (options.index !== undefined) {
    const text = typeof options.index === "string" ? options.index : JSON.stringify(options.index);
    const path = options.path ?? "mechanics.json";
    if (!path.includes("..")) writeFileSync(join(dir, path), text);
    const entities = (options.index as { entities?: unknown[] }).entities;
    indexes.push({
      kind: "mechanics",
      path,
      sha256: options.sha256 ?? sha(text),
      count: options.count ?? (Array.isArray(entities) ? entities.length : 0),
    });
  }
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({ schemaVersion: 1, release: releaseFacts(SYN_RELEASE), shards, indexes }),
  );
  return dir;
}

function sha(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function note(
  id: string,
  releaseId: DataReleaseId,
  entities: string[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    dataReleaseId: releaseId,
    entities: entities.map((e) => ({ kind: "uniqueItem", id: e })),
    claim: [{ type: "text", text: "Fixture items work together." }],
    source: {
      url: "https://example.org/fixture",
      title: "Fixture source",
      retrievedAt: "2026-11-28T00:00:00Z",
    },
    status: "valid",
    createdAt: "2026-11-28T00:00:00Z",
    ...extra,
  };
}

export function candidate(
  id: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    relation: "exploitsDrawback",
    keys: ["mod:FixtureResist"],
    members: [
      { ref: { kind: "uniqueItem", id: "FixUniqueA" }, role: "provider", lines: [0] },
      { ref: { kind: "uniqueItem", id: "FixUniqueB" }, role: "consumer", lines: [0] },
    ],
    pobSupport: "full",
    confidence: "high",
    origin: "mechanics",
    ...extra,
  };
}
