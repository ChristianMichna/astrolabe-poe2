import { z } from "zod";
import { hostAllowed, S5_TARGET_KEY } from "@astrolabe/agents";
import { TargetBuild, type BuildState } from "@astrolabe/contracts/build";
import type { MechanicsIndex } from "@astrolabe/contracts/catalog";
import type { EntityRef } from "@astrolabe/contracts/common";
import {
  SYNERGY_LOOKUP_MAX_RESULTS,
  SynergyCandidate,
  SynergyLookupInput,
  SynergyLookupOutput,
  SynergyNote,
} from "@astrolabe/contracts/synergy";
import { stateEntities } from "../engine/checks.js";
import { ForgeError } from "../engine/errors.js";
import type { RunRecord } from "../engine/run-record.js";
import type { CatalogPort } from "../ports/catalog.js";
import type { SynergyCandidateSource } from "../ports/synergy.js";
import { indexStatus, type MechanicsIndexState } from "./mechanics-index.js";
import type { SynergyStore } from "./synergy-store.js";
import type { CarryReport } from "./carry-notes.js";

/*
 * synergy.lookup (ADR-0008, F-26): candidates of the loaded release from the candidate source,
 * research notes from the local store and the measurements made in a run. Read-only. Without a
 * usable mechanics index or without a candidate source the tool answers with an error that says
 * why, never with an empty list.
 */

export interface SynergyServiceDeps {
  catalog: CatalogPort;
  index: MechanicsIndexState;
  store: SynergyStore;
  /** Absent until packages/synergy is wired in: lookups then fail with the reason. */
  source?: SynergyCandidateSource;
  /** The run record for a run id; throws `unknown_run` for an unknown id. */
  loadRun: (runId: string) => Promise<RunRecord>;
  /**
   * Outcome of carrying notes of earlier releases over at start: `failed` with the error message
   * when carrying broke off. Shown in the status, so a short note list is never mistaken for all.
   */
  carry: CarryReport | { failed: string };
  /** Hosts a note's source may point to (config/agents/research.json); absent = notes refused. */
  researchHosts?: readonly string[];
}

/** Whether notes of earlier releases reached the loaded release: all, some, or none for an error. */
export type NotesStatus =
  | { status: "complete" }
  | { status: "partial"; gaps: CarryReport["gaps"] }
  | { status: "failed"; message: string };

const refKey = (ref: EntityRef): string => `${ref.kind}\u0000${ref.id}`;

export class SynergyService {
  constructor(private readonly deps: SynergyServiceDeps) {}

  /** What the app shows: whether the index is usable and whether candidates can be generated. */
  status(): ReturnType<typeof indexStatus> & { candidates: boolean; notes: NotesStatus } {
    return {
      ...indexStatus(this.deps.index),
      candidates: this.deps.source !== undefined,
      notes: this.notesStatus(),
    };
  }

  /** The release's mechanics index when it loaded and is usable (alternatives.lookup reads it too). */
  mechanicsIndex(): MechanicsIndex | undefined {
    return this.deps.index.status === "loaded" ? this.deps.index.index : undefined;
  }

  notesStatus(): NotesStatus {
    const { carry } = this.deps;
    if ("failed" in carry) return { status: "failed", message: carry.failed };
    return carry.gaps.length === 0
      ? { status: "complete" }
      : { status: "partial", gaps: carry.gaps };
  }

  /** The answer to synergy.lookup; the input is parsed here too, so any caller gets the checks. */
  async lookup(raw: unknown): Promise<SynergyLookupOutput> {
    const parsed = SynergyLookupInput.safeParse(raw);
    if (!parsed.success) throw new ForgeError("invalid_request", z.prettifyError(parsed.error));
    const input = parsed.data;
    const { catalog, store } = this.deps;
    const index = this.deps.index;
    const unknownRefs = (input.refs ?? []).filter((ref) => catalog.get(ref) === undefined);
    if (unknownRefs.length > 0) {
      throw new ForgeError(
        "invalid_request",
        `Not in the catalog of ${catalog.dataReleaseId}: ${unknownRefs.map((r) => `${r.kind} ${r.id}`).join(", ")}. Use ids from catalog_search.`,
      );
    }
    if (index.status === "loaded") {
      const knownKeys = new Set(index.index.keys.map((k) => k.key));
      const unknownKeys = (input.keys ?? []).filter((k) => !knownKeys.has(k));
      if (unknownKeys.length > 0) {
        throw new ForgeError(
          "invalid_request",
          `Not in the mechanics index of ${catalog.dataReleaseId}: ${unknownKeys.join(", ")}. Use keys from earlier synergy_lookup results.`,
        );
      }
    }
    const source = this.deps.source;
    if (index.status === "loaded" && source === undefined) {
      // With an index but no generator an empty list would read as "nothing found".
      throw new ForgeError(
        "synergy_unavailable",
        "No synergies: candidate generation is not part of this app version yet.",
      );
    }
    const build = input.runId === undefined ? undefined : await this.targetOf(input.runId);
    const notes = store.listNotes(catalog.dataReleaseId);
    // Without an index there are no candidates; the answer says so in `index`, notes still come.
    const all =
      index.status === "loaded" && source !== undefined
        ? this.generate(source, index.index, input, build, notes)
        : [];
    const measured = input.runId === undefined ? undefined : store.measurementsOf(input.runId);
    const relations = input.relations === undefined ? undefined : new Set(input.relations);
    const matching = all.filter(
      (c) =>
        (relations === undefined || relations.has(c.relation)) &&
        (input.includeUncalibrated || c.pobSupport !== "none") &&
        (!input.measuredOnly || (measured?.get(c.id) ?? []).some((m) => m.verdict === "synergy")),
    );
    const end = input.offset + input.limit;
    const shown = matching.slice(input.offset, end);
    return SynergyLookupOutput.parse({
      dataReleaseId: catalog.dataReleaseId,
      index:
        index.status === "loaded"
          ? { status: "available", pobVersion: index.index.pobVersion }
          : { status: "missing", reason: truncate(index.message, MAX_REASON) },
      candidates: shown.map((candidate) => ({
        candidate,
        measurements: measured?.get(candidate.id) ?? [],
      })),
      notes: notesFor(notes, {
        refs: [
          ...(input.refs ?? []),
          ...(build === undefined ? [] : stateEntities(build).map((e) => e.ref)),
        ],
        keys: input.keys ?? [],
        noteIds: shown.flatMap((c) => c.noteIds),
      }),
      ...(matching.length > end ? { nextOffset: end } : {}),
    });
  }

  /**
   * Candidates PoB calculates at least partly that involve something of the build, best first,
   * for the S7 synergy scan; `unavailable` with the reason without an index or a source.
   */
  candidatesFor(
    build: BuildState,
  ): { status: "ok"; candidates: SynergyCandidate[] } | { status: "unavailable"; reason: string } {
    const index = this.deps.index;
    if (index.status !== "loaded") {
      return { status: "unavailable", reason: `No usable mechanics index: ${index.message}` };
    }
    const source = this.deps.source;
    if (source === undefined) {
      return {
        status: "unavailable",
        reason: "Candidate generation is not part of this app version yet.",
      };
    }
    const refs = stateEntities(build).map((e) => e.ref);
    // Only the filter fields reach the source; paging is the scan's maxCandidates.
    const input: SynergyLookupInput = {
      includeUncalibrated: false,
      measuredOnly: false,
      limit: SYNERGY_LOOKUP_MAX_RESULTS,
      offset: 0,
      refs,
    };
    const notes = this.deps.store.listNotes(this.deps.catalog.dataReleaseId);
    let generated: SynergyCandidate[];
    try {
      generated = this.generate(source, index.index, input, build, notes);
    } catch (error) {
      // The lookup's advice (narrow the filter) does not fit a scan that already names the build.
      if (error instanceof ForgeError && error.code === "invalid_request") {
        throw new Error(
          "The build matches more synergy candidates than the candidate search allows (maxCandidates in config/synergy/candidates.json)",
          { cause: error },
        );
      }
      throw error;
    }
    // The source is outside input: the promise of the port is kept here, not trusted.
    return { status: "ok", candidates: generated.filter((c) => c.pobSupport !== "none") };
  }

  /** Candidates from the source, checked against the contract and G1 like any outside input. */
  private generate(
    source: SynergyCandidateSource,
    index: MechanicsIndex,
    input: SynergyLookupInput,
    build: BuildState | undefined,
    notes: readonly SynergyNote[],
  ): SynergyCandidate[] {
    const { catalog } = this.deps;
    const release = catalog.release;
    const generated = source.candidates({
      index,
      catalog,
      filter: {
        includeUncalibrated: input.includeUncalibrated,
        ...(input.refs === undefined ? {} : { refs: input.refs }),
        ...(input.keys === undefined ? {} : { keys: input.keys }),
        ...(input.relations === undefined ? {} : { relations: input.relations }),
      },
      ...(build === undefined ? {} : { build }),
      notes,
      ...(release?.rarities === undefined
        ? {}
        : { rarityIds: release.rarities.rarities.map((r) => r.id) }),
      ...(release?.itemSlots === undefined
        ? {}
        : { slotIds: release.itemSlots.slots.map((s) => s.id) }),
    });
    const checked = z.array(SynergyCandidate).safeParse(generated);
    if (!checked.success) {
      throw new Error(
        `Synergy candidates do not match the contract: ${z.prettifyError(checked.error)}`,
      );
    }
    const wrong = candidateProblems(checked.data, index, catalog, notes);
    if (wrong.length > 0) {
      throw new Error(
        `Synergy candidates refer to things the release does not have: ${wrong.slice(0, MAX_PROBLEMS).join("; ")}${wrong.length > MAX_PROBLEMS ? ` (and ${wrong.length - MAX_PROBLEMS} more)` : ""}`,
      );
    }
    return checked.data;
  }

  /**
   * Stores a research note for the loaded release after the app's checks: every entity exists
   * (G1), every mechanic key is in the index, and the paraphrase carries no number.
   */
  addNote(raw: unknown): SynergyNote {
    const parsed = SynergyNote.safeParse(raw);
    if (!parsed.success) throw new ForgeError("invalid_request", z.prettifyError(parsed.error));
    const note = parsed.data;
    const { catalog } = this.deps;
    const problems: string[] = [];
    if (note.dataReleaseId !== catalog.dataReleaseId) {
      problems.push(
        `the note is for ${note.dataReleaseId}, the loaded release is ${catalog.dataReleaseId}`,
      );
    }
    for (const ref of note.entities) {
      if (catalog.get(ref) === undefined)
        problems.push(`${ref.kind} ${ref.id} is not in the catalog`);
    }
    const index = this.deps.index;
    if (note.mechanicKeys.length > 0) {
      if (index.status !== "loaded") {
        problems.push(`mechanic keys cannot be checked: ${index.message}`);
      } else {
        const known = new Set(index.index.keys.map((k) => k.key));
        for (const key of note.mechanicKeys) {
          if (!known.has(key)) problems.push(`mechanic key ${key} is not in the index`);
        }
      }
    }
    note.claim.forEach((segment, i) => {
      if (segment.type === "text" && /\d/.test(segment.text)) {
        problems.push(`claim segment ${i} has a number; numbers come from the engine`);
      }
      if (segment.type === "calc") {
        problems.push(`claim segment ${i} is a calc reference; a note paraphrases without numbers`);
      }
      if (segment.type === "source") {
        problems.push(`claim segment ${i} cites a guide finding; a note names its own source`);
      }
      if (segment.type === "entity" && catalog.get(segment.ref) === undefined) {
        problems.push(
          `claim segment ${i}: ${segment.ref.kind} ${segment.ref.id} is not in the catalog`,
        );
      }
    });
    const hosts = this.deps.researchHosts;
    if (hosts === undefined) {
      problems.push("no research host allowlist is configured, so no source can be accepted");
    } else if (!hostAllowed(note.source.url, hosts)) {
      problems.push(
        `the host of ${note.source.url} is not allowed; use one of: ${hosts.join(", ")}`,
      );
    }
    if (problems.length > 0) throw new ForgeError("invalid_request", problems.join("; "));
    this.deps.store.saveNote(note);
    return note;
  }

  private async targetOf(runId: string): Promise<BuildState> {
    const run = await this.deps.loadRun(runId);
    if (run.request.dataReleaseId !== this.deps.catalog.dataReleaseId) {
      throw new ForgeError(
        "invalid_request",
        `Run ${runId} was planned on ${run.request.dataReleaseId}, the loaded release is ${this.deps.catalog.dataReleaseId}.`,
      );
    }
    const stored = run.results[S5_TARGET_KEY];
    if (stored === undefined) {
      throw new ForgeError(
        "invalid_request",
        `Run ${runId} has no target build yet; look up synergies by refs or keys until it has one.`,
      );
    }
    const target = TargetBuild.safeParse(stored.value);
    if (!target.success) {
      throw new Error(`Stored target build of run ${runId} does not match the contract`, {
        cause: target.error,
      });
    }
    return target.data.state;
  }
}

/** How many problems an error names; the rest are counted. */
const MAX_PROBLEMS = 5;
/** Longest reason the lookup answer may carry (contract). */
const MAX_REASON = 500;

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * G1 at the port: every member exists in the catalog and in the index with the named lines, every
 * key is in the index, every note id is a note of the release.
 */
function candidateProblems(
  candidates: readonly SynergyCandidate[],
  index: MechanicsIndex,
  catalog: CatalogPort,
  notes: readonly SynergyNote[],
): string[] {
  const lines = new Map(
    index.entities.map((e) => [refKey(e.ref), new Set(e.lines.map((l) => l.line))]),
  );
  const keys = new Set(index.keys.map((k) => k.key));
  const noteIds = new Set(notes.map((n) => n.id));
  const problems: string[] = [];
  for (const c of candidates) {
    for (const m of c.members) {
      const name = `${c.id}: ${m.ref.kind} ${m.ref.id}`;
      if (catalog.get(m.ref) === undefined) problems.push(`${name} is not in the catalog`);
      const known = lines.get(refKey(m.ref));
      // research candidates may name entities outside the index (no lines then)
      if (known === undefined) {
        if (c.origin === "mechanics" || m.lines.length > 0)
          problems.push(`${name} is not in the mechanics index`);
      } else {
        for (const l of m.lines)
          if (!known.has(l)) problems.push(`${name} has no indexed line ${l}`);
      }
    }
    for (const k of c.keys)
      if (!keys.has(k)) problems.push(`${c.id}: key ${k} is not in the index`);
    for (const n of c.noteIds) if (!noteIds.has(n)) problems.push(`${c.id}: note ${n} is unknown`);
  }
  return problems;
}

/** Notes about the given entities or keys, or named by a shown candidate; stale ones included. */
function notesFor(
  notes: readonly SynergyNote[],
  about: { refs: readonly EntityRef[]; keys: readonly string[]; noteIds: readonly string[] },
): SynergyNote[] {
  const refs = new Set(about.refs.map(refKey));
  const keys = new Set(about.keys);
  const ids = new Set(about.noteIds);
  return notes.filter(
    (n) =>
      ids.has(n.id) ||
      n.entities.some((e) => refs.has(refKey(e))) ||
      n.mechanicKeys.some((k) => keys.has(k)),
  );
}
