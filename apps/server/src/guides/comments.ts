import {
  GuideCommentsView,
  type GuideComment,
  type GuideCommentStatus,
  type GuideSectionInfo,
  GuideVersionsView,
  sectionSlug,
  stageSectionKey,
} from "@astrolabe/contracts/guide";
import { commentEffect, REVISE_PIPELINE_ID, ReviseRound, revisableParts } from "@astrolabe/agents";
import { PublishedGuide } from "@astrolabe/contracts/guide";
import type { RunRecord } from "../engine/run-record.js";
import type { GuideNote } from "../store/run-store.js";

/** Names of the prose sections Claude writes (stage S9); other keys are named from their slug. */
const SECTION_LABELS: Readonly<Record<string, string>> = {
  "S9.summary": "Summary",
  "S9.mechanics": "How it works",
  "S9.playstyle": "Playstyle",
  "S9.atlas": "Endgame",
  "S9.variants": "Variants",
  "S9.faq": "Troubleshooting",
  "S5.gems": "Skill setup",
  "S6.notes": "Stage notes",
  "S5.steer": "Passive tree",
};

/** Prefixes of the detail tasks of S9 (one per stage, gear tier, gear slot and crafting plan). */
const DETAIL_PREFIXES: readonly (readonly [string, string])[] = [
  ["S9.stage-", "Stage"],
  ["S9.tier-", "Gear tier"],
  ["S9.slot-", "Gear slot"],
  ["S9.craft-", "Crafting plan"],
  // A crafting strategy: Claude plans it again and the simulator measures it again.
  ["S8.craft-", "Crafting strategy"],
  // The gear choice of a budget tier: everything built on it is calculated again.
  ["S7.gear-", "Gear choice"],
];

/** Readable name of a section key; the slug words stay as the pipeline wrote them. */
export function sectionLabel(key: string): string {
  const known = SECTION_LABELS[key];
  if (known !== undefined) return known;
  for (const [prefix, name] of DETAIL_PREFIXES) {
    if (key.startsWith(prefix)) return `${name}: ${key.slice(prefix.length).replaceAll("-", " ")}`;
  }
  return key;
}

function statusOf(run: RunRecord, section: string, at: string): GuideCommentStatus {
  const stored = run.results[section];
  // Applied only when the run is done again: validation can still send the section back.
  if (stored !== undefined && Date.parse(stored.at) >= Date.parse(at)) {
    return run.phase === "done" ? "applied" : "working";
  }
  // The player put an earlier version of the guide back after the comment: its change is gone.
  if (run.restores.some((restore) => Date.parse(restore.at) >= Date.parse(at))) return "reverted";
  if (run.phase === "failed") return "failed";
  // A finished run never hands the comment over: the section is gone (a redone choice dropped it).
  if (run.phase === "done") return "failed";
  return run.current?.key === section ? "working" : "queued";
}

/** Why a guide from a file has notes and no comments for Claude. */
export const FILE_GUIDE_NOTES_REASON =
  "This guide came from a file, so Claude has no run to rewrite it in. Your comments are saved as notes on this computer. To have Claude rewrite a section, make the guide yourself.";

/** Sections of the guide document a note can sit on (those the guide page shows a comment button for). */
const NOTE_SECTIONS: readonly string[] = [
  "S9.summary",
  "S5.gems",
  "S9.mechanics",
  "S6.notes",
  "S9.playstyle",
  "S9.atlas",
  "S9.variants",
  "S9.faq",
];

/** The stage keys of a guide document (`progression.stages[].key`); other shapes give none. */
function stageKeys(guide: unknown): string[] {
  const stages = (guide as { progression?: { stages?: unknown } } | null)?.progression?.stages;
  if (!Array.isArray(stages)) return [];
  return stages.flatMap((stage: unknown) => {
    const key = (stage as { key?: unknown } | null)?.key;
    return typeof key === "string" && sectionSlug(key) !== "" ? [key] : [];
  });
}

/**
 * The comment view of a guide that came from a file (example or import): there is no run to work
 * comments off in, so the player's comments are local notes on the sections of the document.
 */
export function buildNotesView(
  guideId: string,
  guide: unknown,
  notes: readonly GuideNote[],
): GuideCommentsView {
  const keys = [...NOTE_SECTIONS, ...stageKeys(guide).map(stageSectionKey)];
  return GuideCommentsView.parse({
    guideId,
    reason: FILE_GUIDE_NOTES_REASON,
    sections: keys.map((key) => ({ key, label: sectionLabel(key), effect: "rewrite" })),
    comments: notes.map((n) => ({
      commentId: n.noteId,
      section: n.section,
      text: n.text,
      ...(n.anchor === undefined ? {} : { anchor: n.anchor }),
      createdAt: n.createdAt,
      status: "note",
    })),
  });
}

/**
 * The commentable sections of a guide and its comments, read from the run that made it. Without a
 * run nothing can be redone (the app uses `buildNotesView` for guides from a file).
 */
export function buildCommentsView(guideId: string, run: RunRecord | undefined): GuideCommentsView {
  if (run === undefined) {
    return GuideCommentsView.parse({
      guideId,
      reason:
        "This guide came from a file, so there is no run to change it. Make the guide yourself to comment on it.",
      sections: [],
      comments: [],
    });
  }
  const comments: GuideComment[] = run.interventions.flatMap(({ intervention, at }) =>
    intervention.kind === "comment"
      ? [
          {
            commentId: intervention.commentId,
            section: intervention.section,
            text: intervention.text,
            ...(intervention.anchor === undefined ? {} : { anchor: intervention.anchor }),
            createdAt: at,
            status: statusOf(run, intervention.section, at),
          },
        ]
      : [],
  );
  if (run.pipelineId === REVISE_PIPELINE_ID) {
    return GuideCommentsView.parse({
      guideId,
      runId: run.runId,
      sections: reviseSections(run, comments),
      comments,
      revisions: run.revisions.length,
    });
  }
  // A section being redone has no stored result for a while; its comments keep it listed.
  const keys = new Set([
    // The tree is chosen by the optimiser, so its section exists before the first comment.
    ...(run.results["S5.tree"] === undefined && run.revisions.length === 0 ? [] : ["S5.steer"]),
    ...Object.keys(run.results).filter((k) => commentEffect(k) !== undefined),
    ...comments.filter((c) => c.status !== "failed").map((c) => c.section),
  ]);
  const sections: GuideSectionInfo[] = [...keys].sort().map((key) => ({
    key,
    label: sectionLabel(key),
    effect: commentEffect(key)?.effect ?? "rewrite",
  }));
  return GuideCommentsView.parse({
    guideId,
    runId: run.runId,
    sections,
    comments,
    revisions: run.revisions.length,
  });
}

/**
 * The parts of a guide from a file Claude can write again: all prose parts of the guide as it is now
 * (or as the open round started from), plus any part a comment already names.
 */
function reviseSections(run: RunRecord, comments: readonly GuideComment[]): GuideSectionInfo[] {
  const round = ReviseRound.safeParse(run.results["S5.revise-round"]?.value);
  const guide = round.success
    ? round.data.base
    : PublishedGuide.safeParse(run.results["S11.guide"]?.value ?? run.revisions.at(-1)).data;
  const parts = guide === undefined ? [] : revisableParts(guide);
  const known = new Set(parts.map((p) => p.key));
  return [
    ...parts.map((p): GuideSectionInfo => ({ key: p.key, label: p.label, effect: "rewrite" })),
    ...[...new Set(comments.map((c) => c.section))]
      .filter((key) => !known.has(key))
      .map((key): GuideSectionInfo => ({ key, label: sectionLabel(key), effect: "rewrite" })),
  ];
}

/** Cut of a version's date: the guide's own `generatedAt`, when it is a date. */
function generatedAt(guide: unknown): string | undefined {
  const value = (guide as { metadata?: { generatedAt?: unknown } } | null)?.metadata?.generatedAt;
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : undefined;
}

/**
 * The versions of a guide a run made, newest first: the revisions that comments or restores
 * replaced and the one the guide shows now. `kept` names the revisions whose run results were kept
 * (the ones that can be put back) and what replaced each.
 */
export function buildVersionsView(
  guideId: string,
  run: RunRecord | undefined,
  kept: ReadonlyMap<number, string>,
  original?: { readonly generatedAt?: string; readonly differs: boolean },
): GuideVersionsView {
  if (run === undefined) return GuideVersionsView.parse({ guideId, versions: [] });
  const earlier = run.revisions.map((guide, revision) => {
    const createdAt = generatedAt(guide);
    const replacedBy = kept.get(revision);
    return {
      revision,
      current: false,
      ...(createdAt === undefined ? {} : { createdAt }),
      ...(replacedBy === undefined ? {} : { replacedBy }),
      restorable: kept.has(revision),
    };
  });
  const currentAt = generatedAt(run.results["S11.guide"]?.value);
  const versions = [
    ...earlier,
    {
      revision: run.revisions.length,
      current: true,
      ...(currentAt === undefined ? {} : { createdAt: currentAt }),
      restorable: false,
    },
  ].reverse();
  return GuideVersionsView.parse({
    guideId,
    versions,
    ...(original === undefined ? {} : { original }),
    ...(run.phase === "done"
      ? {}
      : {
          restoreBlocked:
            "A comment is still open: Claude has not finished it. A version can be put back anyway; the open comment is then dropped.",
        }),
  });
}
