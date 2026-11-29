import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { DataReleaseId } from "@astrolabe/contracts/common";
import { SynergyMeasurement, SynergyNote } from "@astrolabe/contracts/synergy";

/*
 * Local synergy data (ADR-0008): research notes per data release and the measurements of
 * candidates per run. Lives in the server's SQLite file next to the runs (node:sqlite, its own
 * connection). Rows are parsed on every read so a damaged row fails loudly.
 */
export class SynergyStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};
      CREATE TABLE IF NOT EXISTS synergy_notes (
        data_release_id TEXT NOT NULL,
        note_id TEXT NOT NULL,
        status TEXT NOT NULL,
        note TEXT NOT NULL,
        PRIMARY KEY (data_release_id, note_id)
      );
      CREATE TABLE IF NOT EXISTS synergy_measurements (
        run_id TEXT NOT NULL,
        candidate_id TEXT NOT NULL,
        calc_profile TEXT NOT NULL,
        measurement TEXT NOT NULL,
        PRIMARY KEY (run_id, candidate_id, calc_profile)
      );
    `);
  }

  /** Stores a note under its data release, replacing a note with the same id there. */
  saveNote(note: SynergyNote): void {
    const valid = SynergyNote.parse(note);
    this.db
      .prepare(
        "INSERT INTO synergy_notes (data_release_id, note_id, status, note) VALUES (?, ?, ?, ?) ON CONFLICT (data_release_id, note_id) DO UPDATE SET status = excluded.status, note = excluded.note",
      )
      .run(valid.dataReleaseId, valid.id, valid.status, JSON.stringify(valid));
  }

  /** The notes of one data release, valid and stale, ordered by id. */
  listNotes(releaseId: DataReleaseId): SynergyNote[] {
    return this.db
      .prepare("SELECT note FROM synergy_notes WHERE data_release_id = ? ORDER BY note_id")
      .all(releaseId)
      .map((row) => parseRow(SynergyNote, row["note"], `synergy note of ${releaseId}`));
  }

  /** Data releases that hold at least one note. */
  releaseIdsWithNotes(): DataReleaseId[] {
    return this.db
      .prepare("SELECT DISTINCT data_release_id FROM synergy_notes ORDER BY data_release_id")
      .all()
      .map((row) => DataReleaseId.parse(row["data_release_id"]));
  }

  /**
   * Stores notes carried into a newer release, all or nothing. A note the newer release already
   * has (carried before, or measured again there) is kept as it is.
   */
  insertCarried(notes: readonly SynergyNote[]): number {
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO synergy_notes (data_release_id, note_id, status, note) VALUES (?, ?, ?, ?)",
    );
    let inserted = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const note of notes) {
        const valid = SynergyNote.parse(note);
        const result = insert.run(
          valid.dataReleaseId,
          valid.id,
          valid.status,
          JSON.stringify(valid),
        );
        inserted += Number(result.changes);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "Could not store carried synergy notes, and the rollback failed",
          { cause: rollbackError },
        );
      }
      throw new Error("Could not store carried synergy notes", { cause: error });
    }
    return inserted;
  }

  /** Stores the measurement of a candidate in a run, one per calc profile (the newest wins). */
  saveMeasurement(runId: string, measurement: SynergyMeasurement): void {
    const valid = SynergyMeasurement.parse(measurement);
    this.db
      .prepare(
        "INSERT INTO synergy_measurements (run_id, candidate_id, calc_profile, measurement) VALUES (?, ?, ?, ?) ON CONFLICT (run_id, candidate_id, calc_profile) DO UPDATE SET measurement = excluded.measurement",
      )
      .run(runId, valid.candidateId, valid.calcProfile, JSON.stringify(valid));
  }

  /**
   * Replaces every measurement of a run with these, all or nothing: a new scan of the run's
   * build (S7 redone) leaves no measurement of the old build behind.
   */
  replaceMeasurements(runId: string, measurements: readonly SynergyMeasurement[]): void {
    const valid = measurements.map((m) => SynergyMeasurement.parse(m));
    // A plain insert: two measurements of one candidate and profile are an error, not "last wins".
    const insert = this.db.prepare(
      "INSERT INTO synergy_measurements (run_id, candidate_id, calc_profile, measurement) VALUES (?, ?, ?, ?)",
    );
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM synergy_measurements WHERE run_id = ?").run(runId);
      for (const m of valid) insert.run(runId, m.candidateId, m.calcProfile, JSON.stringify(m));
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `Could not store the synergy measurements of run ${runId}, and the rollback failed`,
          { cause: rollbackError },
        );
      }
      throw new Error(`Could not store the synergy measurements of run ${runId}`, {
        cause: error,
      });
    }
  }

  /** Measurements made in a run, per candidate id (ordered by calc profile). */
  measurementsOf(runId: string): Map<string, SynergyMeasurement[]> {
    const rows = this.db
      .prepare(
        "SELECT candidate_id, measurement FROM synergy_measurements WHERE run_id = ? ORDER BY candidate_id, calc_profile",
      )
      .all(runId);
    const out = new Map<string, SynergyMeasurement[]>();
    for (const row of rows) {
      const id = String(row["candidate_id"]);
      const m = parseRow(SynergyMeasurement, row["measurement"], `synergy measurement of ${runId}`);
      out.set(id, [...(out.get(id) ?? []), m]);
    }
    return out;
  }

  close(): void {
    this.db.close();
  }
}

/** How long a write waits for the runs connection on the same file before failing. */
const BUSY_TIMEOUT_MS = 5000;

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
    throw new Error(`Stored ${what} does not match the contract: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
