import { PoolBatchSample } from "@astrolabe/contracts/events";
import type { TelemetrySample } from "./engine/run-telemetry.js";
import type { Logger } from "./logger.js";

/** Pool batches older than this are deleted when the server starts (samples of runs stay with their run). */
export const POOL_SAMPLE_RETENTION_DAYS = 30;

/** The part of the run store the recorder writes to. */
export interface TelemetryStore {
  addTelemetry(samples: readonly TelemetrySample[]): void;
}

/** Samples are written together at most this often, so a busy search does not wait for the disk on every batch. */
export const TELEMETRY_FLUSH_MS = 1000;

/**
 * Records measurements of runs on this computer. Measuring must never break a run: samples are
 * collected and written together; a sample that cannot be stored is counted in `lost` (the
 * summary shows it) and reported in the log, not thrown and not replaced. A summary reads the
 * store after `flush()`, so it never misses what was recorded just before.
 */
export class TelemetryRecorder {
  /** Samples that could not be stored since the server started. */
  lost = 0;
  private pending: TelemetrySample[] = [];
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly store: TelemetryStore,
    private readonly logger?: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  calc(runId: string, task: string, ms: number, profiles: number, failedProfiles: number): void {
    this.add({
      kind: "calc",
      runId,
      at: this.now().toISOString(),
      task,
      ms,
      profiles,
      failedProfiles,
    });
  }

  traffic(runId: string, task: string, direction: "toClaude" | "fromClaude", chars: number): void {
    this.add({ kind: "traffic", runId, at: this.now().toISOString(), task, direction, chars });
  }

  pool(batch: PoolBatchSample): void {
    this.add({ kind: "pool", at: this.now().toISOString(), batch });
  }

  /** Writes what is waiting. Never throws. */
  flush(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    const batch = this.pending;
    this.pending = [];
    if (batch.length === 0) return;
    try {
      this.store.addTelemetry(batch);
    } catch (error) {
      const before = this.lost;
      this.lost += batch.length;
      // The first loss is worth a line; a full disk would otherwise flood the log.
      if (before === 0 || Math.floor(before / 100) !== Math.floor(this.lost / 100)) {
        this.logger?.warn("telemetry samples lost", { lost: this.lost, error });
      }
    }
  }

  private add(sample: TelemetrySample): void {
    this.pending.push(sample);
    // `unref`: a pending flush must not keep the app from closing.
    this.timer ??= setTimeout(() => this.flush(), TELEMETRY_FLUSH_MS).unref();
  }
}

/**
 * Receives the pool's batch timings before the server (and its store) exist: the pool is started
 * first and reports to the sink, the server binds the recorder when it is up. Batches that arrive
 * earlier are kept (a few) and written on binding.
 */
export class PoolTelemetrySink {
  private recorder: TelemetryRecorder | undefined;
  private early: PoolBatchSample[] = [];
  private static readonly MAX_EARLY = 50;

  constructor(private readonly logger?: Logger) {}

  /** `batch` is the pool's `batch-timed` event; anything of another shape is reported, not stored. */
  record(batch: unknown): void {
    const parsed = PoolBatchSample.safeParse(batch);
    if (!parsed.success) {
      this.logger?.warn("pool batch timing has an unexpected shape", { error: parsed.error });
      return;
    }
    if (this.recorder !== undefined) this.recorder.pool(parsed.data);
    else if (this.early.length < PoolTelemetrySink.MAX_EARLY) this.early.push(parsed.data);
  }

  bind(recorder: TelemetryRecorder): void {
    this.recorder = recorder;
    for (const batch of this.early) recorder.pool(batch);
    this.early = [];
  }
}
