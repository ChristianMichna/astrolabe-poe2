/**
 * Recording and replay of a finished Astrolabe run (F-09). A recording holds what a real run
 * decided: the accepted answers of the planning side (what Claude submitted) and what the player
 * did in the app. Replaying it drives a fresh run through all stages S0 to S11 against the real
 * app: the engine measures with PoB again and every gate checks again, only the decisions are
 * fixed. Nothing here is a game number or a game fact; it is the transcript of an earlier run.
 */

export const RECORDING_FORMAT = "astrolabe-run-recording";

export interface RecordedAnswer {
  readonly type: string;
  readonly value: unknown;
}

export interface Recording {
  readonly format: typeof RECORDING_FORMAT;
  readonly version: 1;
  /** The BuildRequest of the recorded run (names its data release). */
  readonly request: { readonly dataReleaseId: string } & Record<string, unknown>;
  /** Accepted answers of the planning side in the order they were accepted. */
  readonly answers: readonly RecordedAnswer[];
  /** Calc profile each calc id cited by an answer was measured with (see `rebindCalcRefs`). */
  readonly calcProfiles?: Readonly<Record<string, string>>;
  /**
   * Cited calc ids whose profile the run does not record (the planner measured them itself with
   * calc_evaluate); they carry the primary profile of the target build, so a replay moves them to
   * the measurement the task offers for it.
   */
  readonly calcProfilesAssumed?: readonly string[];
  /** What the player did in the app (variant choice, answers to questions, ...), in order. */
  readonly interventions: readonly Record<string, unknown>[];
}

/** The parts of a stored run (GET /api/runs/:id) a recording needs. */
export interface RunLike {
  readonly request: { readonly dataReleaseId: string } & Record<string, unknown>;
  readonly phase: string;
  readonly results: Readonly<
    Record<string, { type: string; by: string; value: unknown; at: string }>
  >;
  readonly interventions: readonly { intervention: Record<string, unknown>; at: string }[];
}

/** Builds the recording of a run that finished (`done`); anything else is not a transcript. */
export function buildRecording(run: RunLike): Recording {
  if (run.phase !== "done")
    throw new Error(`only a finished run can be recorded, this one is ${run.phase}`);
  const answers = Object.values(run.results)
    .filter((result) => result.by === "claude")
    .sort((a, b) => a.at.localeCompare(b.at))
    .map(({ type, value }) => ({ type, value }));
  const interventions = [...run.interventions]
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((entry) => entry.intervention)
    // pausing is not part of a decision transcript
    .filter((i) => i["kind"] !== "pause" && i["kind"] !== "resume");
  const { profiles: calcProfiles, assumed } = citedCalcProfiles(run, answers);
  return {
    format: RECORDING_FORMAT,
    version: 1,
    request: run.request,
    answers,
    calcProfiles,
    ...(assumed.length === 0 ? {} : { calcProfilesAssumed: assumed }),
    interventions,
  };
}

/** Calc ids with their profile in a run result: `calcs: { profile: { calcId } }` or `[{ profile, calcId }]`. */
function collectProfiles(value: unknown, into: Map<string, string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectProfiles(item, into);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const record = value as Record<string, unknown>;
  if (typeof record["profile"] === "string" && typeof record["calcId"] === "string") {
    into.set(record["calcId"], record["profile"]);
  }
  for (const [key, item] of Object.entries(record)) {
    if (key === "calcs" && typeof item === "object" && item !== null && !Array.isArray(item)) {
      for (const [profile, outcome] of Object.entries(item)) {
        const id = (outcome as { calcId?: unknown } | null)?.calcId;
        if (typeof id === "string") into.set(id, profile);
      }
    }
    collectProfiles(item, into);
  }
}

/**
 * Profile of every calc id the answers cite, read from what the app measured in the run (the
 * `calcs` of its own results: skeletons, target build, stages, gear). An answer may also cite a
 * measurement the planner took itself with calc_evaluate (not part of the run), whose profile is
 * unknown: it gets the target build's first profile and is listed in `assumed`.
 */
function citedCalcProfiles(
  run: RunLike,
  answers: readonly RecordedAnswer[],
): { profiles: Record<string, string>; assumed: string[] } {
  const byId = new Map<string, string>();
  for (const result of Object.values(run.results)) {
    if (result.by !== "claude") collectProfiles(result.value, byId);
  }
  // The target build names its measurements as `calcs`, in older runs as the value itself.
  const targetValue = run.results["S5.target"]?.value;
  const targetCalcs =
    typeof targetValue === "object" && targetValue !== null
      ? ((targetValue as { calcs?: unknown }).calcs ?? targetValue)
      : undefined;
  const targetProfiles =
    typeof targetCalcs === "object" && targetCalcs !== null && !Array.isArray(targetCalcs)
      ? Object.entries(targetCalcs).flatMap(([profile, outcome]) => {
          const id = (outcome as { calcId?: unknown } | null)?.calcId;
          if (typeof id === "string") byId.set(id, profile);
          return typeof id === "string" ? [profile] : [];
        })
      : [];
  const primary = targetProfiles[0];
  const profiles: Record<string, string> = {};
  const assumed: string[] = [];
  for (const id of calcIdsIn(answers.map((a) => a.value))) {
    const profile = byId.get(id);
    if (profile !== undefined) {
      profiles[id] = profile;
    } else if (primary !== undefined) {
      profiles[id] = primary;
      assumed.push(id);
    } else {
      throw new Error(`an answer cites ${id}, but the run has no measurement of the target build`);
    }
  }
  return { profiles, assumed };
}

const RELEASE_ID = /^poe2-(\d+(?:\.\d+){1,3})\+r(\d+)$/;

/**
 * A recording names the data release it was made on. Another revision of the same game version
 * (poe2-X+r15 -> poe2-X+r19) keeps the game data; the recorded decisions are replayed against it,
 * and every gate still checks each answer (an id the new revision lacks fails visibly). Another
 * game version is another patch: the recording must be made again, never replayed across patches.
 */
export function retargetRecording(recording: Recording, releaseId: string): Recording {
  const recorded = RELEASE_ID.exec(recording.request.dataReleaseId);
  const wanted = RELEASE_ID.exec(releaseId);
  if (recorded === null || wanted === null) {
    throw new Error(
      `cannot compare the recording's release ${recording.request.dataReleaseId} with ${releaseId}`,
    );
  }
  if (recorded[1] !== wanted[1]) {
    throw new Error(
      `run recording is for game version ${recorded[1]}, the installer bundles ${wanted[1]}; record a run on that version`,
    );
  }
  return { ...recording, request: { ...recording.request, dataReleaseId: releaseId } };
}

export type ReplayStep =
  | {
      kind: "task";
      task: { taskId: string; type: string; attempt: number; context?: Record<string, unknown> };
    }
  | { kind: "wait_user"; reason?: unknown; retryAfterSeconds?: number }
  | { kind: "done"; guideId: string }
  | { kind: "failed"; error: { code: string; message: string } };

export interface SubmitOutcome {
  result: "accepted" | "rejected";
  findings?: unknown[];
  next: ReplayStep;
}

/** What the replay needs from the app; the end-to-end check implements it over MCP and HTTP. */
export interface ReplayPort {
  next(): Promise<ReplayStep>;
  submit(task: { taskId: string; attempt: number }, payload: unknown): Promise<SubmitOutcome>;
  /** Posts a recorded player action; `answer` actions get the id of the open question. */
  intervene(intervention: Record<string, unknown>): Promise<void>;
}

/** Calc ids named in a value, in order of first appearance. */
function calcIdsIn(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) calcIdsIn(item, found);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if (key === "calcId" && typeof item === "string") {
        if (!found.includes(item)) found.push(item);
      } else calcIdsIn(item, found);
    }
  }
  return found;
}

function replaceCalcIds(value: unknown, map: ReadonlyMap<string, string>): unknown {
  if (Array.isArray(value)) return value.map((item) => replaceCalcIds(item, map));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === "calcId" && typeof item === "string"
        ? (map.get(item) ?? item)
        : replaceCalcIds(item, map),
    ]),
  );
}

/**
 * The measurements a task offers per calc profile: `calcs` anywhere in its context, as
 * `[{ profile, calcId }]` or `{ profile: { status, calcId } }`. The first one found for a profile (depth first, own `calcs` before children, siblings in key order)
 * wins, so the task's own top-level list comes before nested ones (a stage, a skeleton).
 */
function offeredCalcs(context: unknown): Map<string, string> {
  const offered = new Map<string, string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    for (const [key, item] of Object.entries(value)) {
      if (key === "calcs" && Array.isArray(item)) {
        for (const entry of item as ({ profile?: unknown; calcId?: unknown } | null)[]) {
          if (
            typeof entry === "object" &&
            entry !== null &&
            typeof entry.profile === "string" &&
            typeof entry.calcId === "string" &&
            !offered.has(entry.profile)
          ) {
            offered.set(entry.profile, entry.calcId);
          }
        }
      } else if (key === "calcs" && typeof item === "object" && item !== null) {
        for (const [profile, outcome] of Object.entries(item)) {
          const id = (outcome as { calcId?: unknown } | null)?.calcId;
          if (typeof id === "string" && !offered.has(profile)) offered.set(profile, id);
        }
      }
    }
    for (const item of Object.values(value)) visit(item);
  };
  visit(context);
  return offered;
}

/**
 * A calc id names one measurement of one build, so it differs in every run (the tree search and
 * the item choice give another build). A recorded answer that cites measurements is therefore
 * rebound: the recording says which calc profile each recorded id was measured with
 * (`calcProfiles`), and the id becomes the one this run's task offers for that profile in
 * `context.calcs`. Numbers stay engine numbers; only the reference moves.
 */
export function rebindCalcRefs(
  value: unknown,
  context: Record<string, unknown> | undefined,
  calcProfiles: Readonly<Record<string, string>> = {},
): unknown {
  const recorded = calcIdsIn(value);
  if (recorded.length === 0) return value;
  const perStage = rebindPerStage(value, context, calcProfiles);
  if (perStage !== undefined) return perStage;
  const offered = offeredCalcs(context);
  const map = new Map<string, string>();
  for (const id of recorded) {
    const profile = calcProfiles[id];
    if (profile === undefined) {
      throw new ReplayError(
        `the recording does not say which calc profile ${id} was measured with`,
      );
    }
    const now = offered.get(profile);
    if (now === undefined) {
      throw new ReplayError(`the task offers no measurement for the calc profile ${profile}`);
    }
    map.set(id, now);
  }
  return replaceCalcIds(value, map);
}

/**
 * An answer about several stages (`{ stages: [{ key, … }] }`, e.g. S6.notes) against a task
 * context that lists the same stages with their own `calcs`: each stage's citations are rebound
 * to the measurements of that stage, so "this stage reaches X" still points at this stage. A
 * profile the stage lacks falls back to the first one the task offers. Undefined when the
 * answer or the context has no such stage list.
 */
function rebindPerStage(
  value: unknown,
  context: Record<string, unknown> | undefined,
  calcProfiles: Readonly<Record<string, string>>,
): unknown {
  const answered = (value as { stages?: unknown } | null)?.stages;
  const listed = context?.stages;
  if (!Array.isArray(answered) || !Array.isArray(listed)) return undefined;
  const byKey = new Map<string, unknown>();
  for (const stage of listed) {
    const key = (stage as { key?: unknown } | null)?.key;
    if (typeof key === "string") byKey.set(key, stage);
  }
  if (byKey.size === 0) return undefined;
  return {
    ...(value as Record<string, unknown>),
    stages: answered.map((stage) => {
      const key = (stage as { key?: unknown } | null)?.key;
      const own = typeof key === "string" ? byKey.get(key) : undefined;
      const stageContext =
        own === undefined
          ? context
          : { calcs: (own as { calcs?: unknown }).calcs, fallback: context };
      return rebindCalcRefs(stage, stageContext, calcProfiles);
    }),
  };
}

export class ReplayError extends Error {
  override readonly name = "ReplayError";
}

/** The app is not ready for this player action yet (e.g. variants still being measured): try again later. */
export class ReplayRetry extends Error {
  override readonly name = "ReplayRetry";
}

export interface ReplayResult {
  readonly guideId: string;
  readonly submitted: number;
  readonly interventions: number;
}

export async function replay(
  port: ReplayPort,
  recording: Recording,
  options: { log?: (line: string) => void; timeoutMs?: number } = {},
): Promise<ReplayResult> {
  const log = options.log ?? (() => undefined);
  // The engine reports its own long calculations (tree search) as waiting too, so the limit is a time budget.
  const timeoutMs = options.timeoutMs ?? 4 * 3_600_000;
  const deadline = Date.now() + timeoutMs;
  let answerIndex = 0;
  const used = new Set<number>();
  let interventionIndex = 0;
  let step = await port.next();
  for (;;) {
    switch (step.kind) {
      case "done":
        if (answerIndex !== recording.answers.length) {
          throw new ReplayError(
            `the run finished after ${answerIndex} of ${recording.answers.length} recorded answers`,
          );
        }
        return { guideId: step.guideId, submitted: answerIndex, interventions: interventionIndex };
      case "failed":
        throw new ReplayError(`the run failed: ${step.error.code}: ${step.error.message}`);
      case "wait_user": {
        const intervention = recording.interventions[interventionIndex];
        if (intervention !== undefined) {
          try {
            await port.intervene(intervention);
            interventionIndex += 1;
            log(`player action ${interventionIndex}: ${String(intervention["kind"])}`);
          } catch (error) {
            if (!(error instanceof ReplayRetry) || Date.now() > deadline) throw error;
          }
        } else if (Date.now() > deadline) {
          throw new ReplayError(
            `the run is still waiting after ${String(timeoutMs / 60_000)} minutes (after ${String(answerIndex)} of ${String(recording.answers.length)} answers) and nothing more is recorded for the player`,
          );
        }
        step = await port.next();
        break;
      }
      case "task": {
        // The server may hand out independent tasks (e.g. S9 research and writing) in another
        // order than when recorded, so the answer is the next unused one of the same type.
        const asked = step.task.type;
        const at = recording.answers.findIndex((a, i) => !used.has(i) && a.type === asked);
        const recorded = recording.answers[at];
        if (recorded === undefined) {
          throw new ReplayError(
            `the run asks for ${step.task.type} but the recording has no unused answer for it (${answerIndex} of ${recording.answers.length} answers used)`,
          );
        }
        log(`${step.task.type} (answer ${answerIndex + 1} of ${recording.answers.length})`);
        const outcome = await port.submit(
          step.task,
          rebindCalcRefs(recorded.value, step.task.context, recording.calcProfiles),
        );
        if (outcome.result === "rejected") {
          throw new ReplayError(
            `${step.task.type} was rejected: ${JSON.stringify(outcome.findings ?? []).slice(0, 1500)}`,
          );
        }
        used.add(at);
        answerIndex += 1;
        step = outcome.next;
        break;
      }
    }
  }
}
