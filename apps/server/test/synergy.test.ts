import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DiscoveryConfig, S5_TARGET_KEY, type Pipeline } from "@astrolabe/agents";
import { CatalogDiff, MechanicsIndex } from "@astrolabe/contracts/catalog";
import { DataReleaseId } from "@astrolabe/contracts/common";
import { SynergyMeasurement, SynergyNote } from "@astrolabe/contracts/synergy";
import { CalcFake } from "../src/calc/calc-fake.js";
import { ForgeEngine } from "../src/engine/forge-engine.js";
import { ForgeError } from "../src/engine/errors.js";
import type { RunRecord } from "../src/engine/run-record.js";
import { createMemoryLogger } from "../src/logger.js";
import { createForgeMcpServer } from "../src/mcp/forge-mcp.js";
import type { SynergyCandidateSource } from "../src/ports/synergy.js";
import { RunStore } from "../src/store/run-store.js";
import { carryNote, carryNotesForward } from "../src/synergy/carry-notes.js";
import { loadMechanicsIndex, type MechanicsIndexState } from "../src/synergy/mechanics-index.js";
import { SynergyService } from "../src/synergy/synergy-service.js";
import { SynergyStore } from "../src/synergy/synergy-store.js";
import type { ReleaseForRevalidation } from "../src/tools/revalidate.js";
import { CONFIG, RELEASE, REQUEST, fixtureCatalog } from "./fixtures.js";
import {
  SYN_PREVIOUS,
  SYN_RELEASE,
  candidate,
  fixtureIndex,
  note,
  releaseFacts,
  synergyCatalog,
  writeSynergyRelease,
} from "./synergy-fixtures.js";

const loaded = (): MechanicsIndexState => ({
  status: "loaded",
  index: MechanicsIndex.parse(fixtureIndex()),
  sha256: "0".repeat(64),
});
const missing: MechanicsIndexState = {
  status: "unavailable",
  reason: "missing",
  message: "Data release has no mechanics index",
};

function dbPath(): string {
  return join(mkdtempSync(join(tmpdir(), "astrolabe-syn-db-")), "db.sqlite");
}

describe("loadMechanicsIndex", () => {
  const catalog = synergyCatalog();

  it("loads an index whose hash, schema and catalog references check out", async () => {
    const state = await loadMechanicsIndex(writeSynergyRelease({ index: fixtureIndex() }), catalog);
    expect(state.status).toBe("loaded");
    if (state.status === "loaded") expect(state.index.entities).toHaveLength(3);
  });

  it("accepts the PoB version with or without a leading v, as the calc check does", async () => {
    const state = await loadMechanicsIndex(
      writeSynergyRelease({ index: { ...fixtureIndex(), pobVersion: "9.9.9" } }),
      catalog,
    );
    expect(state.status).toBe("loaded");
  });

  it("reports a release without index as missing, not as an empty index", async () => {
    const state = await loadMechanicsIndex(writeSynergyRelease(), catalog);
    expect(state).toMatchObject({ status: "unavailable", reason: "missing" });
  });

  it.each([
    ["a hash mismatch", { index: fixtureIndex(), sha256: "a".repeat(64) }, /sha256 mismatch/],
    ["invalid JSON", { index: "{nope" }, /not valid JSON/],
    [
      "a schema violation",
      { index: { ...fixtureIndex(), schemaVersion: 99 } },
      /does not match the contract/,
    ],
    [
      "another release",
      { index: { ...fixtureIndex(), dataReleaseId: "poe2-9.8.7+r9" } },
      /belongs to poe2-9.8.7\+r9/,
    ],
    [
      "another PoB version",
      { index: { ...fixtureIndex(), pobVersion: "v0.0.1" } },
      /made with PoB/,
    ],
    ["a wrong entity count", { index: fixtureIndex(), count: 7 }, /the manifest says 7/],
  ])("makes the index unavailable on %s", async (_what, options, message) => {
    const state = await loadMechanicsIndex(writeSynergyRelease(options), catalog);
    expect(state).toMatchObject({ status: "unavailable", reason: "invalid" });
    if (state.status === "unavailable") expect(state.message).toMatch(message);
  });

  it("refuses entities the catalog does not have, also those a facet names (G1)", async () => {
    const changed = structuredClone(fixtureIndex()) as {
      keys: { key: string }[];
      entities: { ref: { id: string }; lines: { facets: Record<string, unknown>[] }[] }[];
    };
    const [first, second] = changed.entities;
    if (first === undefined || second === undefined) throw new Error("fixture");
    first.ref.id = "FixUniqueGone";
    changed.keys.push({ key: "keystone:Fixture Keystone" });
    second.lines[0]?.facets.push({
      modifier: 1,
      relation: "grants",
      key: "keystone:Fixture Keystone",
      entity: { kind: "passiveNode", id: "FixKeystoneGone" },
    });
    const state = await loadMechanicsIndex(writeSynergyRelease({ index: changed }), catalog);
    expect(state.status).toBe("unavailable");
    if (state.status === "unavailable") {
      expect(state.message).toContain(
        "uniqueItem FixUniqueGone (indexed entity) is not in the catalog",
      );
      expect(state.message).toContain(
        "passiveNode FixKeystoneGone (key keystone:Fixture Keystone)",
      );
    }
  });

  it("refuses an index path outside the release directory", async () => {
    const state = await loadMechanicsIndex(
      writeSynergyRelease({ index: fixtureIndex(), path: "../outside.json" }),
      catalog,
    );
    // the manifest contract already refuses such a path; the loader's own check is a second line
    expect(state).toMatchObject({ status: "unavailable", reason: "invalid" });
    if (state.status === "unavailable") expect(state.message).toContain("manifest.json");
  });
});

describe("synergy notes across data releases", () => {
  const R3 = DataReleaseId.parse("poe2-9.8.7+r3");
  const diff = (
    from: DataReleaseId,
    to: DataReleaseId,
    changed: string[],
    removed: string[] = [],
  ) =>
    CatalogDiff.parse({
      schemaVersion: 1,
      from,
      to,
      kinds: {
        uniqueItem: {
          added: [],
          removed,
          changed: changed.map((id) => ({ id, fields: [{ path: "/mods/0/text" }] })),
        },
      },
    });
  const current = (d?: CatalogDiff): ReleaseForRevalidation => ({
    release: releaseFacts(SYN_RELEASE, { previousReleaseId: SYN_PREVIOUS, diffPath: "diff.json" }),
    ...(d === undefined ? {} : { diff: d }),
  });

  it("keeps a note whose entities did not change and marks the others stale", async () => {
    const store = new SynergyStore(dbPath());
    store.saveNote(
      SynergyNote.parse(note("note_untouched", SYN_PREVIOUS, ["FixUniqueA", "FixUniqueB"])),
    );
    store.saveNote(
      SynergyNote.parse(note("note_touched", SYN_PREVIOUS, ["FixUniqueA", "FixUniqueChanged"])),
    );
    const report = await carryNotesForward({
      store,
      catalog: synergyCatalog(),
      current: current(diff(SYN_PREVIOUS, SYN_RELEASE, ["FixUniqueChanged"])),
      loadRelease: () => Promise.reject(new Error("not needed")),
      logger: createMemoryLogger(),
    });
    expect(report).toEqual({ carried: 2, markedStale: 1, gaps: [] });
    const notes = store.listNotes(SYN_RELEASE);
    expect(notes.map((n) => [n.id, n.status])).toEqual([
      ["note_touched", "stale"],
      ["note_untouched", "valid"],
    ]);
    expect(notes[0]?.staleReason).toContain("uniqueItem FixUniqueChanged changed");
    // the earlier release keeps its notes unchanged
    expect(store.listNotes(SYN_PREVIOUS).every((n) => n.status === "valid")).toBe(true);
    // carrying again stores nothing twice
    const again = await carryNotesForward({
      store,
      catalog: synergyCatalog(),
      current: current(diff(SYN_PREVIOUS, SYN_RELEASE, [])),
      loadRelease: () => Promise.reject(new Error("not needed")),
      logger: createMemoryLogger(),
    });
    expect(again.carried).toBe(0);
    store.close();
  });

  it("does not treat a missing diff as unchanged", async () => {
    const store = new SynergyStore(dbPath());
    store.saveNote(SynergyNote.parse(note("note_old", SYN_PREVIOUS, ["FixUniqueA", "FixUniqueB"])));
    const logger = createMemoryLogger();
    const report = await carryNotesForward({
      store,
      catalog: synergyCatalog(),
      current: current(),
      loadRelease: () => Promise.reject(new Error("not needed")),
      logger,
    });
    expect(report.carried).toBe(0);
    expect(report.gaps).toEqual([
      {
        releaseId: SYN_PREVIOUS,
        reason: `release ${SYN_RELEASE} has no diff against ${SYN_PREVIOUS}`,
      },
    ]);
    expect(store.listNotes(SYN_RELEASE)).toEqual([]);
    store.close();
  });

  it("carries notes over a skipped release along the chain of diffs", async () => {
    const R0 = DataReleaseId.parse("poe2-9.8.7+r0");
    const store = new SynergyStore(dbPath());
    store.saveNote(SynergyNote.parse(note("note_chain", R0, ["FixUniqueA", "FixUniqueB"])));
    const previous: ReleaseForRevalidation = {
      release: releaseFacts(SYN_PREVIOUS, { previousReleaseId: R0, diffPath: "diff.json" }),
      diff: diff(R0, SYN_PREVIOUS, ["FixUniqueB"]),
    };
    const loadRelease = vi.fn((id: DataReleaseId) =>
      Promise.resolve(id === SYN_PREVIOUS ? previous : undefined),
    );
    const report = await carryNotesForward({
      store,
      catalog: synergyCatalog(),
      current: current(diff(SYN_PREVIOUS, SYN_RELEASE, [])),
      loadRelease,
      logger: createMemoryLogger(),
    });
    expect(report.carried).toBe(1);
    const [carried] = store.listNotes(SYN_RELEASE);
    // stale since the skipped release, and it stays stale until measured again
    expect(carried?.status).toBe("stale");
    expect(carried?.staleReason).toContain(`In ${SYN_PREVIOUS}`);
    store.close();
  });

  it("reports a gap when a release folder holds another release", async () => {
    const R0 = DataReleaseId.parse("poe2-9.8.7+r0");
    const store = new SynergyStore(dbPath());
    store.saveNote(SynergyNote.parse(note("note_far", R0, ["FixUniqueA", "FixUniqueB"])));
    const wrongFolder: ReleaseForRevalidation = {
      release: releaseFacts(R3, { previousReleaseId: R0, diffPath: "diff.json" }),
      diff: diff(R0, R3, []),
    };
    const report = await carryNotesForward({
      store,
      catalog: synergyCatalog(),
      current: current(diff(SYN_PREVIOUS, SYN_RELEASE, [])),
      loadRelease: () => Promise.resolve(wrongFolder),
      logger: createMemoryLogger(),
    });
    expect(report.carried).toBe(0);
    expect(report.gaps).toEqual([
      { releaseId: R0, reason: `the folder of ${SYN_PREVIOUS} holds release ${R3}` },
    ]);
    expect(store.listNotes(SYN_PREVIOUS)).toEqual([]);
    store.close();
  });

  it("reports a diff that does not connect the releases", async () => {
    const store = new SynergyStore(dbPath());
    store.saveNote(SynergyNote.parse(note("note_old", SYN_PREVIOUS, ["FixUniqueA", "FixUniqueB"])));
    const report = await carryNotesForward({
      store,
      catalog: synergyCatalog(),
      current: current(diff(R3, SYN_RELEASE, [])),
      loadRelease: () => Promise.reject(new Error("not needed")),
      logger: createMemoryLogger(),
    });
    expect(report.carried).toBe(0);
    expect(report.gaps[0]?.reason).toContain(`goes from ${R3}`);
    store.close();
  });

  it("marks a note stale whose entity is gone from the catalog", () => {
    const carried = carryNote(
      SynergyNote.parse(note("note_gone", SYN_PREVIOUS, ["FixUniqueA", "FixUniqueNotThere"])),
      diff(SYN_PREVIOUS, SYN_RELEASE, []),
      synergyCatalog(),
    );
    expect(carried.note).toMatchObject({ status: "stale", dataReleaseId: SYN_RELEASE });
    expect(carried.note.staleReason).toContain("is not in the catalog");
    expect(
      carryNote(
        SynergyNote.parse(note("note_removed", SYN_PREVIOUS, ["FixUniqueA", "FixUniqueB"])),
        diff(SYN_PREVIOUS, R3, [], ["FixUniqueB"]),
      ).note.staleReason,
    ).toContain("FixUniqueB was removed");
  });
});

type Deps = ConstructorParameters<typeof SynergyService>[0];

function service(over: { [K in keyof Deps]?: Deps[K] | undefined } = {}): {
  service: SynergyService;
  store: SynergyStore;
} {
  const store = over.store ?? new SynergyStore(":memory:");
  return {
    store,
    service: new SynergyService({
      catalog: synergyCatalog(),
      index: loaded(),
      store,
      loadRun: () => Promise.reject(new ForgeError("unknown_run", "no run")),
      carry: { carried: 0, markedStale: 0, gaps: [] },
      researchHosts: ["example.org"],
      // undefined values are on purpose: they switch a dependency off
      ...(over as Partial<Deps>),
    }),
  };
}

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const TARGET_STATE = {
  classId: "FixClassA",
  level: 1,
  tree: { allocated: [{ nodeId: "FixNodeA" }], ascendancy: [] },
  skills: [],
  items: [],
};
const runWithTarget = (dataReleaseId: string = SYN_RELEASE): RunRecord =>
  ({
    runId: RUN_ID,
    request: { ...REQUEST, dataReleaseId },
    results: {
      [S5_TARGET_KEY]: {
        type: "target_build",
        by: "server",
        at: "2026-11-28T00:00:00Z",
        value: { candidateKey: "a", state: TARGET_STATE, calcs: {}, rationale: [] },
      },
    },
  }) as unknown as RunRecord;

describe("SynergyService.lookup", () => {
  const source = (
    list: unknown[],
  ): SynergyCandidateSource & { candidates: ReturnType<typeof vi.fn> } => ({
    candidates: vi.fn(() => list as never),
  });

  it("says in the answer that the release has no mechanics index, and still gives notes", async () => {
    const store = new SynergyStore(":memory:");
    store.saveNote(SynergyNote.parse(note("note_kept", SYN_RELEASE, ["FixUniqueA", "FixUniqueB"])));
    const src = source([candidate("syn_0000000000000001")]);
    const { service: s } = service({ index: missing, source: src, store });
    const out = await s.lookup({ refs: [{ kind: "uniqueItem", id: "FixUniqueA" }] });
    expect(out.index).toEqual({
      status: "missing",
      reason: missing.status === "unavailable" ? missing.message : "",
    });
    expect(out.candidates).toEqual([]);
    expect(out.notes.map((n) => n.id)).toEqual(["note_kept"]);
    expect(src.candidates).not.toHaveBeenCalled();
  });

  it("pages with offset and keeps only measured synergies when asked", async () => {
    const store = new SynergyStore(":memory:");
    const ids = [1, 2, 3].map((n) => `syn_000000000000000${n}`);
    store.saveMeasurement(
      RUN_ID,
      SynergyMeasurement.parse({
        candidateId: ids[1],
        dataReleaseId: SYN_RELEASE,
        pobVersion: "v9.9.9",
        calcProfile: "mapping",
        objective: "CombinedDPS",
        verdict: "synergy",
        placements: [
          { ref: { kind: "uniqueItem", id: "FixUniqueA" } },
          { ref: { kind: "uniqueItem", id: "FixUniqueB" } },
        ],
        baseline: { calcId: "calc_base", stat: "CombinedDPS" },
        variants: [
          {
            members: [{ kind: "uniqueItem", id: "FixUniqueA" }],
            calc: { calcId: "calc_a", stat: "CombinedDPS" },
          },
          {
            members: [
              { kind: "uniqueItem", id: "FixUniqueA" },
              { kind: "uniqueItem", id: "FixUniqueB" },
            ],
            calc: { calcId: "calc_ab", stat: "CombinedDPS" },
          },
        ],
        decidedBy: { config: "config/synergy/fixture.json", revision: "fixture-1" },
      }),
    );
    const { service: s } = service({
      store,
      source: source(ids.map((id) => candidate(id))),
      loadRun: () => Promise.resolve(runWithTarget()),
    });
    const page = await s.lookup({ runId: RUN_ID, limit: 1, offset: 1 });
    expect(page.candidates.map((c) => c.candidate.id)).toEqual([ids[1]]);
    expect(page.nextOffset).toBe(2);
    const last = await s.lookup({ runId: RUN_ID, limit: 1, offset: 2 });
    expect(last.nextOffset).toBeUndefined();
    const measured = await s.lookup({ runId: RUN_ID, measuredOnly: true });
    expect(measured.candidates.map((c) => c.candidate.id)).toEqual([ids[1]]);
    expect(measured.index).toEqual({ status: "available", pobVersion: "v9.9.9" });
  });

  it("says why when candidate generation is not wired in", async () => {
    const { service: s } = service();
    await expect(s.lookup({ keys: ["mod:FixtureResist"] })).rejects.toMatchObject({
      code: "synergy_unavailable",
    });
    expect(s.status()).toMatchObject({ status: "loaded", candidates: false });
  });

  it("shows notes that could not be carried in the status", () => {
    const gaps = [{ releaseId: SYN_PREVIOUS, reason: "release is not installed" }];
    expect(service({ carry: { carried: 0, markedStale: 0, gaps } }).service.status().notes).toEqual(
      {
        status: "partial",
        gaps,
      },
    );
    expect(service({ carry: { failed: "broken diff" } }).service.status().notes).toEqual({
      status: "failed",
      message: "broken diff",
    });
    expect(service().service.status().notes).toEqual({ status: "complete" });
  });

  it.each([
    [
      "an entity outside the catalog",
      {
        members: [
          { ref: { kind: "uniqueItem", id: "FixUniqueInvented" }, role: "provider", lines: [0] },
          { ref: { kind: "uniqueItem", id: "FixUniqueB" }, role: "consumer", lines: [0] },
        ],
      },
      /FixUniqueInvented is not in the catalog/,
    ],
    [
      "a line the index does not have",
      {
        members: [
          { ref: { kind: "uniqueItem", id: "FixUniqueA" }, role: "provider", lines: [5] },
          { ref: { kind: "uniqueItem", id: "FixUniqueB" }, role: "consumer", lines: [0] },
        ],
      },
      /no indexed line 5/,
    ],
    ["a key outside the index", { keys: ["mod:Invented"] }, /key mod:Invented/],
    ["an unknown note", { noteIds: ["note_invented"] }, /note note_invented is unknown/],
  ])("refuses source candidates with %s (G1)", async (_what, extra, message) => {
    const { service: s } = service({
      source: { candidates: () => [candidate("syn_0000000000000001", extra)] as never },
    });
    await expect(s.lookup({ keys: ["mod:FixtureResist"] })).rejects.toThrow(message);
  });

  it("refuses refs outside the catalog and keys outside the index", async () => {
    const { service: s } = service({ source: source([]) });
    await expect(
      s.lookup({ refs: [{ kind: "uniqueItem", id: "Invented" }] }),
    ).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(s.lookup({ keys: ["mod:Invented"] })).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(s.lookup({})).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("filters, cuts to the limit and says when it cut", async () => {
    const src = source([
      candidate("syn_0000000000000001"),
      candidate("syn_0000000000000002", { pobSupport: "none" }),
      candidate("syn_0000000000000003", { relation: "scales" }),
      candidate("syn_0000000000000004"),
    ]);
    const { service: s } = service({ source: src });
    const out = await s.lookup({
      refs: [{ kind: "uniqueItem", id: "FixUniqueA" }],
      relations: ["exploitsDrawback"],
      includeUncalibrated: false,
      limit: 1,
    });
    expect(out.candidates.map((c) => c.candidate.id)).toEqual(["syn_0000000000000001"]);
    expect(out.nextOffset).toBe(1);
    expect(out.dataReleaseId).toBe(SYN_RELEASE);
    const input = src.candidates.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(input).toMatchObject({
      filter: { includeUncalibrated: false, relations: ["exploitsDrawback"] },
      notes: [],
    });
    expect(input["build"]).toBeUndefined();
  });

  it("fails loudly when the source answers outside the contract", async () => {
    const { service: s } = service({ source: source([{ id: "syn_bad" }]) });
    await expect(s.lookup({ keys: ["mod:FixtureResist"] })).rejects.toThrow(
      /do not match the contract/,
    );
  });

  it("hands the run's target build over and adds the run's measurements and notes", async () => {
    const store = new SynergyStore(":memory:");
    store.saveNote(
      SynergyNote.parse(note("note_about-a", SYN_RELEASE, ["FixUniqueA", "FixUniqueB"])),
    );
    store.saveNote(
      SynergyNote.parse({
        ...note("note_other", SYN_RELEASE, ["FixUniqueB", "FixUniqueC"]),
        entities: [
          { kind: "uniqueItem", id: "FixUniqueB" },
          { kind: "passiveNode", id: "FixNodeA" },
        ],
      }),
    );
    store.saveNote(
      SynergyNote.parse(note("note_named", SYN_RELEASE, ["FixUniqueX", "FixUniqueY"])),
    );
    const measurement = SynergyMeasurement.parse({
      candidateId: "syn_0000000000000001",
      dataReleaseId: SYN_RELEASE,
      pobVersion: "v9.9.9",
      calcProfile: "mapping",
      objective: "CombinedDPS",
      verdict: "uncalibrated",
      reason: "a member line is not calculated",
    });
    store.saveMeasurement(RUN_ID, measurement);
    const src = source([
      candidate("syn_0000000000000001", { noteIds: ["note_named"] }),
      candidate("syn_0000000000000002"),
    ]);
    const { service: s } = service({
      store,
      source: src,
      loadRun: () => Promise.resolve(runWithTarget()),
    });
    const out = await s.lookup({ runId: RUN_ID });
    expect(out.candidates[0]?.measurements).toEqual([measurement]);
    expect(out.candidates[1]?.measurements).toEqual([]);
    expect(out.nextOffset).toBeUndefined();
    // the build allocates FixNodeA; note_named is named by a shown candidate
    expect(out.notes.map((n) => n.id).sort()).toEqual(["note_named", "note_other"]);
    const input = src.candidates.mock.calls[0]?.[0] as { build?: unknown; notes: unknown[] };
    expect(input.build).toMatchObject({ classId: "FixClassA" });
    expect(input.notes).toHaveLength(3);
  });

  it("refuses a run without target build and a run of another release", async () => {
    const empty = { ...runWithTarget(), results: {} } as unknown as RunRecord;
    const { service: a } = service({ source: source([]), loadRun: () => Promise.resolve(empty) });
    await expect(a.lookup({ runId: RUN_ID })).rejects.toMatchObject({ code: "invalid_request" });
    const { service: b } = service({
      source: source([]),
      loadRun: () => Promise.resolve(runWithTarget("poe2-9.8.7+r9")),
    });
    await expect(b.lookup({ runId: RUN_ID })).rejects.toThrow(/planned on poe2-9.8.7\+r9/);
  });
});

describe("SynergyService.addNote", () => {
  it("stores a checked note and refuses numbers, unknown entities and unknown keys", () => {
    const { service: s, store } = service();
    s.addNote(
      note("note_ok", SYN_RELEASE, ["FixUniqueA", "FixUniqueB"], {
        mechanicKeys: ["mod:FixtureResist"],
      }),
    );
    expect(store.listNotes(SYN_RELEASE).map((n) => n.id)).toEqual(["note_ok"]);
    const bad = note("note_bad", SYN_RELEASE, ["FixUniqueA", "FixUniqueInvented"], {
      claim: [{ type: "text", text: "Gives 30 more." }],
      mechanicKeys: ["mod:Invented"],
    });
    try {
      s.addNote(bad);
      throw new Error("expected a refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(ForgeError);
      const message = (error as Error).message;
      expect(message).toContain("FixUniqueInvented is not in the catalog");
      expect(message).toContain("mod:Invented is not in the index");
      expect(message).toContain("numbers come from the engine");
    }
    expect(() => s.addNote(note("note_old", SYN_PREVIOUS, ["FixUniqueA", "FixUniqueB"]))).toThrow(
      /loaded release/,
    );
    const odd = note("note_odd", SYN_RELEASE, ["FixUniqueA", "FixUniqueB"], {
      claim: [
        { type: "calc", ref: { calcId: "calc_x", stat: "Life" } },
        { type: "entity", ref: { kind: "uniqueItem", id: "FixUniqueGone" } },
      ],
      source: {
        url: "https://elsewhere.test/page",
        title: "Elsewhere",
        retrievedAt: "2026-11-28T00:00:00Z",
      },
    });
    expect(() => s.addNote(odd)).toThrow(/calc reference[\s\S]*FixUniqueGone[\s\S]*host/);
    const { service: noHosts } = service({ researchHosts: undefined });
    expect(() =>
      noHosts.addNote(note("note_nohost", SYN_RELEASE, ["FixUniqueA", "FixUniqueB"])),
    ).toThrow(/no research host allowlist/);
  });
});

describe("synergy_lookup MCP tool", () => {
  async function connect(synergy?: SynergyService) {
    const catalog = synergyCatalog();
    const calc = new CalcFake({ dataReleaseId: SYN_RELEASE });
    const server = createForgeMcpServer({
      engine: new ForgeEngine({
        store: new RunStore(":memory:"),
        catalog,
        calc,
        config: CONFIG,
        pipelines: [],
        calcProfiles: ["default"],
      }),
      catalog,
      calc,
      calcProfiles: ["default"],
      waitLongPollSeconds: 0,
      logger: createMemoryLogger(),
      ...(synergy === undefined ? {} : { synergy }),
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  }

  it("answers a release without index with that state, never a bare empty list", async () => {
    const client = await connect(service({ index: missing }).service);
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("synergy_lookup");
    const result = await client.callTool({
      name: "synergy_lookup",
      arguments: { keys: ["mod:FixtureResist"] },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      index: { status: "missing" },
      candidates: [],
    });
  });

  it("answers an error when the index exists but candidates cannot be generated", async () => {
    const client = await connect(service().service);
    const result = await client.callTool({
      name: "synergy_lookup",
      arguments: { keys: ["mod:FixtureResist"] },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("synergy_unavailable");
  });

  it("returns candidates as structured content", async () => {
    const client = await connect(
      service({ source: { candidates: () => [candidate("syn_0000000000000001")] as never } })
        .service,
    );
    const result = await client.callTool({
      name: "synergy_lookup",
      arguments: { keys: ["mod:FixtureResist"] },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      dataReleaseId: SYN_RELEASE,
      index: { status: "available" },
      candidates: [{ candidate: { id: "syn_0000000000000001" }, measurements: [] }],
    });
  });

  it("does not exist without a synergy service", async () => {
    const client = await connect();
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("synergy_lookup");
  });
});

describe("server start with synergies", () => {
  // Imports the whole server cold and starts it twice; on busy CI runners (Turborepo runs the
  // packages side by side) that took just over the default 5 s (main 468df04, #367 on Windows).
  const START_TWICE_MS = 30_000;
  it(
    "shows the index state in /api/health and starts without an index",
    async () => {
      const { startServer } = await import("../src/start.js");
      const { options } = await import("./start-options.js");
      const base = options();
      const withIndex = { ...base, catalogDir: writeSynergyRelease({ index: fixtureIndex() }) };
      for (const [opts, expected] of [
        [
          { ...base, calc: "fake" as const },
          {
            status: "unavailable",
            reason: "missing",
            candidates: false,
            notes: { status: "complete" },
          },
        ],
        [
          { ...withIndex, databasePath: dbPath(), calc: "fake" as const },
          { status: "loaded", entities: 3, keys: 2, candidates: false },
        ],
      ] as const) {
        const started = await startServer(opts);
        try {
          const response = await started.app.inject({
            method: "GET",
            url: "/api/health",
            headers: { host: new URL(started.url).host },
          });
          expect(response.json<Record<string, unknown>>()["synergy"]).toMatchObject(expected);
        } finally {
          await started.app.close();
        }
      }
    },
    START_TWICE_MS,
  );
});

describe("candidate generation from packages/synergy", () => {
  const configPath = join(import.meta.dirname, "../../../config/synergy/candidates.json");

  async function freePort(): Promise<number> {
    const { createServer } = await import("node:net");
    return new Promise((resolve, reject) => {
      const srv = createServer();
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const address = srv.address();
        srv.close(() =>
          typeof address === "object" && address !== null
            ? resolve(address.port)
            : reject(new Error("no port")),
        );
      });
    });
  }

  /** Starts the server on the fixture release with a synergy config and an MCP client on it. */
  async function startWithConfig(synergyConfigPath: string, index = fixtureIndex()) {
    const { startServer } = await import("../src/start.js");
    const { options } = await import("./start-options.js");
    const { StreamableHTTPClientTransport } =
      await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
    const { readFileSync } = await import("node:fs");
    const opts = {
      ...options(),
      port: await freePort(),
      catalogDir: writeSynergyRelease({ index }),
      calc: "fake" as const,
      synergyConfigPath,
    };
    const started = await startServer(opts);
    const token = readFileSync(opts.tokenFile, "utf8").trim();
    const client = new Client({ name: "test", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${started.url}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    return {
      started,
      client,
      close: async () => {
        await client.close();
        await started.app.close();
      },
    };
  }

  it("starts with the synergy config and answers lookups with the real source", async () => {
    const { started, client, close } = await startWithConfig(configPath);
    try {
      const response = await started.app.inject({
        method: "GET",
        url: "/api/health",
        headers: { host: new URL(started.url).host },
      });
      expect(response.json<Record<string, unknown>>()["synergy"]).toMatchObject({
        status: "loaded",
        candidates: true,
      });
      const result = await client.callTool({
        name: "synergy_lookup",
        arguments: { refs: [{ kind: "uniqueItem", id: "FixUniqueA" }] },
      });
      expect(result.isError).not.toBe(true);
      const out = result.structuredContent as {
        candidates: { candidate: { members: { ref: { id: string } }[] } }[];
      };
      expect(out.candidates.length).toBeGreaterThan(0);
      for (const { candidate } of out.candidates) {
        expect(candidate.members.map((m) => m.ref.id)).toContain("FixUniqueA");
      }
    } finally {
      await close();
    }
  });

  it("answers a filter over the configured limit with invalid_request", async () => {
    const { readFileSync, writeFileSync } = await import("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "astrolabe-synergy-config-"));
    const tight = join(dir, "candidates.json");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    writeFileSync(tight, JSON.stringify({ ...config, maxCandidates: 1 }));
    // A second consumer of the key, so the filter matches more than one candidate.
    const index = fixtureIndex() as { entities: { lines: { facets: unknown[] }[] }[] };
    index.entities[2]?.lines[0]?.facets.push({
      modifier: 0,
      relation: "scalesWith",
      key: "mod:FixtureResist",
    });
    const { client, close } = await startWithConfig(tight, index);
    try {
      const result = await client.callTool({
        name: "synergy_lookup",
        arguments: { keys: ["mod:FixtureResist"], includeUncalibrated: true },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toMatch(/invalid_request.*narrow the filter/);
    } finally {
      await close();
    }
  });

  it("fails the start with the cause when the config is missing, broken or invalid", async () => {
    const { startServer } = await import("../src/start.js");
    const { options } = await import("./start-options.js");
    const { existsSync, writeFileSync } = await import("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "astrolabe-synergy-config-"));
    const broken = join(dir, "broken.json");
    writeFileSync(broken, "{ not json");
    const invalid = join(dir, "invalid.json");
    writeFileSync(invalid, JSON.stringify({ version: "synergy-candidates-1" }));
    for (const [path, message] of [
      [join(dir, "missing.json"), /Cannot read synergy config/],
      [broken, /Cannot read synergy config/],
      [invalid, /Invalid synergy config/],
    ] as const) {
      const opts = { ...options(), calc: "fake" as const, synergyConfigPath: path };
      const error: unknown = await startServer(opts).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(message);
      expect((error as Error).cause).toBeDefined();
      // Checked before anything is written: no database, no carried notes.
      expect(existsSync(opts.databasePath)).toBe(false);
    }
  });

  it("turns too many matches into a request the caller can narrow", async () => {
    const { limitAsRequestError } = await import("../src/start.js");
    const { SynergyLimitError } = await import("@astrolabe/synergy");
    const source = limitAsRequestError({
      candidates: () => {
        throw new SynergyLimitError("more than a few synergy candidates match");
      },
    });
    const { service: s } = service({ source });
    await expect(s.lookup({ keys: ["mod:FixtureResist"] })).rejects.toMatchObject({
      code: "invalid_request",
    });
  });

  it("refuses both a source and a config", async () => {
    const { startServer } = await import("../src/start.js");
    const { options } = await import("./start-options.js");
    await expect(
      startServer({
        ...options(),
        calc: "fake",
        synergySource: { candidates: () => [] },
        synergyConfigPath: "config/synergy/candidates.json",
      }),
    ).rejects.toThrow(/not both/);
  });
});

describe("real candidate source against the fixture index", () => {
  it("passes the contract and G1 checks at the port", async () => {
    const { createSynergyCandidateSource, parseSynergyConfig } = await import("@astrolabe/synergy");
    const { readFileSync } = await import("node:fs");
    const config = parseSynergyConfig(
      JSON.parse(
        readFileSync(join(import.meta.dirname, "../../../config/synergy/candidates.json"), "utf8"),
      ),
    );
    const { service: s } = service({ source: createSynergyCandidateSource(config) });
    const out = await s.lookup({ refs: [{ kind: "uniqueItem", id: "FixUniqueA" }] });
    expect(out.index.status).toBe("available");
    expect(out.candidates.length).toBeGreaterThan(0);
    for (const { candidate } of out.candidates) {
      expect(candidate.members.map((m) => m.ref.id)).toContain("FixUniqueA");
    }
  });
});

describe("S7 synergy scan port", () => {
  const measurement = (candidateId: string) =>
    SynergyMeasurement.parse({
      candidateId,
      dataReleaseId: SYN_RELEASE,
      pobVersion: "v9.9.9",
      calcProfile: "mapping",
      objective: "CombinedDPS",
      verdict: "uncalibrated",
      reason: "a member line is not calculated",
    });
  const discovery = {
    config: DiscoveryConfig.parse({
      revision: "1",
      objectives: [{ profile: "mapping", stat: "CombinedDPS" }],
      minShare: 0.02,
      maxCandidates: 25,
      concurrency: 2,
    }),
    configPath: "config/synergy/discovery.json",
  };

  it("replaces the measurements of a run, leaving other runs alone", async () => {
    const { synergyPortOf } = await import("../src/start.js");
    const { service: s, store } = service();
    const other = "22222222-2222-4222-8222-222222222222";
    store.saveMeasurement(other, measurement("syn_0000000000000009"));
    const port = synergyPortOf(discovery, s, store);
    await port.record(RUN_ID, [measurement("syn_0000000000000001")]);
    await port.record(RUN_ID, [measurement("syn_0000000000000002")]);
    expect([...store.measurementsOf(RUN_ID).keys()]).toEqual(["syn_0000000000000002"]);
    expect([...store.measurementsOf(other).keys()]).toEqual(["syn_0000000000000009"]);
    await port.record(RUN_ID, []);
    expect(store.measurementsOf(RUN_ID).size).toBe(0);
  });

  it("keeps the old measurements when a new one breaks the contract", () => {
    const store = new SynergyStore(":memory:");
    store.replaceMeasurements(RUN_ID, [measurement("syn_0000000000000001")]);
    expect(() =>
      store.replaceMeasurements(RUN_ID, [{ candidateId: "bad" } as unknown as SynergyMeasurement]),
    ).toThrow();
    expect([...store.measurementsOf(RUN_ID).keys()]).toEqual(["syn_0000000000000001"]);
  });

  it("rolls back when writing fails inside the transaction, with the cause", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const path = dbPath();
    const store = new SynergyStore(path);
    store.replaceMeasurements(RUN_ID, [measurement("syn_0000000000000001")]);
    const other = new DatabaseSync(path);
    other.exec(
      "CREATE TRIGGER fail_insert BEFORE INSERT ON synergy_measurements WHEN NEW.candidate_id = 'syn_00000000000000ff' BEGIN SELECT RAISE(ABORT, 'boom'); END;",
    );
    other.close();
    let error: unknown;
    try {
      store.replaceMeasurements(RUN_ID, [
        measurement("syn_0000000000000002"),
        measurement("syn_00000000000000ff"),
      ]);
    } catch (e) {
      error = e;
    }
    expect((error as Error).message).toMatch(/Could not store the synergy measurements/);
    expect((error as Error).cause).toBeDefined();
    expect([...store.measurementsOf(RUN_ID).keys()]).toEqual(["syn_0000000000000001"]);
    store.close();
  });

  it("refuses two measurements of one candidate and profile instead of keeping the last", () => {
    const store = new SynergyStore(":memory:");
    expect(() =>
      store.replaceMeasurements(RUN_ID, [
        measurement("syn_0000000000000001"),
        measurement("syn_0000000000000001"),
      ]),
    ).toThrow(/Could not store/);
    expect(store.measurementsOf(RUN_ID).size).toBe(0);
  });

  it("drops hints PoB cannot measure even when the source returns them", () => {
    const src: SynergyCandidateSource = {
      candidates: () =>
        [
          candidate("syn_0000000000000001"),
          candidate("syn_0000000000000002", { pobSupport: "none" }),
        ] as never,
    };
    const out = service({ source: src }).service.candidatesFor(TARGET_STATE as never);
    expect(out.status === "ok" && out.candidates.map((c) => c.id)).toEqual([
      "syn_0000000000000001",
    ]);
  });

  it("explains too many candidates for the build without lookup advice", async () => {
    const { limitAsRequestError } = await import("../src/start.js");
    const { SynergyLimitError } = await import("@astrolabe/synergy");
    const src = limitAsRequestError({
      candidates: () => {
        throw new SynergyLimitError("too many");
      },
    });
    expect(() => service({ source: src }).service.candidatesFor(TARGET_STATE as never)).toThrow(
      /more synergy candidates than the candidate search allows/,
    );
  });

  it("names the config under config/synergy, never by the install path", async () => {
    const { discoveryConfigName } = await import("../src/start.js");
    expect(
      discoveryConfigName("C:/Users/someone/AppData/Astrolabe/config/synergy/discovery.json"),
    ).toBe("config/synergy/discovery.json");
    expect(() => discoveryConfigName(`${"x".repeat(300)}.json`)).toThrow(/longer than/);
  });

  it("hands the port to every pipeline step of the engine", async () => {
    const { synergyPortOf } = await import("../src/start.js");
    const { service: s, store } = service();
    const port = synergyPortOf(discovery, s, store);
    const seen: unknown[] = [];
    const probe: Pipeline = {
      id: "probe",
      plan: (ctx) =>
        ctx.result("S7.probe") === undefined
          ? {
              kind: "server",
              key: "S7.probe",
              type: "S7.probe",
              run: (c) => {
                seen.push(c.synergy);
                return Promise.resolve(true);
              },
            }
          : { kind: "done" },
    };
    const runs = new RunStore(":memory:");
    const engine = new ForgeEngine({
      store: runs,
      catalog: fixtureCatalog(),
      calc: new CalcFake({ dataReleaseId: RELEASE }),
      config: CONFIG,
      pipelines: [probe],
      calcProfiles: ["mapping"],
      synergy: port,
    });
    const { sessionCode } = await engine.createRun(REQUEST, "probe");
    await engine.attach(sessionCode);
    expect(seen).toEqual([port]);
  });

  it("gives candidates involving the build, without hints PoB cannot measure", async () => {
    const src: SynergyCandidateSource & { candidates: ReturnType<typeof vi.fn> } = {
      candidates: vi.fn(() => [candidate("syn_0000000000000001")] as never),
    };
    const { service: s } = service({ source: src });
    const out = s.candidatesFor(TARGET_STATE as never);
    expect(out).toMatchObject({ status: "ok", candidates: [{ id: "syn_0000000000000001" }] });
    const input = src.candidates.mock.calls[0]?.[0] as {
      build: unknown;
      filter: { includeUncalibrated: boolean; refs: { kind: string; id: string }[] };
    };
    expect(input.build).toMatchObject({ classId: "FixClassA" });
    expect(input.filter.includeUncalibrated).toBe(false);
    expect(input.filter.refs).toEqual(
      expect.arrayContaining([
        { kind: "characterClass", id: "FixClassA" },
        { kind: "passiveNode", id: "FixNodeA" },
      ]),
    );
  });

  it("says why there are no candidates without an index or a source", async () => {
    const src: SynergyCandidateSource = { candidates: () => [] };
    expect(
      service({ index: missing, source: src }).service.candidatesFor(TARGET_STATE as never),
    ).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/mechanics index/) });
    expect(service().service.candidatesFor(TARGET_STATE as never)).toMatchObject({
      status: "unavailable",
      reason: expect.stringMatching(/Candidate generation/),
    });
  });

  it("turns a broken source into a rejection of the port", async () => {
    const { synergyPortOf } = await import("../src/start.js");
    const { service: s, store } = service({
      source: { candidates: () => [{ id: "syn_bad" }] as never },
    });
    await expect(
      synergyPortOf(discovery, s, store).candidates(TARGET_STATE as never),
    ).rejects.toThrow(/do not match the contract/);
  });

  it("fails the start with the cause when the discovery config is missing or invalid", async () => {
    const { startServer } = await import("../src/start.js");
    const { options } = await import("./start-options.js");
    const { existsSync, writeFileSync } = await import("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "astrolabe-discovery-config-"));
    const invalid = join(dir, "invalid.json");
    writeFileSync(invalid, JSON.stringify({ revision: "1" }));
    for (const [path, message] of [
      [join(dir, "missing.json"), /Cannot read synergy discovery config/],
      [invalid, /Invalid synergy discovery config/],
    ] as const) {
      const opts = { ...options(), calc: "fake" as const, synergyDiscoveryConfigPath: path };
      const error: unknown = await startServer(opts).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect((error as Error).message).toMatch(message);
      expect((error as Error).cause).toBeDefined();
      expect(existsSync(opts.databasePath)).toBe(false);
    }
  });
});
