import { z } from "zod";
import { GamePatchNotice, parseDataReleaseId } from "@astrolabe/contracts";

export const watchConfigSchema = z
  .object({
    $comment: z.string().optional(),
    /** "owner/name" of the upstream Path of Building repository. */
    pobRepo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
    /** File that pins the PoB commit, relative to the repository root. */
    pinFile: z.string().min(1),
    /** Regular expression with one group that captures the pinned 40-character commit. */
    pinPattern: z.string().min(1),
    /** Every request ends as an error after this long. */
    requestTimeoutSeconds: z.int().positive(),
    /** Where the watcher publishes the game patch notice for the app (contract GamePatchNotice). */
    notice: z
      .object({
        $comment: z.string().optional(),
        /** Tag of the pre-release that carries the notice; never a data release tag. */
        releaseTag: z
          .string()
          .regex(/^[a-z][a-z0-9-]*$/)
          .refine((t) => !t.startsWith("data-"), { message: "must not be a data release tag" }),
        assetName: z.string().regex(/^[a-z][a-z0-9-]*\.json$/),
        /** The notice is uploaded again at least this often even when nothing changed. */
        refreshHours: z.int().positive(),
      })
      .strict(),
  })
  .strict();
export type WatchConfig = z.infer<typeof watchConfigSchema>;

/** The commit pinned in the pin file; throws when the file does not contain exactly one pin. */
export function readPinnedCommit(pinFileText: string, pattern: string): string {
  const matches = [...pinFileText.matchAll(new RegExp(pattern, "g"))];
  const sha = matches[0]?.[1];
  if (matches.length !== 1 || sha === undefined || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(
      `The pin file has ${String(matches.length)} matches for the PoB pin, expected exactly one commit`,
    );
  }
  return sha;
}

/**
 * The pin file with the PoB commit replaced by `sha`. Whatever follows the pin on its line as a
 * shell comment is replaced by `note`, so the line keeps naming the release it pins. Throws when the
 * file does not contain exactly one pin, or for a malformed commit or note.
 */
export function bumpPin(pinFileText: string, pattern: string, sha: string, note: string): string {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`Not a 40-character commit: ${sha}`);
  if (/[\r\n]/.test(note) || note.trim() === "") throw new Error("The pin note must be one line");
  readPinnedCommit(pinFileText, pattern);
  const pin = new RegExp(pattern);
  const lines = pinFileText.split("\n");
  const index = lines.findIndex((line) => pin.test(line));
  const line = lines[index];
  const match = line === undefined ? null : pin.exec(line);
  const old = match?.[1];
  if (line === undefined || match === null || old === undefined) {
    throw new Error("The PoB pin is not on a line of its own");
  }
  const end = match.index + match[0].length;
  const pinned = line.slice(0, end).replace(old, sha);
  const rest = line.slice(end);
  const padding = /^\s*/.exec(rest)?.[0] ?? "";
  lines[index] = `${pinned}${padding === "" ? "   " : padding}# ${note}`;
  return lines.join("\n");
}

/** Line comment of a bumped pin: which PoB release it is, in the words the file used so far. */
export const pinNote = (tag: string): string => `PoB-PoE2 release ${tag} = what players run`;

/** Name of the branch the watcher prepares for a PoB release; one per release, so reruns find it. */
export const bumpBranchFor = (tag: string): string => `pob-bump/${tag}`;

/** What the workflow needs to prepare a bump: absent when the pin already is the latest release. */
export interface BumpPlan {
  tag: string;
  sha: string;
  branch: string;
}

/**
 * True when the latest PoB release is not the pinned commit and the pin is not already past it. A
 * pin on a development commit after the latest release (`pinnedAhead`) waits for the next release
 * instead of being bumped back to the older one.
 */
export function hasNewPobRelease(pob: WatchInput["pob"]): boolean {
  return pob.latestSha !== pob.pinnedSha && pob.pinnedAhead !== true;
}

export function bumpPlanOf(input: WatchInput): BumpPlan | undefined {
  if (!hasNewPobRelease(input.pob)) return undefined;
  return {
    tag: input.pob.latestTag,
    sha: input.pob.latestSha,
    branch: bumpBranchFor(input.pob.latestTag),
  };
}

export interface WatchInput {
  /** Game version the update server announces now, e.g. "0.5.5.10". */
  gamePatch: string;
  /** Game versions of the published data releases. */
  dataGameVersions: readonly string[];
  pob: {
    pinnedSha: string;
    latestTag: string;
    latestSha: string;
    /** The pinned commit is a descendant of the latest release's commit (a dev-branch pin). */
    pinnedAhead?: boolean;
  };
}

export type WatchFindingKind = "new-game-patch" | "new-pob-release";

export interface WatchFinding {
  kind: WatchFindingKind;
  title: string;
  /** What to do next, in order. */
  steps: string[];
}

export interface WatchReport {
  gamePatch: string;
  latestPobTag: string;
  findings: WatchFinding[];
  /**
   * True when a new game patch is out and PoB-PoE2 has no release newer than the pinned one. The
   * watcher cannot tell whether the pinned release already covers the new patch (a pin bumped
   * earlier, a fix release for the old patch), so a person reads the release notes: if they do not
   * cover it, the app stays in catalog-only mode for the patch (project plan, "Grenzen und Umgang
   * damit").
   */
  needsPobCheck: boolean;
}

/** Decides what the hourly watcher reports; pure, so every case is tested. */
export function decide(input: WatchInput): WatchReport {
  const newGamePatch = !input.dataGameVersions.includes(input.gamePatch);
  const newPob = hasNewPobRelease(input.pob);
  const findings: WatchFinding[] = [];
  if (newPob) {
    findings.push({
      kind: "new-pob-release",
      title: `New PoB-PoE2 release ${input.pob.latestTag}`,
      steps: [
        `The watcher prepares branch ${bumpBranchFor(input.pob.latestTag)}: POB_REF bumped to ${input.pob.latestSha} (release ${input.pob.latestTag}) and the golden builds re-recorded with it, with a table of every value that moved. Review that table against the PoB release notes and merge the pull request (or open one from the branch).`,
        newGamePatch
          ? `Then run the "Data release" workflow with game-version ${input.gamePatch}.`
          : 'Then run the "Data release" workflow with the next revision of the current game version.',
      ],
    });
  }
  if (newGamePatch) {
    findings.push({
      kind: "new-game-patch",
      title: `New game patch ${input.gamePatch} has no data release`,
      steps: newPob
        ? [`Publish a data release for ${input.gamePatch} after the PoB bump above.`]
        : [
            `PoB-PoE2 has no release newer than the pinned ${input.pob.latestTag}. Check its release notes: do they cover game patch ${input.gamePatch}?`,
            `If yes (for example the pin was raised for this patch already), run the "Data release" workflow with game-version ${input.gamePatch}.`,
            "If no, do not publish a data release for the patch as complete: the app stays in catalog-only mode for it until PoB catches up. This check runs hourly.",
          ],
    });
  }
  return {
    gamePatch: input.gamePatch,
    latestPobTag: input.pob.latestTag,
    findings,
    needsPobCheck: newGamePatch && !newPob,
  };
}

export function renderReport(report: WatchReport): string {
  if (report.findings.length === 0) {
    return `Up to date: game patch ${report.gamePatch} has a data release and the pinned PoB is ${report.latestPobTag}.\n`;
  }
  const lines = [
    `Game patch ${report.gamePatch}, latest PoB-PoE2 release ${report.latestPobTag}.`,
    "",
  ];
  for (const f of report.findings) {
    lines.push(`### ${f.title}`, ...f.steps.map((s, i) => `${String(i + 1)}. ${s}`), "");
  }
  if (report.needsPobCheck) {
    lines.push("**Catalog-only for the new patch unless PoB already covers it.**", "");
  }
  return lines.join("\n");
}

/** Exit code of the command: 0 nothing to do, 3 something to do (errors exit 1 on their own). */
export const EXIT_NOTHING_TO_DO = 0;
export const EXIT_SOMETHING_TO_DO = 3;
export const exitCodeFor = (report: WatchReport): number =>
  report.findings.length > 0 ? EXIT_SOMETHING_TO_DO : EXIT_NOTHING_TO_DO;

/** Orders data release ids by game version (numeric, per part), then revision. */
function compareReleaseIds(a: string, b: string): number {
  const x = parseDataReleaseId(a);
  const y = parseDataReleaseId(b);
  const xs = x.gameVersion.split(".").map(Number);
  const ys = y.gameVersion.split(".").map(Number);
  for (let i = 0; i < Math.max(xs.length, ys.length); i += 1) {
    const diff = (xs[i] ?? 0) - (ys[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return x.revision - y.revision;
}

const newest = (ids: readonly string[]): string | undefined =>
  ids.reduce<string | undefined>(
    (best, id) => (best === undefined || compareReleaseIds(id, best) > 0 ? id : best),
    undefined,
  );

export interface NoticeInput {
  gamePatch: string;
  /** Ids of the published data releases. */
  dataReleaseIds: readonly string[];
  pob: WatchInput["pob"];
  checkedAt: string;
}

/**
 * The notice the app reads (contract GamePatchNotice): which patch is out and whether the data
 * releases cover it. Same rule as `decide`; validated against the contract, so a broken notice
 * fails the watcher instead of reaching the app.
 */
export function patchNoticeOf(input: NoticeInput): GamePatchNotice {
  const forPatch = newest(
    input.dataReleaseIds.filter((id) => parseDataReleaseId(id).gameVersion === input.gamePatch),
  );
  const latest = newest(input.dataReleaseIds);
  const newPob = hasNewPobRelease(input.pob);
  return GamePatchNotice.parse({
    schemaVersion: 1,
    checkedAt: input.checkedAt,
    gamePatch: input.gamePatch,
    state: forPatch !== undefined ? "covered" : newPob ? "awaiting-data-release" : "awaiting-pob",
    ...(forPatch === undefined ? {} : { dataReleaseForPatch: forPatch }),
    ...(latest === undefined ? {} : { latestDataRelease: latest }),
    latestPobRelease: input.pob.latestTag,
  });
}
