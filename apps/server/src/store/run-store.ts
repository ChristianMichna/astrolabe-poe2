import { isDeepStrictEqual } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { CalcResult } from "@astrolabe/contracts/calc";
import { PoolBatchSample, RunEvent, RunTelemetryListItem } from "@astrolabe/contracts/events";
import type { TelemetrySample } from "../engine/run-telemetry.js";
import {
  collectCalcIds,
  GuideCommentAnchor,
  type GuideFile,
  type GuideListItem,
} from "@astrolabe/contracts/guide";
import { REVISE_PIPELINE_ID } from "@astrolabe/agents";
import { ForgeError } from "../engine/errors.js";
import { RunRecord } from "../engine/run-record.js";
import type { Logger } from "../logger.js";
import { GuidePatchCheck, PatchCheckOutcome, RemeasureOutcome } from "@astrolabe/contracts";

/** The results of a run when one guide revision was replaced (`results` is JSON text). */
export interface RevisionSnapshot {
  readonly revision: number;
  readonly results: string;
  /** What replaced the revision, shown in the version list. */
  readonly replacedBy: string;
}

/** A player's note on a section of a guide from a file. */
export interface GuideNote {
  readonly noteId: string;
  readonly section: string;
  readonly text: string;
  readonly createdAt: string;
  /** The element the note is pinned to (JSON of `GuideCommentAnchor`); absent: the whole section. */
  readonly anchor?: GuideCommentAnchor;
}

/** The anchor of a stored note; a value that does not match the contract is dropped (section note). */
function parseAnchor(raw: unknown): GuideCommentAnchor | undefined {
  if (typeof raw !== "string") return undefined;
  try {
    const parsed = GuideCommentAnchor.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * SQLite store for runs and their event log (node:sqlite, no native
 * add-on to build for Windows). One JSON row per run; events append-only.
 */
export class RunStore {
  private readonly db: DatabaseSync;
  private insertTelemetry: ReturnType<DatabaseSync["prepare"]> | undefined;

  constructor(
    path: string,
    private readonly logger?: Logger,
  ) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        session_code TEXT,
        record TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS runs_session_code ON runs(session_code);
      -- Results of a run at the moment a guide revision was replaced, so that revision can be put back.
      CREATE TABLE IF NOT EXISTS run_snapshots (
        run_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        results TEXT NOT NULL,
        replaced_by TEXT NOT NULL,
        PRIMARY KEY (run_id, revision)
      );
      CREATE TABLE IF NOT EXISTS calc_results (
        calc_id TEXT PRIMARY KEY,
        result TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS imported_guides (
        guide_id TEXT PRIMARY KEY,
        guide TEXT NOT NULL,
        imported_at TEXT NOT NULL
      );
      -- Local notes on guides that came from a file (no run to work comments off in).
      CREATE TABLE IF NOT EXISTS guide_notes (
        note_id TEXT PRIMARY KEY,
        guide_id TEXT NOT NULL,
        section TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS guide_notes_guide ON guide_notes(guide_id, created_at);
      CREATE TABLE IF NOT EXISTS patch_checks (
        guide_id TEXT NOT NULL,
        to_release_id TEXT NOT NULL,
        outcome TEXT NOT NULL,
        checked_at TEXT NOT NULL,
        PRIMARY KEY (guide_id, to_release_id)
      );
      -- The skill ranking (0.62.0) was removed again; its stored rankings go with it.
      DROP TABLE IF EXISTS skill_rankings;
      CREATE TABLE IF NOT EXISTS events (
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event TEXT NOT NULL,
        PRIMARY KEY (run_id, seq)
      );
      -- Local telemetry samples (apps/server/README.md); NULL run_id = a batch of the shared PoB pool.
      CREATE TABLE IF NOT EXISTS telemetry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        task TEXT,
        ms REAL,
        n INTEGER,
        bad INTEGER,
        chars INTEGER,
        data TEXT
      );
      CREATE INDEX IF NOT EXISTS telemetry_run ON telemetry(run_id, at);
      CREATE INDEX IF NOT EXISTS telemetry_kind_at ON telemetry(kind, at);
    `);
    this.migrate();
  }

  /** Adds columns that newer versions need to a database an older version created. */
  private migrate(): void {
    // F-19 (contracts 0.33.0): the re-measurement after a Path of Building update; NULL = none.
    this.addColumn("patch_checks", "remeasure");
    // Contracts 0.68.0: the element a note is pinned to (JSON); NULL = the whole section.
    this.addColumn("guide_notes", "anchor");
  }

  private addColumn(table: string, column: string): void {
    const has = (): boolean =>
      this.db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .some((c) => c["name"] === column);
    if (has()) return;
    try {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
    } catch (error) {
      // Another process may have added it in the meantime (two starts on one database).
      if (!has()) {
        throw new Error(`Adding the ${column} column to ${table} failed`, { cause: error });
      }
    }
  }

  load(runId: string): RunRecord | undefined {
    const row = this.db.prepare("SELECT record FROM runs WHERE run_id = ?").get(runId);
    return row === undefined ? undefined : parseRow(RunRecord, row["record"], `run ${runId}`);
  }

  /** Runs with a background job marker: they were running a job when the app last stopped. */
  listRunIdsWithJob(): string[] {
    return this.db
      .prepare(
        "SELECT run_id FROM runs WHERE json_extract(record, '$.job') IS NOT NULL ORDER BY updated_at, rowid",
      )
      .all()
      .map((row) => String(row["run_id"]));
  }

  findBySessionCode(code: string): RunRecord | undefined {
    const row = this.db.prepare("SELECT record FROM runs WHERE session_code = ?").get(code);
    return row === undefined ? undefined : parseRow(RunRecord, row["record"], `code ${code}`);
  }

  /**
   * The stored guide (result of stage S11) with this id; when several runs carry the id, the
   * most recently saved one. Undefined if no run has produced it.
   */
  findGuide(guideId: string): unknown {
    const rows = this.db
      .prepare(
        "SELECT record FROM runs WHERE json_extract(record, '$.guideId') = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1",
      )
      .all(guideId);
    const row = rows[0];
    if (row === undefined) return this.findImportedGuide(guideId);
    const record = parseRow(RunRecord, row["record"], `guide ${guideId}`);
    // While a section comment is worked off, the guide stays readable as its last revision.
    return record.results["S11.guide"]?.value ?? record.revisions.at(-1);
  }

  /** The run that made the guide with this id (the most recently saved one); undefined for imported guides. */
  findRunByGuideId(guideId: string): RunRecord | undefined {
    const row = this.db
      .prepare(
        "SELECT record FROM runs WHERE json_extract(record, '$.guideId') = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1",
      )
      .get(guideId);
    return row === undefined ? undefined : parseRow(RunRecord, row["record"], `guide ${guideId}`);
  }

  /**
   * The guide as the file had it (an example or an import), whatever happened to it since: a guide
   * the player had Claude change has a run of its own, the file copy stays as the original.
   */
  findFileGuide(guideId: string): unknown {
    return this.findImportedGuide(guideId);
  }

  /** Whether a run made only to revise a guide from a file holds this guide (not a guide the pipeline wrote). */
  isAdoptedGuide(guideId: string): boolean {
    const row = this.db
      .prepare(
        "SELECT 1 AS found FROM runs WHERE json_extract(record, '$.guideId') = ? AND json_extract(record, '$.pipelineId') = ? LIMIT 1",
      )
      .get(guideId, REVISE_PIPELINE_ID);
    return row !== undefined;
  }

  private findImportedGuide(guideId: string): unknown {
    const row = this.db
      .prepare("SELECT guide FROM imported_guides WHERE guide_id = ?")
      .get(guideId);
    if (row === undefined) return undefined;
    const text = row["guide"];
    if (typeof text !== "string") throw new Error(`Stored imported guide ${guideId} is not text`);
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new Error(`Stored imported guide ${guideId} is not valid JSON`, { cause: error });
    }
  }

  /**
   * Stores a guide file: the results its guide refers to (never replacing a different result
   * stored under the same calcId) and the guide itself. Importing the same guide again replaces the copy; a guide
   * that one of this installation's own runs produced is not overwritten. All or nothing.
   */
  importGuide(file: GuideFile, importedAt: string): void {
    const guideId = file.guide.metadata.guideId;
    // Only the results the guide refers to are stored; the file may carry more.
    const byId = new Map<string, CalcResult>(Object.entries(file.results));
    const results = collectCalcIds(file.guide).flatMap((calcId) => {
      const result = byId.get(calcId);
      return result === undefined ? [] : [result];
    });
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // A run that only revises a file guide does not make it the installation's own.
      if (this.runGuideIds().includes(guideId) && !this.isAdoptedGuide(guideId)) {
        throw new ForgeError(
          "invalid_request",
          `Guide ${guideId} was made by this installation; it is not replaced by an import.`,
        );
      }
      for (const result of results) {
        const existing = this.loadCalcResult(result.calcId);
        if (existing !== undefined && !isDeepStrictEqual(existing, result)) {
          throw new ForgeError(
            "invalid_request",
            `Result ${result.calcId} differs from the one already stored under that id; the file is not imported.`,
          );
        }
      }
      for (const result of results) this.saveCalcResult(result);
      this.db
        .prepare(
          "INSERT OR REPLACE INTO imported_guides (guide_id, guide, imported_at) VALUES (?, ?, ?)",
        )
        .run(guideId, JSON.stringify(file.guide), importedAt);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      if (error instanceof ForgeError) throw error;
      throw new Error(`Guide ${guideId} could not be stored`, { cause: error });
    }
  }

  /** The local notes of a guide from a file, oldest first. */
  listGuideNotes(guideId: string): GuideNote[] {
    return this.db
      .prepare(
        "SELECT note_id, section, text, created_at, anchor FROM guide_notes WHERE guide_id = ? ORDER BY created_at, rowid",
      )
      .all(guideId)
      .map((row) => {
        const anchor = parseAnchor(row["anchor"]);
        return {
          noteId: String(row["note_id"]),
          section: String(row["section"]),
          text: String(row["text"]),
          createdAt: String(row["created_at"]),
          ...(anchor === undefined ? {} : { anchor }),
        };
      });
  }

  addGuideNote(guideId: string, note: GuideNote): void {
    this.db
      .prepare(
        "INSERT INTO guide_notes (note_id, guide_id, section, text, created_at, anchor) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        note.noteId,
        guideId,
        note.section,
        note.text,
        note.createdAt,
        note.anchor === undefined ? null : JSON.stringify(note.anchor),
      );
  }

  /** Removes one note; false if the guide has no such note. */
  deleteGuideNote(guideId: string, noteId: string): boolean {
    const result = this.db
      .prepare("DELETE FROM guide_notes WHERE guide_id = ? AND note_id = ?")
      .run(guideId, noteId);
    return Number(result.changes) > 0;
  }

  /** Ids of all stored guides: guides of runs, newest first, then imported ones, newest first. */
  listGuideIds(): string[] {
    const ids = this.runGuideIds();
    const imported = this.db
      .prepare("SELECT guide_id FROM imported_guides ORDER BY imported_at DESC, rowid DESC")
      .all();
    for (const row of imported) {
      const id = row["guide_id"];
      if (typeof id === "string" && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  /** `run` for a guide a run produced here, `imported` for a stored guide file (same precedence as `listGuideIds`); an unknown id is an error. */
  guideOrigin(guideId: string): GuideListItem["origin"] {
    if (this.runGuideIds().includes(guideId)) {
      return this.isAdoptedGuide(guideId) ? "imported" : "run";
    }
    const imported = this.db
      .prepare("SELECT 1 AS found FROM imported_guides WHERE guide_id = ?")
      .get(guideId);
    if (imported === undefined) throw new Error(`No stored guide ${guideId}`);
    return "imported";
  }

  private runGuideIds(): string[] {
    const rows = this.db
      .prepare(
        `SELECT json_extract(record, '$.guideId') AS guide_id FROM runs
         WHERE json_extract(record, '$.guideId') IS NOT NULL
         ORDER BY updated_at DESC, rowid DESC`,
      )
      .all();
    const ids: string[] = [];
    for (const row of rows) {
      const id = row["guide_id"];
      if (typeof id === "string" && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  /**
   * Keeps the outcome of the newest revalidation of a guide against a release (replaces an older
   * one), with the re-measurement if the Path of Building version changed too.
   */
  savePatchCheck(
    guideId: string,
    toReleaseId: string,
    outcome: PatchCheckOutcome | null | undefined,
    checkedAt: string,
    remeasure?: RemeasureOutcome | null,
  ): void {
    // `undefined` keeps the stored part, `null` stores "none". A missing catalog check is the JSON
    // text `null` (the column predates it and is NOT NULL), a missing re-measurement SQL NULL.
    this.db
      .prepare(
        `INSERT INTO patch_checks (guide_id, to_release_id, outcome, checked_at, remeasure) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(guide_id, to_release_id) DO UPDATE SET
           outcome = CASE WHEN ? THEN patch_checks.outcome ELSE excluded.outcome END,
           remeasure = CASE WHEN ? THEN patch_checks.remeasure ELSE excluded.remeasure END,
           checked_at = excluded.checked_at`,
      )
      .run(
        guideId,
        toReleaseId,
        JSON.stringify(outcome ?? null),
        checkedAt,
        remeasure === undefined || remeasure === null ? null : JSON.stringify(remeasure),
        outcome === undefined ? 1 : 0,
        remeasure === undefined ? 1 : 0,
      );
  }

  /** Deletes the stored check of a guide against a release (e.g. a superseded re-measurement); a missing row is fine. */
  deletePatchCheck(guideId: string, toReleaseId: string): void {
    this.db
      .prepare("DELETE FROM patch_checks WHERE guide_id = ? AND to_release_id = ?")
      .run(guideId, toReleaseId);
  }

  /**
   * Stored revalidation outcomes against one release. A row that does not match the contract
   * (damaged or written by another version) is logged and shown as an `internal` error for that
   * guide, so one bad row neither hides the others nor passes as a verdict. A row whose guide
   * id is not even a guide id cannot belong to any guide: it is logged and left out.
   */
  listPatchChecks(toReleaseId: string): GuidePatchCheck[] {
    const checks: GuidePatchCheck[] = [];
    const rows = this.db
      .prepare(
        "SELECT guide_id, outcome, checked_at, remeasure FROM patch_checks WHERE to_release_id = ? ORDER BY guide_id",
      )
      .all(toReleaseId);
    for (const row of rows) {
      const guideId = GuidePatchCheck.shape.guideId.safeParse(row["guide_id"]);
      if (!guideId.success) {
        this.logger?.error("a stored guide check has no valid guide id and is left out", {
          error: guideId.error,
          toReleaseId,
        });
        continue;
      }
      let raw: unknown;
      let problem: unknown;
      try {
        raw = JSON.parse(String(row["outcome"]));
      } catch (error) {
        problem = error;
      }
      const remeasure = this.parseRemeasure(row["remeasure"], guideId.data, toReleaseId);
      const withRemeasure = remeasure === undefined ? {} : { remeasure };
      // `null`: no catalog check (same release, only the PoB version changed), valid only with a re-measurement.
      const noCatalogCheck = problem === undefined && raw === null && remeasure !== undefined;
      const outcome = noCatalogCheck
        ? ({ success: true, data: undefined } as const)
        : PatchCheckOutcome.safeParse(raw);
      const checkedAt = GuidePatchCheck.shape.checkedAt.safeParse(row["checked_at"]);
      if (outcome.success && checkedAt.success) {
        checks.push({
          guideId: guideId.data,
          ...(outcome.data === undefined ? {} : { outcome: outcome.data }),
          ...withRemeasure,
          checkedAt: checkedAt.data,
        });
        continue;
      }
      this.logger?.error("a stored guide check does not match the contract", {
        error: problem ?? (outcome.success ? checkedAt.error : outcome.error),
        guideId: guideId.data,
        toReleaseId,
      });
      checks.push({
        guideId: guideId.data,
        // The time of the damaged row is unknown if it is the damaged part: the epoch says so.
        checkedAt: checkedAt.success ? checkedAt.data : new Date(0).toISOString(),
        outcome: {
          kind: "error",
          code: "internal",
          message: "The stored check result is damaged. The app log has details.",
        },
        ...withRemeasure,
      });
    }
    return checks;
  }

  /** The stored re-measurement of a check; a damaged one is logged and shown as an `internal` error, never dropped. */
  private parseRemeasure(
    value: unknown,
    guideId: string,
    toReleaseId: string,
  ): RemeasureOutcome | undefined {
    if (value === null || value === undefined) return undefined;
    let raw: unknown;
    let problem: unknown;
    try {
      raw = JSON.parse(String(value));
    } catch (error) {
      problem = error;
    }
    const parsed = RemeasureOutcome.safeParse(raw);
    if (parsed.success) return parsed.data;
    this.logger?.error("a stored re-measurement does not match the contract", {
      error: problem ?? parsed.error,
      guideId,
      toReleaseId,
    });
    return {
      kind: "error",
      code: "internal",
      message: "The stored re-measurement is damaged. The app log has details.",
    };
  }

  /** Saves the run and its new events in one transaction. */
  save(
    record: RunRecord,
    events: readonly RunEvent[],
    snapshots: readonly RevisionSnapshot[] = [],
    keepSnapshots = Number.MAX_SAFE_INTEGER,
  ): void {
    const upsert = this.db.prepare(
      `INSERT INTO runs (run_id, session_code, record, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET session_code = excluded.session_code,
         record = excluded.record, updated_at = excluded.updated_at`,
    );
    const insertEvent = this.db.prepare("INSERT INTO events (run_id, seq, event) VALUES (?, ?, ?)");
    this.db.exec("BEGIN");
    try {
      upsert.run(
        record.runId,
        record.sessionCode?.code ?? null,
        JSON.stringify(record),
        new Date().toISOString(),
      );
      for (const event of events) {
        insertEvent.run(event.runId, event.seq, JSON.stringify(event));
      }
      if (snapshots.length > 0) {
        const insertSnapshot = this.db.prepare(
          "INSERT OR REPLACE INTO run_snapshots (run_id, revision, results, replaced_by) VALUES (?, ?, ?, ?)",
        );
        for (const snapshot of snapshots) {
          insertSnapshot.run(
            record.runId,
            snapshot.revision,
            snapshot.results,
            snapshot.replacedBy,
          );
        }
        // Only the newest revisions keep their results (see `ForgeConfig.restorableRevisions`).
        this.db
          .prepare(
            `DELETE FROM run_snapshots WHERE run_id = ? AND revision NOT IN
             (SELECT revision FROM run_snapshots WHERE run_id = ? ORDER BY revision DESC LIMIT ?)`,
          )
          .run(record.runId, record.runId, keepSnapshots);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      let rollbackNote = "";
      try {
        this.db.exec("ROLLBACK");
      } catch (rollbackError) {
        rollbackNote = `; rollback failed too: ${String(rollbackError)}`;
      }
      throw new Error(`Saving run ${record.runId} failed${rollbackNote}`, { cause: error });
    }
  }

  /** What replaced each kept revision of a run, by revision (the results themselves stay in the table). */
  listSnapshots(runId: string): Map<number, string> {
    const rows = this.db
      .prepare("SELECT revision, replaced_by FROM run_snapshots WHERE run_id = ?")
      .all(runId);
    return new Map(rows.map((row) => [Number(row["revision"]), String(row["replaced_by"])]));
  }

  /** The run results kept for a revision, parsed from the stored text; undefined if none were kept. */
  loadSnapshotResults(runId: string, revision: number): RunRecord["results"] | undefined {
    const row = this.db
      .prepare("SELECT results FROM run_snapshots WHERE run_id = ? AND revision = ?")
      .get(runId, revision);
    if (row === undefined) return undefined;
    return parseRow(
      RunRecord.shape.results,
      row["results"],
      `snapshot ${String(revision)} of run ${runId}`,
    );
  }

  /** Events with seq greater than `afterSeq` (use -1 for all), in order. */
  eventsAfter(runId: string, afterSeq: number): RunEvent[] {
    return this.db
      .prepare("SELECT event FROM events WHERE run_id = ? AND seq > ? ORDER BY seq")
      .all(runId, afterSeq)
      .map((row) => parseRow(RunEvent, row["event"], `event of run ${runId}`));
  }

  /** Stores telemetry samples in one transaction. */
  addTelemetry(samples: readonly TelemetrySample[]): void {
    if (samples.length === 0) return;
    const insert = (this.insertTelemetry ??= this.db.prepare(
      "INSERT INTO telemetry (run_id, at, kind, task, ms, n, bad, chars, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ));
    this.db.exec("BEGIN");
    try {
      for (const s of samples) {
        if (s.kind === "calc") {
          insert.run(s.runId, s.at, "calc", s.task, s.ms, s.profiles, s.failedProfiles, null, null);
        } else if (s.kind === "traffic") {
          insert.run(s.runId, s.at, s.direction, s.task, null, null, null, s.chars, null);
        } else {
          insert.run(null, s.at, "pool", null, null, null, null, null, JSON.stringify(s.batch));
        }
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw new Error("Telemetry samples could not be stored", { cause: error });
    }
  }

  /** The samples of one run in the order they were recorded. */
  telemetryOf(runId: string): TelemetrySample[] {
    const rows = this.db
      .prepare(
        "SELECT at, kind, task, ms, n, bad, chars FROM telemetry WHERE run_id = ? ORDER BY id",
      )
      .all(runId);
    return rows.map((row): TelemetrySample => {
      const base = { runId, at: String(row["at"]), task: String(row["task"]) };
      const kind = String(row["kind"]);
      if (kind === "calc") {
        return {
          kind: "calc",
          ...base,
          ms: Number(row["ms"]),
          profiles: Number(row["n"]),
          failedProfiles: Number(row["bad"]),
        };
      }
      if (kind === "toClaude" || kind === "fromClaude") {
        return { kind: "traffic", ...base, direction: kind, chars: Number(row["chars"]) };
      }
      throw new Error(`Stored telemetry of run ${runId} has the unknown kind ${kind}`);
    });
  }

  /**
   * Pool batches that finished inside one of the windows, oldest first. A row that no longer fits
   * the contract is skipped and reported, so one damaged row does not take the figures of every
   * run with it.
   */
  poolTelemetryIn(windows: readonly { from: string; to: string }[]): {
    at: string;
    batch: PoolBatchSample;
  }[] {
    const query = this.db.prepare(
      "SELECT id, at, data FROM telemetry WHERE kind = 'pool' AND at >= ? AND at <= ? ORDER BY id",
    );
    const seen = new Set<number>();
    const out: { at: string; batch: PoolBatchSample }[] = [];
    for (const w of windows) {
      for (const row of query.all(w.from, w.to)) {
        const id = Number(row["id"]);
        if (seen.has(id)) continue;
        seen.add(id);
        try {
          out.push({
            at: String(row["at"]),
            batch: PoolBatchSample.parse(JSON.parse(String(row["data"]))),
          });
        } catch (error) {
          this.logger?.warn("a stored pool batch timing is damaged and was skipped", { id, error });
        }
      }
    }
    return out;
  }

  /**
   * The `job.state` events of the other runs that can have had a job running inside [from, to]:
   * runs saved since `from` and runs that still hold a job marker. Grouped by run.
   */
  jobEventsOfOtherRuns(runId: string, from: string): Map<string, RunEvent[]> {
    const rows = this.db
      .prepare(
        `SELECT e.run_id AS run_id, e.event AS event FROM events e JOIN runs r ON r.run_id = e.run_id
         WHERE e.run_id != ? AND json_extract(e.event, '$.type') = 'job.state'
           AND (r.updated_at >= ? OR json_extract(r.record, '$.job') IS NOT NULL)
         ORDER BY e.run_id, e.seq`,
      )
      .all(runId, from);
    const out = new Map<string, RunEvent[]>();
    for (const row of rows) {
      const id = String(row["run_id"]);
      const list = out.get(id) ?? [];
      list.push(parseRow(RunEvent, row["event"], `event of run ${id}`));
      out.set(id, list);
    }
    return out;
  }

  /** Newest runs first. */
  recentRuns(limit: number): RunTelemetryListItem[] {
    return this.db
      .prepare(
        "SELECT run_id, updated_at, json_extract(record, '$.phase') AS phase, json_extract(record, '$.createdAt') AS created_at FROM runs ORDER BY updated_at DESC, rowid DESC LIMIT ?",
      )
      .all(limit)
      .map((row) =>
        RunTelemetryListItem.parse({
          runId: row["run_id"],
          phase: row["phase"],
          createdAt: row["created_at"],
          updatedAt: row["updated_at"],
        }),
      );
  }

  /** Deletes pool batches recorded before `before`; run samples stay as long as their run. */
  pruneTelemetry(before: string): number {
    const result = this.db
      .prepare("DELETE FROM telemetry WHERE kind = 'pool' AND at < ?")
      .run(before);
    return Number(result.changes);
  }

  saveCalcResult(result: CalcResult): void {
    this.db
      .prepare("INSERT OR REPLACE INTO calc_results (calc_id, result) VALUES (?, ?)")
      .run(result.calcId, JSON.stringify(result));
  }

  loadCalcResult(calcId: string): CalcResult | undefined {
    const row = this.db.prepare("SELECT result FROM calc_results WHERE calc_id = ?").get(calcId);
    return row === undefined ? undefined : parseRow(CalcResult, row["result"], `calc ${calcId}`);
  }

  close(): void {
    this.db.close();
  }
}

function parseRow<T extends z.ZodType>(schema: T, value: unknown, what: string): z.infer<T> {
  if (typeof value !== "string") throw new Error(`Stored ${what} is not text`);
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch (error) {
    throw new Error(`Stored ${what} is not valid JSON`, { cause: error });
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Stored ${what} is damaged: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
