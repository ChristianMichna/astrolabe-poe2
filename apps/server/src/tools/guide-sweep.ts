import {
  GuideRemeasureErrorCode,
  GuideRevalidateErrorCode,
  samePobVersion,
  type DataReleaseId,
  type GuidePatchCheck,
  type GuidePatchStatusView,
  type PatchCheckOutcome,
  type RemeasureOutcome,
} from "@astrolabe/contracts";
import { z } from "zod";
import { ForgeError } from "../engine/errors.js";
import type { Logger } from "../logger.js";
import { RemeasureStoppedError, type GuideRemeasurePort } from "./guide-remeasure.js";
import type { GuideRevalidatePort } from "./guide-revalidate.js";

export interface GuideSweepDeps {
  listGuideIds: () => string[];
  revalidate: GuideRevalidatePort;
  /** Data release the stored guide was built with; undefined if it cannot be read. */
  builtWith: (guideId: string) => string | undefined;
  /**
   * Stores a check. `outcome` / `remeasure`: a value replaces the stored one, `null` says there
   * is none (same release, or same PoB version), `undefined` keeps what is stored.
   */
  save: (
    guideId: string,
    toReleaseId: string,
    outcome: PatchCheckOutcome | null | undefined,
    checkedAt: string,
    remeasure?: RemeasureOutcome | null,
  ) => void;
  /** Deletes the stored check of a guide against a release; nothing stored is fine. */
  remove: (guideId: string, toReleaseId: string) => void;
  list: (toReleaseId: DataReleaseId) => GuidePatchCheck[];
  /** The data release the server runs with; guides are checked against it. */
  currentReleaseId: DataReleaseId;
  /**
   * Re-measurement after a Path of Building update; absent when the app has no PoB version to
   * measure with (calc-fake, or no engine and no version from the data release).
   */
  remeasure?: {
    /** The version guides should be measured with: the engine's, or the data release's in catalog-only mode. */
    pobVersion: string;
    /** `RemeasureSettings.version` of config/calc/remeasure.json. */
    settingsVersion: string;
    /** `GuideMetadata.pobVersion` and `revision` of the stored guide; undefined if they cannot be read. */
    measuredWith: (guideId: string) => { pobVersion: string; revision: number } | undefined;
    run: GuideRemeasurePort;
  };
  now: () => Date;
  logger: Logger;
}

const GUIDE_ID = z.uuid();

/** What a check needs to do for one guide. */
interface Plan {
  catalog: "run" | "keep" | "none";
  remeasure: "run" | "keep" | "none";
}

/**
 * F-19, automatic: after a new data release is installed, every stored guide
 * built with an older release is revalidated against it. A guide that cannot
 * be checked (missing diff, damaged record) is recorded with the error code,
 * never skipped silently. If the guide was measured with another Path of
 * Building version than the app's, its stored stage numbers are calculated
 * again and compared (`remeasure`), also when the data release is the same.
 */
export class GuideSweeper {
  private current: Promise<void> | undefined;
  private stopped = false;
  private error: string | undefined;

  constructor(private readonly deps: GuideSweepDeps) {}

  view(): GuidePatchStatusView {
    // Results of guides that no longer exist are not shown.
    const existing = new Set(this.deps.listGuideIds());
    return {
      enabled: true,
      releaseId: this.deps.currentReleaseId,
      running: this.current !== undefined,
      ...(this.error === undefined ? {} : { error: this.error }),
      guides: this.deps
        .list(this.deps.currentReleaseId)
        .filter((g) => existing.has(g.guideId))
        .flatMap((g) => this.withoutStale(g)),
    };
  }

  /**
   * A stored re-measurement is bound to the revision it measured: once the newest revision of
   * the guide is measured with the app's PoB version (a rebuild or a comment rework), the old
   * verdict or error no longer applies and is not shown, before the next sweep deletes it. A
   * check that holds nothing else is not shown at all.
   */
  private withoutStale(check: GuidePatchCheck): GuidePatchCheck[] {
    if (check.remeasure === undefined || !this.remeasureSuperseded(check.guideId)) return [check];
    if (check.outcome === undefined) return [];
    return [{ guideId: check.guideId, outcome: check.outcome, checkedAt: check.checkedAt }];
  }

  /**
   * True if the newest revision of the guide was measured with the app's PoB version, so a
   * stored re-measurement (of an older revision) is superseded. False without a remeasure port
   * or when the guide cannot be read: then nothing can be said and what is stored stays.
   */
  private remeasureSuperseded(guideId: string): boolean {
    const r = this.deps.remeasure;
    if (r === undefined) return false;
    const measured = r.measuredWith(guideId);
    return measured !== undefined && samePobVersion(measured.pobVersion, r.pobVersion);
  }

  /**
   * Runs one sweep; a call while one runs does nothing (the running one covers the same
   * guides). Without `force`, a guide's catalog check is not repeated once it has a verdict for
   * this release (a failed one is), and a re-measurement is not repeated for the same PoB
   * version, guide revision and settings version, whatever its result.
   */
  run(options: { force?: boolean } = {}): Promise<void> {
    if (this.current !== undefined) return this.current;
    this.error = undefined;
    const done = this.sweep(options.force === true).finally(() => {
      this.current = undefined;
    });
    this.current = done;
    return done;
  }

  /** Ends a running sweep after the stage it is measuring and waits for it; call before the store closes. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.current;
  }

  private async sweep(force: boolean): Promise<void> {
    try {
      const stored = new Map(
        this.deps.list(this.deps.currentReleaseId).map((g) => [g.guideId, g] as const),
      );
      for (const guideId of this.deps.listGuideIds()) {
        if (this.stopped) return;
        if (!GUIDE_ID.safeParse(guideId).success) {
          // A damaged run record: no guide this app could show or check.
          this.deps.logger.error("a stored run carries a guide id that is not valid", { guideId });
          continue;
        }
        const check = stored.get(guideId);
        const plan = this.plan(guideId, check, force);
        if (plan.catalog === "run" || plan.remeasure === "run") {
          await this.check(guideId, plan);
        } else if (check?.remeasure !== undefined && this.remeasureSuperseded(guideId)) {
          this.clearRemeasure(guideId, plan);
        }
      }
    } catch (error) {
      this.deps.logger.error("guide sweep failed", { error });
      this.error = "The check of the stored guides stopped early. The app log has details.";
    }
  }

  private plan(guideId: string, stored: GuidePatchCheck | undefined, force: boolean): Plan {
    // A guide built with the current release needs no catalog check.
    const catalogNeeded = this.deps.builtWith(guideId) !== this.deps.currentReleaseId;
    const remeasureNeeded = this.needsRemeasure(guideId);
    return {
      catalog: !catalogNeeded
        ? "none"
        : force || stored?.outcome?.kind !== "status"
          ? "run"
          : "keep",
      remeasure: !remeasureNeeded
        ? "none"
        : force || !this.sameAttempt(guideId, stored?.remeasure)
          ? "run"
          : "keep",
    };
  }

  private async check(guideId: string, plan: Plan): Promise<void> {
    const toReleaseId = this.deps.currentReleaseId;
    const checkedAt = this.deps.now().toISOString();
    const outcome =
      plan.catalog === "run"
        ? await this.revalidate(guideId)
        : plan.catalog === "keep"
          ? undefined
          : null;
    const remeasure =
      plan.remeasure === "run"
        ? await this.remeasure(guideId)
        : plan.remeasure === "keep"
          ? undefined
          : null;
    // The store may close while a check runs; its result is dropped then, not written.
    if (this.stopped) return;
    this.deps.save(guideId, toReleaseId, outcome, checkedAt, remeasure);
  }

  /** Deletes a superseded re-measurement; the row goes when it holds no catalog check either. */
  private clearRemeasure(guideId: string, plan: Plan): void {
    const toReleaseId = this.deps.currentReleaseId;
    if (plan.catalog === "keep") {
      this.deps.save(guideId, toReleaseId, undefined, this.deps.now().toISOString(), null);
    } else {
      this.deps.remove(guideId, toReleaseId);
    }
  }

  private async revalidate(guideId: string): Promise<PatchCheckOutcome> {
    try {
      const status = await this.deps.revalidate({
        guideId,
        toReleaseId: this.deps.currentReleaseId,
      });
      return { kind: "status", status };
    } catch (error) {
      const known =
        error instanceof ForgeError ? GuideRevalidateErrorCode.safeParse(error.code) : undefined;
      if (error instanceof ForgeError && known?.success) {
        return { kind: "error", code: known.data, message: error.message };
      }
      this.deps.logger.error("guide revalidation failed", { error, guideId });
      return {
        kind: "error",
        code: "internal",
        message: "The check failed. The app log has details.",
      };
    }
  }

  /** True if the guide was measured with another PoB version than the app's (or that version cannot be read). */
  private needsRemeasure(guideId: string): boolean {
    const r = this.deps.remeasure;
    if (r === undefined) return false;
    const measured = r.measuredWith(guideId);
    return measured === undefined || !samePobVersion(measured.pobVersion, r.pobVersion);
  }

  /**
   * True if the stored re-measurement was attempted with the same PoB version, guide revision
   * and settings version as a new one would be: then it is not repeated, also when it failed
   * (a refresh by the player forces it).
   */
  private sameAttempt(guideId: string, stored: RemeasureOutcome | undefined): boolean {
    const r = this.deps.remeasure;
    if (r === undefined || stored === undefined) return false;
    const attempt =
      stored.kind === "status"
        ? {
            pobVersion: stored.status.toPobVersion,
            revision: stored.status.guideRevision,
            settingsVersion: stored.status.settings.version,
          }
        : {
            pobVersion: stored.pobVersion,
            revision: stored.guideRevision,
            settingsVersion: stored.settingsVersion,
          };
    return (
      attempt.pobVersion !== undefined &&
      samePobVersion(attempt.pobVersion, r.pobVersion) &&
      attempt.settingsVersion === r.settingsVersion &&
      attempt.revision === r.measuredWith(guideId)?.revision
    );
  }

  /** The re-measurement of one guide; undefined (keep what is stored) when the sweep was stopped. */
  private async remeasure(guideId: string): Promise<RemeasureOutcome | undefined> {
    const r = this.deps.remeasure;
    if (r === undefined) throw new Error("remeasure called without a remeasure port");
    const revision = r.measuredWith(guideId)?.revision;
    const attempt = {
      pobVersion: r.pobVersion,
      settingsVersion: r.settingsVersion,
      ...(revision === undefined ? {} : { guideRevision: revision }),
    };
    try {
      return { kind: "status", status: await r.run(guideId, { stopped: () => this.stopped }) };
    } catch (error) {
      if (error instanceof RemeasureStoppedError) return undefined;
      const known =
        error instanceof ForgeError ? GuideRemeasureErrorCode.safeParse(error.code) : undefined;
      if (error instanceof ForgeError && known?.success) {
        this.deps.logger.warn("a guide could not be re-measured", {
          guideId,
          code: known.data,
          pobVersion: r.pobVersion,
          error,
        });
        return { kind: "error", code: known.data, message: error.message, ...attempt };
      }
      this.deps.logger.error("guide re-measurement failed", {
        error,
        guideId,
        pobVersion: r.pobVersion,
      });
      return {
        kind: "error",
        code: "internal",
        message: "The re-measurement failed. The app log has details.",
        ...attempt,
      };
    }
  }
}
