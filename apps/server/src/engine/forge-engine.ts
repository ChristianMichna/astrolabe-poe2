import { randomUUID } from "node:crypto";
import { compactProvenance } from "./task-context.js";
import { z } from "zod";
import type { BuildRequest, CalcOutcome, Finding, RichText } from "@astrolabe/contracts/build";
import type { CalcProfileId, JsonValue } from "@astrolabe/contracts/common";
import type { RunEvent } from "@astrolabe/contracts/events";
import {
  RunId,
  type ForgeStep,
  type ForgeTask,
  type ForgeTools,
  type RunStatus,
  type SessionCode,
  TaskId,
  type UserIntervention,
} from "@astrolabe/contracts/forge";
import type { ForgeConfig } from "../config/forge-config.js";
import {
  commentEffect,
  CUT_KEY_PREFIX,
  VOICE_KEY_PREFIX,
  cutKey,
  voiceKey,
  writtenResult,
  type CraftSimPort,
  type ItemPowerPort,
  type PricePort,
  type ProgressionPort,
  type SkeletonPort,
  type SynergyPort,
  type TargetPort,
  S5_STEER_KEY,
  S5_TREE_KEY,
  isGuideSectionKey,
  REVISE_PIPELINE_ID,
  REVISE_ROUND_KEY,
  ReviseRound,
  revisablePart,
} from "@astrolabe/agents";
import { PublishedGuide } from "@astrolabe/contracts/guide";
import type { CalcPort } from "../ports/calc.js";
import type { CatalogPort } from "../ports/catalog.js";
import type { RunStore, RevisionSnapshot } from "../store/run-store.js";
import { entityFindings, richTextFindings, schemaFindings } from "./checks.js";
import { ForgeError } from "./errors.js";
import type { Logger } from "../logger.js";
import type { TelemetryRecorder } from "../telemetry.js";
import { summarizeJobs, summarizeRunTelemetry } from "./run-telemetry.js";
import { RunTelemetry, type RunTelemetryListItem } from "@astrolabe/contracts/events";
import type { AnyTaskSpec, Pipeline, PipelineContext, PlanStep } from "./pipeline.js";
import type { RunRecord } from "./run-record.js";
import { newSessionCode } from "./session-code.js";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type EventInput = DistributiveOmit<RunEvent, "runId" | "seq" | "at">;
type SubmitOutput = z.infer<(typeof ForgeTools)["forge.submit"]["output"]>;
type AttachOutput = z.infer<(typeof ForgeTools)["forge.attach"]["output"]>;

const ATTACH_WINDOW_MS = 60_000;

/** Stage number of the validation (S10): results from it on are made again after a section changed. */
const VALIDATION_STAGE = 10;

/** Options answering an escalation after a task failed too often. */
export const ESCALATION_RETRY = "Retry the task";
export const ESCALATION_ABORT = "Abort the run";

/** Added to the instructions of a task the gates returned or rejected with findings. */
const RETURNED_INSTRUCTIONS =
  "The validation gates returned this task: the open problems are listed in `findings` (message and path). Redo the answer so that every listed finding is fixed.";
/**
 * Added instead to the instructions of a cut task (S9.cut-*) with findings: a cut cannot fix a
 * finding by writing, only keep what answers it.
 */
const CUT_RETURNED_INSTRUCTIONS =
  "This part was returned by the validation gates, or your last answer failed its checks: the problems are listed in `findings` (message and path). You still may only delete. Keep every passage that answers a returned finding, and answer a check finding by deleting less or differently.";
/** The same for a voice task (S9.voice-*): it may only reword. */
const VOICE_RETURNED_INSTRUCTIONS =
  "This part was returned by the validation gates, or your last answer failed its checks: the problems are listed in `findings` (message and path). You still may only reword. Keep every passage that answers a returned finding, and answer a check finding by rewording differently.";

/** Whether a task key is a round over a written part (S9 cut or voice round). */
const isRoundKey = (key: string): boolean =>
  key.startsWith(CUT_KEY_PREFIX) || key.startsWith(VOICE_KEY_PREFIX);

/** The part a guide task belongs to (`S9.cut-faq`, `S9.voice-faq` and `S9.faq` give `faq`). */
function partOf(key: string): string | undefined {
  for (const prefix of [CUT_KEY_PREFIX, VOICE_KEY_PREFIX, "S9."]) {
    if (key.startsWith(prefix)) return key.slice(prefix.length);
  }
  return undefined;
}

/**
 * Added to the instructions of a task the player commented on (the comment is in `feedback`).
 * The rules of the task stay: ids from the catalog, numbers only as calculation references.
 */
const COMMENT_INSTRUCTIONS =
  "The player commented on this section of the finished guide: see the feedback entries of kind comment. `previous` is the section as it stood. A comment with an `anchor` is pinned to one element of the section (`label` names it, `excerpt` is the text it showed): change that element and keep the rest. Write the section again so that it follows the comment, keep what the comment does not criticise, and do not state numbers the comment asks for: if it needs a measurement, calculate it with the tools and reference the result.";

/** The comment text with the element it is pinned to in front, for tasks that only read text. */
export function commentTextWithAnchor(comment: {
  readonly text: string;
  readonly anchor?: { readonly label: string; readonly excerpt?: string | undefined } | undefined;
}): string {
  const { anchor } = comment;
  if (anchor === undefined) return comment.text;
  const shown = anchor.excerpt === undefined ? "" : ` (shown as: "${anchor.excerpt}")`;
  return `About ${anchor.label}${shown}: ${comment.text}`;
}

export interface ForgeEngineOptions {
  store: RunStore;
  catalog: CatalogPort;
  calc: CalcPort;
  /** Set in catalog-only mode: new runs are refused with this reason (`calc_unavailable`). */
  catalogOnlyReason?: string;
  config: ForgeConfig;
  pipelines: readonly Pipeline[];
  /** Calc profiles whose results may be referenced in text. */
  calcProfiles: readonly CalcProfileId[];
  now?: () => Date;
  /** Skeleton builds for S3; only with the real PoB engine. */
  skeleton?: SkeletonPort;
  /** Endgame tree optimisation for S5; same condition as the skeleton. */
  target?: TargetPort;
  /** Stage ordering for S6; same condition as the skeleton. */
  progression?: ProgressionPort;
  /** Market prices for S7. */
  economy?: PricePort;
  /** Crafting simulation for S8. */
  craft?: CraftSimPort;
  /** Item-power screen for the S7 "what to improve next" list (PoB or calc-fake). */
  itemPower?: ItemPowerPort;
  /** Synergy candidates and measurements for the S7 synergy scan (ADR-0008). */
  synergy?: SynergyPort;
  /** Reports background job failures that could not be stored in the run. */
  logger?: Logger;
  /** Records measurements for the run telemetry; absent = nothing is recorded. */
  telemetry?: TelemetryRecorder;
}

/** How much of a comment the version list quotes as what replaced a version. */
const REPLACED_BY_TEXT_CHARS = 120;

/** Mutable view of one run inside a single locked operation. */
class Tx {
  readonly events: RunEvent[] = [];
  wake = false;
  /** Run after the run was saved (a job must not start before its marker is stored). */
  readonly afterCommit: (() => void)[] = [];
  /** Run when saving failed or the operation threw: undo what only lives in memory. */
  readonly onRollback: (() => void)[] = [];
  /** Results to keep with the run when it is saved: the revision a comment or restore replaces. */
  readonly snapshots: RevisionSnapshot[] = [];

  constructor(
    readonly record: RunRecord,
    private readonly now: () => Date,
  ) {}

  emit(event: EventInput): void {
    const full = {
      ...event,
      runId: this.record.runId,
      seq: this.record.nextSeq,
      at: this.now().toISOString(),
    } as RunEvent;
    this.record.nextSeq += 1;
    this.events.push(full);
  }

  setPhase(phase: RunRecord["phase"]): void {
    if (this.record.phase === phase) return;
    this.record.phase = phase;
    // A finished or failed run has no job; a leftover marker would count as an interruption later.
    if (phase === "done" || phase === "failed") delete this.record.job;
    this.emit({ type: "run.phase", phase });
  }
}

/**
 * The forge loop (ADR-0003): a server-side state machine hands Claude one
 * small task at a time, checks every submission at once (schema, catalog,
 * numbers, engine) and returns concrete findings until the task is green.
 * All state lives in the RunStore, so a run survives app restarts and a new
 * chat can continue it with a fresh session code.
 */
export class ForgeEngine {
  private readonly pipelines: ReadonlyMap<string, Pipeline>;
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly listeners = new Map<string, Set<(event: RunEvent) => void>>();
  private readonly wakers = new Map<string, Set<() => void>>();
  /** Running background job per run (at most one: the pipeline plans one step at a time). */
  private readonly jobs = new Map<string, { key: string; token: symbol }>();
  /** Job time limits that have not fired yet; cleared when the jobs stop. */
  private readonly jobTimers = new Set<NodeJS.Timeout>();
  /** Set by `stopJobs`: the server is closing, so no job starts and no job answer is stored. */
  private stopped = false;
  private readonly now: () => Date;
  /** Times of failed attach calls inside the current window. */
  private attachFailures: number[] = [];

  constructor(private readonly options: ForgeEngineOptions) {
    this.pipelines = new Map(options.pipelines.map((p) => [p.id, p]));
    this.now = options.now ?? (() => new Date());
  }

  get calcEngine(): CalcPort["engine"] {
    return this.options.calc.engine;
  }

  // ---------------------------------------------------------------- frontend

  /** Starts a run for a normalised build request and issues its first session code. */
  async createRun(
    request: BuildRequest,
    pipelineId: string,
  ): Promise<{ runId: RunId; sessionCode: SessionCode; expiresAt: string }> {
    if (this.options.catalogOnlyReason !== undefined) {
      // Catalog-only mode: a run could not measure a single number.
      throw new ForgeError("calc_unavailable", this.options.catalogOnlyReason);
    }
    if (!this.pipelines.has(pipelineId)) {
      throw new ForgeError("invalid_request", `Unknown pipeline ${pipelineId}`);
    }
    if (request.dataReleaseId !== this.options.catalog.dataReleaseId) {
      throw new ForgeError(
        "invalid_request",
        `Request targets data release ${request.dataReleaseId}, the loaded catalog is ${this.options.catalog.dataReleaseId}`,
      );
    }
    const unknown = entityFindings(this.options.catalog, [
      ...(request.mainSkillId === undefined
        ? []
        : [{ path: "/mainSkillId", ref: { kind: "gem" as const, id: request.mainSkillId } }]),
      ...request.exclusions.map((ref, i) => ({ path: `/exclusions/${i}`, ref })),
    ]);
    if (unknown.length > 0) {
      throw new ForgeError(
        "invalid_request",
        unknown.map((f) => `${f.path ?? ""}: ${f.message}`).join("\n"),
      );
    }
    const runId = RunId.parse(randomUUID());
    const code = this.newCode();
    const record: RunRecord = {
      runId,
      pipelineId,
      createdAt: this.now().toISOString(),
      request,
      phase: "planning",
      sessionCode: code,
      results: {},
      current: null,
      interventions: [],
      asks: [],
      taskCounter: 0,
      nextSeq: 0,
      returns: {},
      returned: {},
      accepted: {},
      revisions: [],
      restores: [],
    };
    const tx = new Tx(record, this.now);
    tx.emit({ type: "run.phase", phase: "planning" });
    this.commit(tx);
    return { runId, sessionCode: code.code, expiresAt: code.expiresAt };
  }

  /**
   * Gives a guide that no run of this installation made (an example, an imported file) a run of its
   * own, so comments and edits work on it like on any guide. The run starts finished and holds the
   * guide as the file had it, which stays the first version; the stored file copy is not touched.
   */
  adoptGuide(guide: z.infer<typeof PublishedGuide>): RunRecord {
    const now = this.now().toISOString();
    const record: RunRecord = {
      runId: RunId.parse(randomUUID()),
      pipelineId: REVISE_PIPELINE_ID,
      createdAt: now,
      request: guide.request,
      phase: "done",
      sessionCode: null,
      results: {
        "S11.guide": {
          type: "S11",
          by: "server",
          value: toJson(guide),
          at: now,
        },
      },
      current: null,
      interventions: [],
      asks: [],
      taskCounter: 0,
      nextSeq: 0,
      returns: {},
      returned: {},
      accepted: {},
      guideId: guide.metadata.guideId,
      revisions: [],
      restores: [],
    };
    const tx = new Tx(record, this.now);
    tx.emit({ type: "run.phase", phase: "done" });
    this.commit(tx);
    return record;
  }

  /**
   * Puts the guide of the file back on a guide that was adopted and changed (an example reload):
   * the changed guide stays as a version, comments before it show as undone. Returns false when the
   * guide already is the file's.
   */
  async resetToFileGuide(
    runId: string,
    file: z.infer<typeof PublishedGuide>,
    replacedBy: string,
  ): Promise<boolean> {
    return this.mutate(runId, (tx) => {
      const r = tx.record;
      if (r.pipelineId !== REVISE_PIPELINE_ID) {
        throw new ForgeError(
          "invalid_request",
          "Only a guide that came from a file has a file to go back to.",
        );
      }
      const current = r.results["S11.guide"]?.value ?? r.revisions.at(-1);
      // The revision number counts the versions of this installation, not the file's content.
      const sameAsFile = (value: JsonValue | undefined): boolean => {
        const flat = (g: unknown): string =>
          JSON.stringify({
            ...(g as object),
            metadata: { ...(g as { metadata: object }).metadata, revision: 0 },
          });
        return value !== undefined && flat(value) === flat(file);
      };
      if (r.phase === "done" && sameAsFile(current)) return Promise.resolve(false);
      this.cancelJob(tx);
      if (current !== undefined) {
        r.revisions.push(current);
        tx.snapshots.push({
          revision: r.revisions.length - 1,
          results: JSON.stringify(r.results),
          replacedBy,
        });
      }
      const at = this.now().toISOString();
      r.results = { "S11.guide": { type: "S11", by: "server", value: toJson(file), at } };
      r.current = null;
      for (const ask of r.asks) ask.answer ??= "(withdrawn: guide put back)";
      r.returns = {};
      r.returned = {};
      delete r.error;
      r.restores.push({ at, toRevision: 0 });
      tx.setPhase("done");
      this.stampRevision(r);
      tx.emit({ type: "guide.ready", guideId: file.metadata.guideId });
      return Promise.resolve(true);
    });
  }

  /** New session code for an existing run (e.g. to continue in a new chat). */
  async issueSessionCode(runId: string): Promise<{ sessionCode: SessionCode; expiresAt: string }> {
    return this.mutate(runId, async (tx) => {
      const code = this.newCode();
      tx.record.sessionCode = code;
      return { sessionCode: code.code, expiresAt: code.expiresAt };
    });
  }

  /**
   * Called before the calc pool closes: running jobs become stale, so the failure the closing
   * pool causes is not stored in the run, and no job starts any more (a forge_next that is still
   * in flight must not start one on the closing pool). The runs keep their job marker; the next
   * start of the app resumes the job (`resumeInterruptedJobs`).
   */
  stopJobs(): void {
    this.stopped = true;
    this.jobs.clear();
    for (const timer of this.jobTimers) clearTimeout(timer);
    this.jobTimers.clear();
  }

  /**
   * Called once when the app has started: every run that was running a background job when the
   * app stopped (restart, update, crash) runs it again, without a call from Claude. The job gets
   * the same stored inputs, so the answer is the same as without the interruption. Paused runs
   * wait for the player; a job that was interrupted more often than `jobMaxResumes` fails the
   * run visibly. Safe to call again: a run whose job already runs is skipped.
   * Returns the ids of the runs whose job was started.
   */
  async resumeInterruptedJobs(): Promise<string[]> {
    const resumed: string[] = [];
    if (this.stopped) return resumed;
    for (const runId of this.options.store.listRunIdsWithJob()) {
      try {
        const started = await this.mutate(runId, async (tx) => {
          const r = tx.record;
          if (this.jobs.has(r.runId)) return false;
          if (r.phase === "done" || r.phase === "failed") {
            // A finished run has no job; the marker is a leftover.
            delete r.job;
            return false;
          }
          // Paused or waiting for the player: the marker stays (and its count); the job starts
          // with the next planning once the run goes on (Claude's next forge_next).
          if (r.phase !== "planning" || r.asks.some((a) => a.answer === undefined)) return false;
          await this.advance(tx);
          // The pipeline may want something else by now (new version): the old marker is moot.
          if (!this.jobs.has(r.runId) && !this.stopped) this.cancelJob(tx);
          return this.jobs.has(r.runId);
        });
        if (started) resumed.push(runId);
      } catch (error) {
        this.options.logger?.error("could not resume the background job of a run", {
          runId,
          error,
        });
        await this.failResume(runId, error);
      }
    }
    return resumed;
  }

  /**
   * A run whose job could not be continued after a restart ends visibly instead of staying
   * "calculating" forever; the player can resume it by hand once the cause is gone.
   */
  private async failResume(runId: string, cause: unknown): Promise<void> {
    try {
      await this.mutate(runId, async (tx) => {
        const r = tx.record;
        if (r.phase === "done" || r.phase === "failed") return;
        const label = r.job?.label ?? "The background job";
        if (r.job !== undefined) {
          tx.emit({
            type: "job.state",
            jobKey: r.job.key,
            label: r.job.label,
            state: "failed",
            resumes: r.job.resumes,
          });
        }
        delete r.job;
        r.error = {
          code: "job_failed",
          message: `${label} could not be continued after the restart: ${cause instanceof Error ? cause.message : String(cause)}`,
        };
        r.current = null;
        tx.setPhase("failed");
      });
    } catch (error) {
      // The run itself cannot be stored or read (damaged row): nothing more to do than say so.
      this.options.logger?.error("could not mark a run whose job did not resume", {
        runId,
        error,
      });
    }
  }

  /** Something the user did in the app; goes into the feedback queue of the run. */
  async intervene(runId: string, requested: UserIntervention): Promise<RunStatus> {
    return this.mutate(runId, async (tx) => {
      const r = tx.record;
      this.reviveIfResumable(tx, requested);
      const intervention =
        requested.kind === "comment" ? this.openForComment(tx, requested) : requested;
      this.assertActive(r);
      const ctx = this.context(tx);
      const pipelineError = this.pipelineOf(r).validateIntervention?.(intervention, ctx);
      if (pipelineError !== undefined) throw new ForgeError("invalid_intervention", pipelineError);

      switch (intervention.kind) {
        case "answer": {
          const ask = r.asks.find((a) => a.askId === intervention.askId && a.answer === undefined);
          if (ask === undefined) {
            throw new ForgeError("unknown_ask", `No open question ${intervention.askId}`);
          }
          if (ask.options.length > 0 && !ask.options.includes(intervention.answer)) {
            throw new ForgeError("invalid_intervention", "Answer must be one of the options");
          }
          ask.answer = intervention.answer;
          if (ask.origin === "escalation") this.resolveEscalation(tx, intervention.answer);
          break;
        }
        case "pause":
          tx.setPhase("paused");
          break;
        case "resume":
          if (r.phase === "paused") tx.setPhase("planning");
          break;
        case "redoStage": {
          this.dropFrom(tx, intervention.stage);
          break;
        }
        default:
          break;
      }
      r.interventions.push({ intervention, at: this.now().toISOString(), delivered: false });
      tx.emit({ type: "feedback.queued", intervention });
      tx.wake = true;
      return this.statusOf(r, ctx);
    });
  }

  /**
   * Takes a comment off a run, whatever state it is in. A comment Claude has already applied stays
   * in the guide text (only the comment is dismissed; put an earlier version back to undo the
   * change); one that is still waiting is never handed over, and one already handed to the open
   * task is taken from it. Returns false when the run has no such comment.
   */
  async removeComment(runId: string, commentId: string): Promise<boolean> {
    return this.mutate(runId, (tx) => {
      const r = tx.record;
      const isIt = (i: UserIntervention) => i.kind === "comment" && i.commentId === commentId;
      const before = r.interventions.length;
      r.interventions = r.interventions.filter((e) => !isIt(e.intervention));
      if (r.interventions.length === before) return Promise.resolve(false);
      if (r.current !== null) r.current.feedback = r.current.feedback.filter((i) => !isIt(i));
      return Promise.resolve(true);
    });
  }

  /** Full run state for the frontend. */
  async view(runId: string): Promise<RunRecord> {
    return this.load(runId);
  }

  subscribe(runId: string, listener: (event: RunEvent) => void): () => void {
    const set = this.listeners.get(runId) ?? new Set();
    set.add(listener);
    this.listeners.set(runId, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(runId);
    };
  }

  eventsAfter(runId: string, afterSeq: number): RunEvent[] {
    return this.options.store.eventsAfter(runId, afterSeq);
  }

  // ------------------------------------------------------------ forge tools

  async attach(code: string): Promise<AttachOutput> {
    const nowMs = this.now().getTime();
    this.attachFailures = this.attachFailures.filter((t) => nowMs - t < ATTACH_WINDOW_MS);
    if (this.attachFailures.length >= this.options.config.attachFailuresPerMinute) {
      throw new ForgeError(
        "too_many_attempts",
        "Too many wrong session codes. Wait a minute and use the code shown in the Astrolabe app.",
      );
    }
    const record = this.options.store.findBySessionCode(code);
    if (record?.sessionCode == null) {
      this.attachFailures.push(nowMs);
      throw new ForgeError(
        "unknown_session_code",
        "Unknown session code. Copy the current code from the Astrolabe app.",
      );
    }
    if (Date.parse(record.sessionCode.expiresAt) < this.now().getTime()) {
      throw new ForgeError(
        "session_code_expired",
        "The session code has expired. Ask the user for a new code from the Astrolabe app.",
      );
    }
    const out = await this.mutate(record.runId, async (tx) => {
      const next = await this.advance(tx);
      return { runId: tx.record.runId, status: this.statusOf(tx.record, this.context(tx)), next };
    });
    this.noteDelivered(out.runId, out.next);
    return out;
  }

  /** Next step; blocks up to the configured long-poll time while the run waits for the user. */
  async next(runId: string, signal?: AbortSignal): Promise<ForgeStep> {
    const step = await this.mutate(runId, (tx) => this.advance(tx));
    if (step.kind !== "wait_user" || this.options.config.waitLongPollSeconds === 0) {
      this.noteDelivered(runId, step);
      return step;
    }
    await this.waitForWake(runId, this.options.config.waitLongPollSeconds * 1000, signal);
    const later = await this.mutate(runId, (tx) => this.advance(tx));
    this.noteDelivered(runId, later);
    return later;
  }

  async submit(input: {
    runId: string;
    taskId: string;
    attempt: number;
    payload: JsonValue;
  }): Promise<SubmitOutput> {
    let answeredTask: string | undefined;
    const out = await this.mutate<SubmitOutput>(input.runId, async (tx) => {
      const r = tx.record;
      this.assertActive(r);
      const current = r.current;
      if (current === null) {
        throw new ForgeError("no_open_task", "There is no open task. Call forge_next.");
      }
      if (current.taskId !== input.taskId || current.attempt !== input.attempt) {
        throw new ForgeError(
          "stale_task",
          `Open task is ${current.taskId} attempt ${current.attempt}. Call forge_next for the current task.`,
        );
      }
      if (r.asks.some((a) => a.origin === "escalation" && a.answer === undefined)) {
        throw new ForgeError(
          "stale_task",
          "This task is waiting for the user's decision in the app. Call forge_next.",
        );
      }
      const ctx = this.context(tx);
      const spec = this.specFor(tx, ctx);
      answeredTask = current.type;

      tx.emit({ type: "task.submitted", taskId: current.taskId });
      const { findings, value } = await this.check(spec, input.payload, ctx);
      const errors = findings.filter((f) => f.severity === "error");
      const maxAttempts = this.options.config.maxAttemptsPerTask;

      if (errors.length > 0) {
        tx.emit({
          type: "task.rejected",
          taskId: current.taskId,
          findings: errors,
          attempt: current.attempt,
          maxAttempts,
        });
        // Findings a gate returned the task with (they name their part) stay with the retry, so a
        // rejected attempt does not lose what the redo is for.
        current.findings = [...errors, ...current.findings.filter((f) => f.returnTo !== undefined)];
        if (current.attempt >= maxAttempts) {
          this.openAsk(tx, {
            origin: "escalation",
            taskId: current.taskId,
            question: `Task ${current.type} failed its checks ${maxAttempts} times. Retry it or abort the run?`,
            options: [ESCALATION_RETRY, ESCALATION_ABORT],
          });
        } else {
          current.attempt += 1;
          tx.emit({
            type: "task.started",
            taskId: current.taskId,
            task: current.type,
            attempt: current.attempt,
          });
        }
        return { result: "rejected", findings: errors, next: await this.advance(tx) };
      }

      r.results[spec.key] = {
        type: spec.type,
        by: "claude",
        value,
        at: this.now().toISOString(),
      };
      r.accepted[spec.key] = (r.accepted[spec.key] ?? 0) + 1;
      r.current = null;
      tx.emit({ type: "task.accepted", taskId: current.taskId });
      return { result: "accepted", next: await this.advance(tx) };
    });
    // Counted after the answer was checked and stored, outside the run's lock.
    if (answeredTask !== undefined) {
      this.options.telemetry?.traffic(
        input.runId,
        answeredTask,
        "fromClaude",
        JSON.stringify(input.payload).length,
      );
    }
    this.noteDelivered(input.runId, out.next);
    return out;
  }

  /** Counts the characters of a task that went to Claude (a step that was handed over, not one computed and dropped). */
  private noteDelivered(runId: string, step: ForgeStep): void {
    if (step.kind !== "task") return;
    this.options.telemetry?.traffic(runId, step.task.type, "toClaude", JSON.stringify(step).length);
  }

  async askUser(input: {
    runId: string;
    taskId: string;
    question: string;
    options: string[];
  }): Promise<{ askId: string; next: ForgeStep }> {
    return this.mutate(input.runId, async (tx) => {
      this.assertActive(tx.record);
      const current = tx.record.current;
      if (current?.taskId !== input.taskId) {
        throw new ForgeError(
          "stale_task",
          "Questions belong to the open task. Call forge_next for the current task.",
        );
      }
      const askId = this.openAsk(tx, {
        origin: "claude",
        taskId: current.taskId,
        question: input.question,
        options: input.options,
      });
      return { askId, next: await this.advance(tx) };
    });
  }

  async status(runId: string): Promise<RunStatus> {
    return this.mutate(runId, async (tx) => this.statusOf(tx.record, this.context(tx)));
  }

  // --------------------------------------------------------------- internals

  /** Runs the pipeline until Claude or the user has something to do. */
  private async advance(tx: Tx): Promise<ForgeStep> {
    const r = tx.record;
    const pipeline = this.pipelineOf(r);
    // Server steps finish in a bounded number of rounds; the guard catches a pipeline loop.
    for (let round = 0; round < 1000; round += 1) {
      if (r.phase === "done") {
        if (r.guideId === undefined) throw new Error(`Run ${r.runId} is done without guideId`);
        return { kind: "done", guideId: r.guideId };
      }
      if (r.phase === "failed") {
        return {
          kind: "failed",
          error: r.error ?? { code: "run_failed", message: "The run failed." },
        };
      }
      if (r.phase === "paused") {
        return this.wait("The user paused the run in the Astrolabe app. Call forge_next again.");
      }
      const open = r.asks.find((a) => a.answer === undefined);
      if (open !== undefined) {
        tx.setPhase("waiting_user");
        return this.wait(
          `Waiting for the user to answer in the Astrolabe app: ${open.question} Call forge_next again.`,
        );
      }

      const ctx = this.context(tx);
      const step = pipeline.plan(ctx);
      switch (step.kind) {
        case "server": {
          const value = await step.run(ctx);
          r.results[step.key] = {
            type: step.type,
            by: "server",
            value,
            at: this.now().toISOString(),
          };
          continue;
        }
        case "job": {
          tx.setPhase("planning");
          if (this.stopped) return this.wait("Astrolabe is closing. Call forge_next again.");
          if (this.jobs.get(r.runId)?.key !== step.key && !this.startJob(tx, step)) {
            return {
              kind: "failed",
              error: r.error ?? { code: "job_failed", message: `${step.label} failed.` },
            };
          }
          return this.wait(`Astrolabe is working: ${step.label}. Call forge_next again.`);
        }
        case "wait_user":
          tx.setPhase("waiting_user");
          return { kind: "wait_user", reason: step.reason, retryAfterSeconds: this.retryAfter() };
        case "blocked":
          r.error = step.error;
          r.current = null;
          tx.setPhase("failed");
          return { kind: "failed", error: step.error };
        case "return": {
          // Findings name the part that caused them (e.g. S9.faq); each named part is redone, so
          // the earliest one is not skipped when a later one comes first in the list.
          const byPart = new Map<string, Finding[]>();
          for (const f of step.findings) {
            const part = f.returnTo ?? step.stage;
            byPart.set(part, [...(byPart.get(part) ?? []), f]);
          }
          if (byPart.size === 0) byPart.set(step.stage, step.findings);
          // Every part has its own budget, so a part cannot be redone more often than allowed by
          // returning it together with another one.
          for (const part of byPart.keys()) {
            const used = r.returns[part] ?? 0;
            if (used >= step.maxReturns) {
              r.error = {
                code: "returns_exhausted",
                message: `Stage ${part} was returned ${String(used)} times and the gates still fail. ${step.summary}`,
              };
              r.current = null;
              tx.setPhase("failed");
              return { kind: "failed", error: r.error };
            }
          }
          for (const part of byPart.keys()) r.returns[part] = (r.returns[part] ?? 0) + 1;
          const before = Object.keys(r.results).length;
          for (const part of byPart.keys()) this.dropFrom(tx, part);
          if (Object.keys(r.results).length === before) {
            // Nothing was dropped, so planning would return again at once and burn the returns.
            r.error = {
              code: "return_dropped_nothing",
              message: `Returning stage ${step.stage} dropped no result; the finding names a stage that has not run.`,
            };
            r.current = null;
            tx.setPhase("failed");
            return { kind: "failed", error: r.error };
          }
          for (const [part, findings] of byPart) r.returned[part] = findings;
          r.current = null;
          tx.setPhase("planning");
          continue;
        }
        case "done":
          // The publishing step names the guide; pipelines without one get a fresh id.
          r.guideId = guideIdOf(r.results["S11.guide"]?.value) ?? randomUUID();
          this.stampRevision(r);
          r.current = null;
          tx.setPhase("done");
          tx.emit({ type: "guide.ready", guideId: r.guideId });
          continue;
        case "task": {
          tx.setPhase("planning");
          const spec = step.spec;
          if (r.current?.key !== spec.key) {
            r.taskCounter += 1;
            r.current = {
              taskId: TaskId.parse(`${spec.key}#${r.taskCounter}`),
              key: spec.key,
              type: spec.type,
              attempt: 1,
              findings: this.startFindings(r, spec.type),
              feedback: [],
              startedAt: this.now().toISOString(),
            };
            tx.emit({
              type: "task.started",
              taskId: r.current.taskId,
              task: spec.type,
              attempt: 1,
            });
          }
          for (const entry of r.interventions) {
            if (entry.delivered) continue;
            // A section comment belongs to the task of its section only.
            const { intervention } = entry;
            if (intervention.kind === "comment" && intervention.section !== spec.key) continue;
            r.current.feedback.push(entry.intervention);
            entry.delivered = true;
          }
          return { kind: "task", task: this.taskOf(r, spec) };
        }
      }
    }
    throw new Error(`Pipeline ${pipeline.id} did not reach a task, wait or done`);
  }

  /**
   * Drops the results of a stage and everything computed from them, so the stage runs again.
   * Later stages are computed from earlier ones; parts of one stage build on each other in order.
   */
  private dropFrom(tx: Tx, stage: string): void {
    const r = tx.record;
    // Later stages are computed from earlier ones, so redoing a stage drops them too.
    const from = stageNumber(stage);
    const matches = (type: string) =>
      type === stage ||
      type.startsWith(`${stage}.`) ||
      (from !== undefined && (stageNumber(type) ?? -1) > from);
    // Parts of a stage build on each other in order (e.g. S6.stages → S6.notes → S6.plan):
    // redoing one part drops the parts stored after it. Guide sections (S9.<section>) are the
    // exception: each is redone on its own, as with a comment.
    let partDropped = false;
    r.results = Object.fromEntries(
      Object.entries(r.results).filter(([, result]) => {
        if (matches(result.type)) {
          partDropped = partDropped || stageNumber(result.type) === from;
          return false;
        }
        if (
          partDropped &&
          stage.includes(".") &&
          !isGuideSectionKey(stage) &&
          stageNumber(result.type) === from
        ) {
          return false;
        }
        return true;
      }),
    );
    // A variant choice belongs to the candidates it was made on; the player picks again.
    if (from !== undefined && from <= VARIANT_CHOICE_STAGE) {
      r.interventions = r.interventions.filter((e) => e.intervention.kind !== "chooseVariant");
    }
    // Findings returned to this stage or a later one belong to results that are gone now.
    r.returned = Object.fromEntries(Object.entries(r.returned).filter(([key]) => !matches(key)));
    // A running job computed from the old results; its answer must not come back.
    this.cancelJob(tx);
    if (r.current !== null && matches(r.current.type)) {
      // Questions of the dropped task are moot; close them so the loop does not block.
      for (const ask of r.asks) {
        if (ask.answer === undefined && ask.taskId === r.current.taskId) {
          ask.answer = "(withdrawn: stage redone)";
        }
      }
      r.current = null;
    }
  }

  /**
   * The findings a new task starts with. A returned guide part is cut and reworded again after it
   * is rewritten (S9 cut and voice rounds), and the rounds must keep what answers the findings:
   * they go on to both rounds, which come right after the part. Carried findings stay only while
   * the rounds of that part follow; any other task, or the part written anew, drops them.
   */
  private startFindings(r: RunRecord, type: string): Finding[] {
    // A round keeps the carried findings of its own part; every other task drops all of them.
    const part = isRoundKey(type) ? partOf(type) : undefined;
    r.returned = Object.fromEntries(
      Object.entries(r.returned).filter(
        ([key]) => !isRoundKey(key) || (part !== undefined && partOf(key) === part),
      ),
    );
    const findings = this.takeReturned(r, type);
    if (findings.length > 0 && type.startsWith("S9.") && !isRoundKey(type)) {
      r.returned = { ...r.returned, [cutKey(type)]: findings, [voiceKey(type)]: findings };
    }
    return findings;
  }

  /** Gate findings returned to a stage are shown to the task that redoes it. */
  private takeReturned(r: RunRecord, type: string): Finding[] {
    const key = Object.keys(r.returned).find((k) => type === k || type.startsWith(`${k}.`));
    if (key === undefined) return [];
    const { [key]: findings = [], ...rest } = r.returned;
    r.returned = rest;
    return findings;
  }

  private taskOf(r: RunRecord, spec: AnyTaskSpec): ForgeTask {
    if (r.current === null) throw new Error("taskOf without current task");
    return {
      taskId: r.current.taskId,
      type: spec.type,
      attempt: r.current.attempt,
      maxAttempts: this.options.config.maxAttemptsPerTask,
      instructions: [
        spec.instructions,
        ...(r.current.findings.length === 0
          ? []
          : [
              spec.type.startsWith(CUT_KEY_PREFIX)
                ? CUT_RETURNED_INSTRUCTIONS
                : spec.type.startsWith(VOICE_KEY_PREFIX)
                  ? VOICE_RETURNED_INSTRUCTIONS
                  : RETURNED_INSTRUCTIONS,
            ]),
        ...(r.current.feedback.some((f) => f.kind === "comment") ? [COMMENT_INSTRUCTIONS] : []),
      ].join(" "),
      promptVersion: spec.promptVersion,
      context: compactProvenance(spec.context),
      feedback: r.current.feedback,
      findings: r.current.findings,
      responseSchema: toJsonRecord(z.toJSONSchema(spec.schema, { io: "input" })),
      allowedTools: spec.allowedTools,
    };
  }

  /** The spec of the open task; drops the task if the pipeline moved on (e.g. after redo). */
  private specFor(tx: Tx, ctx: PipelineContext): AnyTaskSpec {
    const step = this.pipelineOf(tx.record).plan(ctx);
    if (step.kind !== "task" || step.spec.key !== tx.record.current?.key) {
      throw new ForgeError("stale_task", "The open task is no longer current. Call forge_next.");
    }
    return step.spec;
  }

  private async check(
    spec: AnyTaskSpec,
    payload: JsonValue,
    ctx: PipelineContext,
  ): Promise<{ findings: Finding[]; value: JsonValue }> {
    const parsed = spec.schema.safeParse(payload);
    if (!parsed.success) return { findings: schemaFindings(parsed.error), value: null };
    const data = parsed.data;
    const g1 = entityFindings(ctx.catalog, spec.entities?.(data) ?? []);
    if (g1.length > 0) return { findings: g1, value: null };
    const numbers = await richTextFindings(ctx.calc, spec.richText?.(data) ?? [], {
      dataReleaseId: ctx.catalog.dataReleaseId,
      calcProfiles: this.options.calcProfiles,
      overrides: ctx.run.request.calcOverrides,
    });
    if (numbers.length > 0) return { findings: numbers, value: null };
    const own = (await spec.check?.(data, ctx)) ?? [];
    return { findings: own, value: toJson(data) };
  }

  /** Read-only context for background jobs: no events, no transaction. */
  private snapshotContext(r: RunRecord): PipelineContext {
    return this.buildContext(r, this.options.calc);
  }

  private context(tx: Tx): PipelineContext {
    const calc = this.options.calc;
    const reportingCalc: CalcPort = {
      engine: calc.engine,
      getResult: (id) => calc.getResult(id),
      calculate: async (input) => {
        const outcomes: Record<CalcProfileId, CalcOutcome> = await calc.calculate(input);
        for (const outcome of Object.values(outcomes)) {
          if (outcome.status === "ok") tx.emit({ type: "calc.completed", calcId: outcome.calcId });
          else tx.emit({ type: "calc.failed", error: outcome.error });
        }
        return outcomes;
      },
    };
    return this.buildContext(tx.record, reportingCalc);
  }

  /** The calc port with every call timed for the run telemetry (measurement only, answers pass through). */
  private timedCalc(r: RunRecord, calc: CalcPort): CalcPort {
    const telemetry = this.options.telemetry;
    if (telemetry === undefined) return calc;
    return {
      engine: calc.engine,
      getResult: (id) => calc.getResult(id),
      calculate: async (input) => {
        const task = r.current?.type ?? r.job?.key ?? "server";
        const started = performance.now();
        try {
          const outcomes = await calc.calculate(input);
          const failed = Object.values(outcomes).filter((o) => o.status !== "ok").length;
          telemetry.calc(r.runId, task, performance.now() - started, input.profiles.length, failed);
          return outcomes;
        } catch (error) {
          // A call that threw counts every requested profile as failed; the error goes on.
          telemetry.calc(
            r.runId,
            task,
            performance.now() - started,
            input.profiles.length,
            input.profiles.length,
          );
          throw error;
        }
      },
    };
  }

  /** Where the time of a run went (events plus recorded samples); 404 for an unknown run. */
  async telemetry(runId: string): Promise<RunTelemetry> {
    await this.view(runId);
    const recorder = this.options.telemetry;
    recorder?.flush();
    const store = this.options.store;
    const now = this.now();
    const running = this.jobs.get(runId);
    const runningJob = running === undefined ? {} : { runningJobKey: running.key };
    const summary = summarizeRunTelemetry({
      runId,
      events: store.eventsAfter(runId, -1),
      samples: store.telemetryOf(runId),
      poolBatches: (windows) => store.poolTelemetryIn(windows),
      overlappingRuns: (windows) => this.otherJobOverlaps(runId, windows, now),
      ...runningJob,
      samplesLost: recorder?.lost ?? 0,
      now,
    });
    return RunTelemetry.parse(summary);
  }

  /** Whether a job of another run ran inside one of the windows (the PoB pool is shared). */
  private otherJobOverlaps(
    runId: string,
    windows: readonly { from: string; to: string }[],
    now: Date,
  ): boolean {
    const earliest = windows.reduce(
      (min, w) => (w.from < min ? w.from : min),
      windows[0]?.from ?? "",
    );
    for (const [otherId, events] of this.options.store.jobEventsOfOtherRuns(runId, earliest)) {
      const { windows: theirs } = summarizeJobs(events, now.getTime(), this.jobs.get(otherId)?.key);
      const hit = theirs.some((t) =>
        windows.some((w) => t.from <= Date.parse(w.to) && t.to >= Date.parse(w.from)),
      );
      if (hit) return true;
    }
    return false;
  }

  /** Newest runs first, for the telemetry list. */
  recentRuns(limit: number): RunTelemetryListItem[] {
    return this.options.store.recentRuns(limit);
  }

  private buildContext(r: RunRecord, calc: CalcPort): PipelineContext {
    // Every number of a run is calculated with the player's overrides of the calc profile.
    const overrides = r.request.calcOverrides;
    const withOverrides: CalcPort =
      Object.keys(overrides).length === 0
        ? calc
        : {
            engine: calc.engine,
            getResult: (id) => calc.getResult(id),
            calculate: (input) =>
              calc.calculate({ ...input, overrides: { ...overrides, ...input.overrides } }),
          };
    const runCalc = this.timedCalc(r, withOverrides);
    const itemPower = this.options.itemPower;
    return {
      run: r,
      catalog: this.options.catalog,
      calc: runCalc,
      ...(this.options.skeleton === undefined ? {} : { skeleton: this.options.skeleton }),
      ...(this.options.target === undefined ? {} : { target: this.options.target }),
      ...(this.options.progression === undefined ? {} : { progression: this.options.progression }),
      ...(this.options.economy === undefined ? {} : { economy: this.options.economy }),
      ...(this.options.craft === undefined ? {} : { craft: this.options.craft }),
      ...(itemPower === undefined
        ? {}
        : {
            itemPower: {
              // the same player overrides as every other number of the run
              screen: (input) =>
                itemPower.screen({ ...input, overrides: { ...overrides, ...input.overrides } }),
            } satisfies ItemPowerPort,
          }),
      ...(this.options.synergy === undefined ? {} : { synergy: this.options.synergy }),
      latest: <K extends UserIntervention["kind"]>(kind: K) => {
        for (let i = r.interventions.length - 1; i >= 0; i -= 1) {
          const entry = r.interventions[i]?.intervention;
          if (entry?.kind === kind) return entry as Extract<UserIntervention, { kind: K }>;
        }
        return undefined;
      },
      commentsOn: (section) =>
        r.interventions.flatMap((e) =>
          e.intervention.kind === "comment" && e.intervention.section === section
            ? [commentTextWithAnchor(e.intervention)]
            : [],
        ),
      result: (key) => r.results[key]?.value,
      acceptedCount: (key) => r.accepted[key] ?? 0,
    };
  }

  private statusOf(r: RunRecord, ctx: PipelineContext): RunStatus {
    const planned = this.pipelineOf(r).plannedTasks?.(ctx);
    return {
      runId: r.runId,
      phase: r.phase,
      ...(r.current === null ? {} : { currentTask: r.current.type }),
      completedTasks: Object.values(r.results).filter((x) => x.by === "claude").length,
      ...(planned === undefined ? {} : { plannedTasks: planned }),
    };
  }

  private openAsk(
    tx: Tx,
    ask: { origin: "claude" | "escalation"; taskId: TaskId; question: string; options: string[] },
  ): string {
    const askId = randomUUID();
    tx.record.asks.push({ askId, ...ask });
    tx.emit({ type: "ask_user", askId, question: ask.question, options: ask.options });
    tx.setPhase("waiting_user");
    return askId;
  }

  private resolveEscalation(tx: Tx, answer: string): void {
    if (answer === ESCALATION_RETRY) {
      if (tx.record.current !== null) {
        tx.record.current.attempt = 1;
        tx.emit({
          type: "task.started",
          taskId: tx.record.current.taskId,
          task: tx.record.current.type,
          attempt: 1,
        });
      }
      tx.setPhase("planning");
      return;
    }
    tx.record.error = {
      code: "aborted_by_user",
      message: "The user aborted the run after repeated failed checks.",
    };
    tx.record.current = null;
    tx.setPhase("failed");
  }

  /**
   * A comment on a section of the guide: reopens a finished run and drops only the section, the
   * validation and the published guide, so Claude redoes that one task. The finished guide is kept
   * as an earlier revision. Returns the comment with `previous` set by the server.
   */
  private openForComment(
    tx: Tx,
    comment: Extract<UserIntervention, { kind: "comment" }>,
  ): Extract<UserIntervention, { kind: "comment" }> {
    const r = tx.record;
    // A guide without a run of its own (an example, an imported file) is revised part by part.
    const revise = r.pipelineId === REVISE_PIPELINE_ID;
    const revisePart = revise ? this.revisePartOf(r, comment.section) : undefined;
    const effect: ReturnType<typeof commentEffect> = revise
      ? revisePart === undefined
        ? undefined
        : { effect: "rewrite", drop: [comment.section] }
      : commentEffect(comment.section);
    if (effect === undefined) {
      throw new ForgeError("invalid_intervention", `${comment.section} is not a guide section.`);
    }
    if (r.phase === "failed") {
      throw new ForgeError("run_finished", `Run ${r.runId} failed; redo the failed stage first.`);
    }
    if (r.phase !== "done" && r.revisions.length === 0) {
      throw new ForgeError(
        "invalid_intervention",
        "Sections can be commented on once the guide is finished.",
      );
    }
    const stored = r.results[comment.section];
    // The newest comment on the section carries the text it started from (an older round is stale).
    const earlier = r.interventions.findLast(
      (e) => e.intervention.kind === "comment" && e.intervention.section === comment.section,
    )?.intervention;
    // The tree is made by the optimiser: it can be commented on once it exists, before any comment.
    const treeSteerable =
      comment.section === S5_STEER_KEY &&
      (r.results[S5_TREE_KEY] !== undefined || r.revisions.length > 0);
    if (!revise && stored === undefined && earlier === undefined && !treeSteerable) {
      throw new ForgeError("invalid_intervention", `The guide has no section ${comment.section}.`);
    }
    // The player read the part as the guide shows it: after the cut and voice rounds, if any.
    const shown = revise
      ? revisePart?.current
      : comment.section.startsWith("S9.")
        ? writtenResult({ result: (key) => r.results[key]?.value }, comment.section)
        : stored?.value;
    const previous = shown ?? (earlier?.kind === "comment" ? earlier.previous : undefined);
    if (r.phase === "done") {
      const guide = r.results["S11.guide"]?.value;
      if (guide !== undefined) {
        r.revisions.push(guide);
        // The results of this moment, so the revision can be put back (`restoreRevision`).
        tx.snapshots.push({
          revision: r.revisions.length - 1,
          results: JSON.stringify(r.results),
          replacedBy: `Comment on ${comment.section}: ${comment.text.slice(0, REPLACED_BY_TEXT_CHARS)}`,
        });
        // The round of changes starts from the guide as it is now.
        if (revise) {
          r.results[REVISE_ROUND_KEY] = {
            type: REVISE_ROUND_KEY,
            by: "server",
            value: { base: guide, sections: [] },
            at: this.now().toISOString(),
          };
        }
      }
      tx.setPhase("planning");
    }
    if (revise) this.addToRound(r, comment.section);
    // A rebuild replaces the open task (the plan may ask another one first). Comments handed to it
    // and not applied yet go to Claude again with the redone task; read before results are dropped.
    if (effect.effect === "rebuild") {
      for (const entry of r.interventions) {
        const { intervention } = entry;
        if (intervention.kind !== "comment" || !entry.delivered) continue;
        // A comment the player put back an earlier version over stays undone (see `statusOf`).
        if (r.restores.some((x) => Date.parse(x.at) >= Date.parse(entry.at))) continue;
        const result = r.results[intervention.section];
        if (result !== undefined && Date.parse(result.at) >= Date.parse(entry.at)) continue;
        entry.delivered = false;
      }
      if (r.current !== null) {
        for (const ask of r.asks) {
          if (ask.answer === undefined && ask.taskId === r.current.taskId) {
            ask.answer = "(withdrawn: stage redone)";
          }
        }
        r.current = null;
      }
    }
    if (effect.effect === "rebuild") {
      // A choice made again: what is built on it (later stages, plans, texts) is made again too.
      // A choice that is already open again drops from its stage on once more (nothing to lose).
      this.dropFrom(tx, stored?.type ?? effect.from);
    } else {
      // The section is redone, with what is computed from it; validation and publishing run again.
      const dropped = new Set(effect.drop);
      r.results = Object.fromEntries(
        Object.entries(r.results).filter(
          ([key, result]) =>
            !dropped.has(key) && (stageNumber(result.type) ?? -1) < VALIDATION_STAGE,
        ),
      );
      // A running price job computed from the old strategy; its answer must not come back.
      if (dropped.has("S8.plan")) this.cancelJob(tx);
    }
    r.returns = {};
    // Findings returned to this section belong to the text that is gone; those of others stay.
    // The findings carried to its rounds go with them.
    const carried = comment.section.startsWith("S9.")
      ? new Set([cutKey(comment.section), voiceKey(comment.section)])
      : new Set<string>();
    r.returned = Object.fromEntries(
      Object.entries(r.returned).filter(
        ([key]) =>
          key !== comment.section && !comment.section.startsWith(`${key}.`) && !carried.has(key),
      ),
    );
    // An open task of the section stays: it receives this comment next to the earlier ones.
    const withPrevious = { ...comment };
    delete withPrevious.previous;
    return previous === undefined ? withPrevious : { ...withPrevious, previous };
  }

  /** The part of the guide a comment names, read from the guide of the round (or the published one). */
  private revisePartOf(r: RunRecord, section: string): ReturnType<typeof revisablePart> {
    const round = ReviseRound.safeParse(r.results[REVISE_ROUND_KEY]?.value);
    const guide = round.success
      ? round.data.base
      : PublishedGuide.safeParse(r.results["S11.guide"]?.value ?? r.revisions.at(-1)).data;
    return guide === undefined ? undefined : revisablePart(guide, section);
  }

  /** Notes that the round of changes has to write this part again. */
  private addToRound(r: RunRecord, section: string): void {
    const stored = r.results[REVISE_ROUND_KEY];
    if (stored === undefined) throw new Error(`Run ${r.runId} has no round of changes to add to`);
    const round = ReviseRound.safeParse(stored.value);
    if (!round.success) {
      throw new ForgeError("invalid_request", "The state of the revision is unreadable.", {
        cause: round.error,
      });
    }
    if (round.data.sections.includes(section)) return;
    stored.value = JSON.parse(
      JSON.stringify({ ...round.data, sections: [...round.data.sections, section] }),
    ) as JsonValue;
  }

  /**
   * Puts an earlier revision of the guide back, in every phase. The guide that shows now is kept as
   * a revision of its own first, then the run's results of that earlier moment replace the current
   * ones, so the guide and everything a later comment starts from agree. The result is a new
   * revision. While a comment is still open (Claude has not finished it, or the session was
   * interrupted), that work is dropped: the running job stops, the open task and its questions are
   * withdrawn, and the comment shows as undone. The guide from before that comment is already kept
   * as a revision, so nothing is lost.
   */
  async restoreRevision(runId: string, revision: number): Promise<void> {
    await this.mutate(runId, (tx) => {
      const r = tx.record;
      if (revision < 0 || revision >= r.revisions.length) {
        throw new ForgeError(
          "invalid_request",
          `The guide has no earlier version ${String(revision)}.`,
        );
      }
      const results = this.options.store.loadSnapshotResults(runId, revision);
      if (results === undefined) {
        throw new ForgeError(
          "invalid_request",
          `Version ${String(revision)} cannot be put back: its results were not kept (you can still read it).`,
        );
      }
      const finished = r.phase === "done";
      const current = r.results["S11.guide"]?.value;
      if (finished) {
        if (current === undefined) {
          throw new ForgeError("invalid_request", "The run has no finished guide to replace.");
        }
        r.revisions.push(current);
        tx.snapshots.push({
          revision: r.revisions.length - 1,
          results: JSON.stringify(r.results),
          replacedBy: `Restored version ${String(revision)}`,
        });
      } else {
        // An open comment: the guide shown before it is the newest revision and is kept already.
        this.cancelJob(tx);
        for (const ask of r.asks) ask.answer ??= "(withdrawn: version put back)";
        r.current = null;
        r.returns = {};
        r.returned = {};
        delete r.error;
        tx.setPhase("done");
      }
      r.results = results;
      this.stampRevision(r);
      r.restores.push({ at: this.now().toISOString(), toRevision: revision });
      if (r.guideId !== undefined) tx.emit({ type: "guide.ready", guideId: r.guideId });
      return Promise.resolve();
    });
  }

  /**
   * Saves a guide the player edited by hand as the next revision (F-17). The guide that shows now
   * is kept as a revision of its own first, with the results of this moment, so the player can put
   * it back. `patch` carries the change into the results the run keeps, so a later comment that
   * makes a part again starts from the edited guide.
   */
  async applyHandEdit(
    runId: string,
    input: {
      expectedRevision: number;
      replacedBy: string;
      guide: JsonValue;
      patch: (key: string, value: JsonValue) => JsonValue;
    },
  ): Promise<void> {
    await this.mutate(runId, (tx) => {
      const r = tx.record;
      if (r.phase !== "done") {
        throw new ForgeError(
          "invalid_request",
          "A guide can be edited when it is finished, not while Claude works on a comment.",
        );
      }
      const current = r.results["S11.guide"];
      if (current === undefined) {
        throw new ForgeError("invalid_request", "The run has no finished guide to edit.");
      }
      if (r.revisions.length !== input.expectedRevision) {
        throw new ForgeError(
          "invalid_request",
          "The guide changed while you edited it. Open the newest version and edit again.",
        );
      }
      r.revisions.push(current.value);
      tx.snapshots.push({
        revision: r.revisions.length - 1,
        results: JSON.stringify(r.results),
        replacedBy: input.replacedBy,
      });
      for (const [key, result] of Object.entries(r.results)) {
        if (key !== "S11.guide") result.value = input.patch(key, result.value);
      }
      current.value = input.guide;
      current.at = this.now().toISOString();
      this.stampRevision(r);
      if (r.guideId !== undefined) tx.emit({ type: "guide.ready", guideId: r.guideId });
      return Promise.resolve();
    });
  }

  /** The published guide of a reopened run is the next revision of the same guide. */
  private stampRevision(r: RunRecord): void {
    const stored = r.results["S11.guide"];
    if (stored === undefined || r.revisions.length === 0) return;
    const guide = stored.value;
    if (typeof guide !== "object" || guide === null || Array.isArray(guide)) return;
    const metadata = guide["metadata"];
    if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) return;
    stored.value = { ...guide, metadata: { ...metadata, revision: r.revisions.length } };
  }

  /**
   * A run that stopped on a problem the player can retry continues when they ask for it:
   * `resume` after a failed job runs the job again, `redoStage` after failed jobs, used-up
   * returns or a failed validation redoes the stage with fresh returns. Everything stored stays.
   */
  private reviveIfResumable(tx: Tx, intervention: UserIntervention): void {
    const r = tx.record;
    if (r.phase !== "failed") return;
    const code = r.error?.code;
    const retryable =
      (intervention.kind === "resume" && code === "job_failed") ||
      (intervention.kind === "redoStage" &&
        (code === "job_failed" || code === "returns_exhausted" || code === "validation_failed"));
    if (!retryable) return;
    delete r.error;
    r.current = null;
    if (intervention.kind === "redoStage") r.returns = {};
    tx.setPhase("planning");
  }

  private assertActive(r: RunRecord): void {
    if (r.phase === "done" || r.phase === "failed") {
      throw new ForgeError("run_finished", `Run ${r.runId} is already ${r.phase}.`);
    }
  }

  /** The run no longer wants its job (stage redone, other plan): forget it and say so. */
  private cancelJob(tx: Tx): void {
    const r = tx.record;
    this.jobs.delete(r.runId);
    if (r.job === undefined) return;
    tx.emit({
      type: "job.state",
      jobKey: r.job.key,
      label: r.job.label,
      state: "cancelled",
      resumes: r.job.resumes,
    });
    delete r.job;
  }

  /**
   * Runs a pipeline job outside the run lock and stores its result (or failure) when it ends.
   * The run keeps a marker of the job until then; a marker without a running job means the app
   * stopped meanwhile, so the job runs again (counted, bounded by `jobMaxResumes`). Returns false
   * when the job was interrupted too often and the run failed instead.
   */
  private startJob(tx: Tx, step: Extract<PlanStep, { kind: "job" }>): boolean {
    const record = tx.record;
    const runId = record.runId;
    const interrupted = record.job?.key === step.key ? record.job : undefined;
    const maxResumes = this.options.config.jobMaxResumes;
    if (interrupted !== undefined && interrupted.resumes >= maxResumes) {
      record.error = {
        code: "job_failed",
        message: `${step.label} was interrupted ${String(interrupted.resumes + 1)} times by restarts and did not finish. Resume the run to start it again.`,
      };
      record.current = null;
      delete record.job;
      tx.emit({
        type: "job.state",
        jobKey: step.key,
        label: step.label,
        state: "failed",
        resumes: interrupted.resumes,
      });
      tx.setPhase("failed");
      return false;
    }
    const resumes = interrupted === undefined ? 0 : interrupted.resumes + 1;
    record.job = {
      key: step.key,
      label: step.label,
      startedAt: this.now().toISOString(),
      resumes,
    };
    tx.emit({
      type: "job.state",
      jobKey: step.key,
      label: step.label,
      state: interrupted === undefined ? "running" : "resuming",
      resumes,
    });
    // The job sees a snapshot; its result comes back through a normal locked mutation.
    const ctx = this.snapshotContext(structuredClone(record));
    const token = Symbol(step.key);
    this.jobs.set(runId, { key: step.key, token });
    // Stale = the run was redone, finished or failed since the job started; the answer is dropped.
    const finish = (apply: (tx: Tx) => void) =>
      this.mutate(runId, async (tx) => {
        const current = this.jobs.get(runId)?.token === token;
        const phase = tx.record.phase;
        if (this.stopped || !current || phase === "done" || phase === "failed") return;
        apply(tx);
        tx.wake = true;
      });
    // The job starts only after the run (with its marker and the count) is stored: a crash right
    // after the start must find the marker, and a failed save must not leave a job behind.
    const launch = () => {
      // Timers fail the run when the job hangs (a stuck calc worker); the job itself cannot be
      // aborted, so its late answer is dropped by the stale check in `finish`.
      // A job that reports progress (the tree searches do, after every batch of calculations) is
      // only failed when it goes quiet for `jobIdleTimeoutMinutes`, or at the hard cap
      // `jobMaxMinutes`; a slow search on a busy pool is not a hang. Other jobs keep the plain
      // `jobTimeoutMinutes`.
      const { jobTimeoutMinutes, jobIdleTimeoutMinutes, jobMaxMinutes } = this.options.config;
      let timer: NodeJS.Timeout | undefined;
      let idleTimer: NodeJS.Timeout | undefined;
      let reporting = false;
      let settled = false;
      const startedAt = Date.now();
      let fail: (error: Error) => void = () => undefined;
      const limit = new Promise<never>((_, reject) => {
        fail = reject;
      });
      const arm = (previous: NodeJS.Timeout | undefined, minutes: number, message: string) => {
        if (previous !== undefined) {
          clearTimeout(previous);
          this.jobTimers.delete(previous);
        }
        const next: NodeJS.Timeout = setTimeout(() => {
          this.jobTimers.delete(next);
          fail(new Error(message));
        }, minutes * 60_000);
        next.unref();
        this.jobTimers.add(next);
        return next;
      };
      const resumeHint = "the calculation may still be running, and resuming starts it again";
      timer = arm(
        timer,
        jobTimeoutMinutes,
        `it did not finish within ${String(jobTimeoutMinutes)} minutes; ${resumeHint}`,
      );
      ctx.progress = () => {
        // The search cannot be aborted, so a dropped job keeps reporting; it must not re-arm timers.
        if (settled) return;
        if (!reporting) {
          reporting = true;
          // The cap counts from the start of the job, not from the first report.
          const remaining = Math.max(jobMaxMinutes - (Date.now() - startedAt) / 60_000, 0);
          timer = arm(
            timer,
            remaining,
            `it did not finish within ${String(jobMaxMinutes)} minutes; ${resumeHint}`,
          );
        }
        idleTimer = arm(
          idleTimer,
          jobIdleTimeoutMinutes,
          `it reported no progress for ${String(jobIdleTimeoutMinutes)} minutes; ${resumeHint}`,
        );
      };
      // `async` so that a synchronous throw of the job is a rejection, not an escape from planning
      void Promise.race([(async () => step.run(ctx))(), limit])
        .then(
          (value) =>
            finish((tx) => {
              delete tx.record.job;
              tx.emit({
                type: "job.state",
                jobKey: step.key,
                label: step.label,
                state: "finished",
                resumes,
              });
              tx.record.results[step.key] = {
                type: step.type,
                by: "server",
                value,
                at: this.now().toISOString(),
              };
            }),
          (error: unknown) => {
            // While the app closes, the closing pool is the expected cause; `finish` drops the answer.
            const context = { runId, job: step.key, resumes, error };
            if (this.stopped) this.options.logger?.warn("background job stopped", context);
            else this.options.logger?.error("background job failed", context);
            return finish((tx) => {
              delete tx.record.job;
              tx.emit({
                type: "job.state",
                jobKey: step.key,
                label: step.label,
                state: "failed",
                resumes,
              });
              tx.record.error = {
                code: "job_failed",
                message: `${step.label} failed: ${error instanceof Error ? error.message : String(error)}`,
              };
              tx.record.current = null;
              tx.setPhase("failed");
            });
          },
        )
        .catch((error: unknown) => {
          this.options.logger?.error("could not store a background job result", { runId, error });
        })
        .finally(() => {
          settled = true;
          for (const t of [timer, idleTimer]) {
            if (t === undefined) continue;
            clearTimeout(t);
            this.jobTimers.delete(t);
          }
          if (this.jobs.get(runId)?.token === token) this.jobs.delete(runId);
        });
    };
    tx.afterCommit.push(launch);
    tx.onRollback.push(() => {
      if (this.jobs.get(runId)?.token === token) this.jobs.delete(runId);
    });
    return true;
  }

  private wait(text: string): ForgeStep {
    const reason: RichText = [{ type: "text", text }];
    return { kind: "wait_user", reason, retryAfterSeconds: this.retryAfter() };
  }

  private retryAfter(): number {
    return this.options.config.waitRetryAfterSeconds;
  }

  private newCode(): { code: SessionCode; expiresAt: string } {
    const ttlMs = this.options.config.sessionCodeTtlMinutes * 60_000;
    return {
      code: newSessionCode(),
      expiresAt: new Date(this.now().getTime() + ttlMs).toISOString(),
    };
  }

  private pipelineOf(r: RunRecord): Pipeline {
    const pipeline = this.pipelines.get(r.pipelineId);
    if (pipeline === undefined) {
      throw new Error(`Run ${r.runId} uses pipeline ${r.pipelineId}, which is not installed`);
    }
    return pipeline;
  }

  private load(runId: string): RunRecord {
    const parsed = RunId.safeParse(runId);
    const record = parsed.success ? this.options.store.load(parsed.data) : undefined;
    if (record === undefined) throw new ForgeError("unknown_run", `Unknown run ${runId}`);
    return record;
  }

  /** Runs `fn` on a fresh copy of the run under a per-run lock, then saves and publishes. */
  private async mutate<T>(runId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const previous = this.locks.get(runId) ?? Promise.resolve();
    const task = previous.then(async () => {
      const tx = new Tx(this.load(runId), this.now);
      let out: T;
      try {
        out = await fn(tx);
        this.commit(tx);
      } catch (error) {
        for (const undo of tx.onRollback) undo();
        throw error;
      }
      for (const start of tx.afterCommit) start();
      return out;
    });
    const settled = task.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(runId, settled);
    void settled.then(() => {
      if (this.locks.get(runId) === settled) this.locks.delete(runId);
    });
    return task;
  }

  private commit(tx: Tx): void {
    this.options.store.save(
      tx.record,
      tx.events,
      tx.snapshots,
      this.options.config.restorableRevisions,
    );
    const listeners = this.listeners.get(tx.record.runId);
    for (const event of tx.events) {
      for (const listener of listeners ?? []) listener(event);
    }
    if (tx.wake) {
      for (const wake of this.wakers.get(tx.record.runId) ?? []) wake();
    }
  }

  private waitForWake(runId: string, ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal?.aborted === true) {
        resolve();
        return;
      }
      const set = this.wakers.get(runId) ?? new Set<() => void>();
      this.wakers.set(runId, set);
      const done = () => {
        clearTimeout(timer);
        set.delete(done);
        if (set.size === 0) this.wakers.delete(runId);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      set.add(done);
      signal?.addEventListener("abort", done, { once: true });
    });
  }
}

function toJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function toJsonRecord(value: unknown): Record<string, JsonValue> {
  const json = toJson(value);
  if (json === null || typeof json !== "object" || Array.isArray(json)) {
    throw new Error("JSON Schema of a task is not an object");
  }
  return json;
}

/** The stage that holds the player's variant choice (S4). */
const VARIANT_CHOICE_STAGE = 4;

/** "S3.evaluate" and "S3" are stage 3; anything else has no stage number. */
function stageNumber(type: string): number | undefined {
  const match = /^S(\d+)(?:\.|$)/.exec(type);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

function guideIdOf(value: unknown): string | undefined {
  const id = (value as { metadata?: { guideId?: unknown } } | null | undefined)?.metadata?.guideId;
  return typeof id === "string" ? id : undefined;
}
