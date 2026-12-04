import type {
  CalcOutcome,
  ItemSpec,
  ProgressionStage,
  RespecDeclined,
  RespecDeclineReason,
  RespecSkipReason,
  RichText,
} from "@astrolabe/contracts/build";
import type { CalcRef, EntityRef } from "@astrolabe/contracts/common";
import { furtherReading, withoutCitations, type PublishedGuide } from "@astrolabe/contracts/guide";

/** What the exporter cannot know itself: catalog names and numbers of stored calculations. */
export interface MarkdownResolvers {
  /** Display name of a catalog entity; undefined if the catalog does not know it. */
  entityName(ref: EntityRef): string | undefined;
  /** Value of a stored calculation's stat; undefined if the calculation or stat is unknown. */
  statValue(ref: CalcRef): number | undefined;
}

type Measured<T> =
  | { status: "ok"; value: T }
  | { status: "uncalibrated"; reason: string }
  | { status: "failed"; error: { code: string; message: string } };

/** Why a stage's respec check is missing, as said in its respec line. */
const RESPEC_SKIP_TEXT: Readonly<Record<RespecSkipReason, string>> = {
  evaluation_failed: "Path of Building could not calculate the re-pick",
  evaluation_budget: "the evaluation budget ran out",
};

/** Why a measured respec was turned down, as said in the stage's declined-respec line. */
const RESPEC_DECLINE_TEXT: Readonly<Record<RespecDeclineReason, string>> = {
  gain_below_threshold: "the gain stays below the threshold for this stage",
  score_not_better: "the re-pick does not improve the overall score",
  adds_floor_violation: "the re-pick misses a minimum the current tree meets",
  refund_too_large: "the re-pick would refund more points than allowed",
};

/**
 * Text from a web page (a title or topic) as plain Markdown on one line: runs of whitespace become
 * one space and every ASCII punctuation mark is escaped, so no code span, link, emphasis or HTML
 * can start in it.
 */
const plainText = (value: string): string =>
  value
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[!-/:-@[-`{-~]/g, (c) => `\\${c}`);

/** A link as Markdown link target: characters that would end it are percent-encoded. */
const linkTarget = (url: string): string =>
  url.replace(/[()<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The guide as Markdown. Nothing is made up: a reference the resolvers cannot answer makes the
 * export fail with all of them listed, instead of printing a gap or a guess.
 */
export function guideToMarkdown(guide: PublishedGuide, resolve: MarkdownResolvers): string {
  const missing: string[] = [];
  const name = (ref: EntityRef): string => {
    const n = resolve.entityName(ref);
    if (n === undefined) missing.push(`${ref.kind}:${ref.id}`);
    return n ?? ref.id;
  };
  /** A stat of a stored calculation; an unknown one is listed as unresolved. */
  const stat = (ref: CalcRef): string => {
    const v = resolve.statValue(ref);
    if (v === undefined) missing.push(`calc:${ref.calcId}/${ref.stat}`);
    return v === undefined ? ref.stat : formatNumber(v);
  };
  const text = (t: RichText): string =>
    withoutCitations(t)
      .map((seg) => {
        if (seg.type === "text") return seg.text;
        if (seg.type === "entity") return name(seg.ref);
        // The text does not cite the research; the pages are listed under Further reading.
        if (seg.type === "source") return "";
        return stat(seg.ref);
      })
      .join("");
  const measured = <T>(m: Measured<T>, show: (v: T) => string): string =>
    m.status === "ok"
      ? show(m.value)
      : m.status === "uncalibrated"
        ? `uncalibrated (${m.reason})`
        : `failed (${m.error.message})`;
  const price = (m: Measured<{ amount: number; currencyItemId: string }>): string =>
    measured(
      m,
      (v) => `${formatNumber(v.amount)} ${name({ kind: "baseItem", id: v.currencyItemId })}`,
    );
  const outcome = (c: CalcOutcome | undefined, profile: string, metric: string): string => {
    if (c === undefined) {
      missing.push(`calcProfile:${profile}`);
      return profile;
    }
    return c.status === "ok"
      ? stat({ calcId: c.calcId, stat: metric })
      : `failed (${c.error.message})`;
  };
  /**
   * A respec the stage measured and the rule turned down: why, which nodes it would have
   * refunded, the metric of both trees per calc profile and the derived gain with its formula.
   */
  const declinedRespec = (st: ProgressionStage, d: RespecDeclined): string => {
    const reasons = d.reasons.map((r) => RESPEC_DECLINE_TEXT[r]).join("; ");
    const refunds = d.refunds.map((id) => name({ kind: "passiveNode", id })).join(", ");
    const compared = Object.entries(d.alternative.calcs)
      .map(
        ([profile, alt]) =>
          `${profile}: this stage ${outcome(st.calcs[profile], profile, d.metric)}, re-pick ${outcome(alt, profile, d.metric)}`,
      )
      .join("; ");
    const gain =
      d.gain.status === "ok"
        ? `${signedPercent(d.gain.value)} (derived, ${d.gain.source.formula} ${d.gain.source.formulaVersion})`
        : measured(d.gain, signedPercent);
    return (
      `Respec considered but this stage keeps the previous tree: ${reasons}. ` +
      `The re-pick would have refunded ${refunds}. ` +
      `${d.metric} from Path of Building: ${compared}. Gain of the re-pick on ${d.metric}: ${gain}.`
    );
  };
  const out: string[] = [];
  const h = (level: number, title: string): void => void out.push(`${"#".repeat(level)} ${title}`);
  const para = (t: RichText): void => void out.push(text(t));
  const bullets = (items: readonly RichText[]): void =>
    void out.push(items.map((i) => `- ${text(i)}`).join("\n"));

  const s = guide.summary;
  h(1, `${name({ kind: "gem", id: s.mainSkillId })} guide`);
  out.push(
    `Class ${name({ kind: "characterClass", id: s.classId })}, ${name({ kind: "ascendancy", id: s.ascendancyId })}. ` +
      `Revision ${String(guide.metadata.revision)}, data release ${guide.metadata.dataReleaseId}, PoB ${guide.metadata.pobVersion}.`,
  );
  h(2, "Summary");
  para(s.playstyle);
  para(s.scalingAxes);
  h(3, "Strengths");
  bullets(s.strengths);
  h(3, "Weaknesses");
  bullets(s.weaknesses);

  h(2, "How it works");
  para(guide.mechanics.explanation);
  for (const d of guide.mechanics.decisions) {
    out.push(`- ${d.subject === undefined ? "" : `**${name(d.subject)}**: `}${text(d.reason)}`);
  }

  h(2, "Progression");
  for (const [i, st] of guide.progression.stages.entries()) {
    h(3, `${st.label} (levels ${String(st.levelRange[0])}–${String(st.levelRange[1])})`);
    const respec =
      st.respecs.length === 0
        ? i === 0
          ? `**Respec:** none.`
          : `**Respec:** none, this stage only adds points to the previous tree.`
        : `**Respec:** refund ${String(st.respecs.length)} point${st.respecs.length === 1 ? "" : "s"}${
            st.respecCost === undefined ? "" : `, cost ${price(st.respecCost)}`
          }.`;
    // A check that could not run is said, so the stage does not read as checked.
    out.push(
      st.respecSkipped === undefined
        ? respec
        : `${respec} Respec check could not be calculated for this stage (${RESPEC_SKIP_TEXT[st.respecSkipped]}).`,
    );
    if (st.respecDeclined !== undefined) out.push(declinedRespec(st, st.respecDeclined));
    bullets(st.tasks);
    if (st.dangers.length > 0) {
      out.push("**Dangers**");
      bullets(st.dangers);
    }
  }

  const itemName = (item: ItemSpec): string =>
    item.kind === "unique"
      ? name({ kind: "uniqueItem", id: item.uniqueId })
      : `rare ${name({ kind: "baseItem", id: item.baseItemId })}`;
  h(2, "Gear");
  for (const tier of guide.gear.tiers) {
    h(3, tier.budgetTier);
    for (const sl of tier.slots) {
      const target = itemName(sl.target);
      out.push(
        `- **${sl.slot}** (${sl.priority}, ${sl.acquisition}): ${target}, cost ${price(sl.cost)}`,
      );
    }
    const next = tier.nextUpgrades;
    if (next === undefined) continue;
    out.push("**What to improve next**");
    if (next.status === "unavailable") {
      out.push(`No list for this tier: ${next.reason}`);
      continue;
    }
    out.push(
      next.entries
        .map((u, i) => {
          const deltas = measured(u.deltas, (d) =>
            next.metrics.map((m) => `${m} ${signed(d[m])}`).join(", "),
          );
          const together = u.candidate.with
            .map((w) =>
              w.item === undefined ? `${w.slot} left empty` : `${w.slot}: ${itemName(w.item)}`,
            )
            .join(", ");
          return (
            `${String(i + 1)}. **${u.slot}**: ${u.candidate.item === undefined ? "left empty" : itemName(u.candidate.item)}` +
            `${together === "" ? "" : ` together with ${together}`} (from ${u.candidate.fromTier})` +
            `${u.notAnUpgrade ? ", not an upgrade for this tier" : ""}; ` +
            `gain per cost ${measured(u.gainPerCost, formatRatio)}; gain ${measured(u.gain, formatRatio)}; ` +
            `change ${deltas}; cost ${price(u.price)}` +
            (u.unsupportedLines.length === 0
              ? ""
              : `; not calculated by Path of Building: ${u.unsupportedLines.join(" / ")}`)
          );
        })
        .join("\n"),
    );
    if (next.notMeasured !== undefined) {
      out.push(
        `${String(next.notMeasured)} more candidate(s) ranked lower in the screen and were not measured.`,
      );
    }
  }

  if (guide.crafting.length > 0) {
    h(2, "Crafting");
    for (const plan of guide.crafting) {
      h(3, plan.slot);
      for (const step of plan.steps) {
        out.push(
          `${String(step.order + 1)}. ${text(step.goal)} (step check passed ${measured(step.successChance, percent)})`,
        );
      }
      out.push(
        `Chance of the whole plan (derived from the simulation): ${plan.successChance === undefined ? "not available (older guide)" : measured(plan.successChance, percent)}; expected attempts: ${plan.expectedAttempts === undefined ? "not available (older guide)" : measured(plan.expectedAttempts, (v) => formatNumber(v))}`,
      );
      out.push(`Expected total: ${price(plan.expectedTotal)}`);
      if (plan.fallback !== undefined) para(plan.fallback);
    }
  }

  h(2, "Playstyle");
  para(guide.playstyle.rotation);
  para(guide.playstyle.mapping);
  para(guide.playstyle.bossing);
  para(guide.playstyle.positioning);

  h(2, "Atlas");
  para(guide.atlas.strategy);

  if (guide.variants.length > 0) {
    h(2, "Variants");
    for (const v of guide.variants) out.push(`- **${v.kind}**: ${text(v.explanation)}`);
  }
  if (guide.faq.length > 0) {
    h(2, "Troubleshooting");
    for (const f of guide.faq) {
      out.push(`**${text(f.question)}**`);
      para(f.answer);
      if (f.checklist.length > 0) bullets(f.checklist);
    }
  }

  const reading = furtherReading(guide.research);
  if (reading.length > 0) {
    h(2, "Further reading");
    out.push(
      reading
        .map(
          (l) =>
            `- [${plainText(l.title)}](${linkTarget(l.url)}): ${l.topics.map(plainText).join(", ")}`,
        )
        .join("\n"),
    );
  }

  if (missing.length > 0) {
    throw new Error(
      `The guide cannot be exported: ${String(missing.length)} reference(s) could not be resolved: ${[...new Set(missing)].join(", ")}`,
    );
  }
  return `${out.join("\n\n")}\n`;
}

/** A chance as a percentage; a real value that rounds to zero is shown as "< 0.1%", never as 0. */
function percent(chance: number): string {
  const p = chance * 100;
  return p > 0 && p < 0.1 ? "< 0.1%" : `${formatNumber(p)}%`;
}

/**
 * A relative change as a signed percentage, like `percent`: a real value that rounds to zero is
 * shown as "< +0.1%" or "> -0.1%", never as 0.
 */
function signedPercent(ratio: number): string {
  const p = ratio * 100;
  if (p > 0 && p < 0.1) return "< +0.1%";
  if (p < 0 && p > -0.1) return "> -0.1%";
  return `${p > 0 ? "+" : ""}${formatNumber(p)}%`;
}

function formatNumber(n: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(n);
}

/** A ratio with three significant digits, so a small gain per cost never reads as 0. */
function formatRatio(n: number): string {
  return new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 }).format(n);
}

/** A delta with its sign; a metric the contract promised but the value lacks is said so. */
function signed(n: number | undefined): string {
  if (n === undefined) return "not measured";
  return `${n > 0 ? "+" : ""}${formatRatio(n)}`;
}
