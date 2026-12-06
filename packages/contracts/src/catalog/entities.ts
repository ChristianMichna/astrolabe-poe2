import { z } from "zod";
import {
  AscendancyId,
  BaseItemId,
  CharacterClassId,
  ClassificationId,
  CraftingActionId,
  GemId,
  ModId,
  PassiveNodeId,
  StatId,
  StatTranslationId,
  UniqueItemId,
  KeywordId,
} from "../common/ids.js";
import { GameVersion } from "../common/version.js";
import { JsonValue } from "../common/json.js";

/*
 * Canonical catalog entities (Projektplan "Kanonisches Schema").
 * Rules:
 * - ids are internal game ids, references use ids, never names
 * - game classifications (item class, mod generation type, gem kind, node
 *   kind, tags, attributes) are open ClassificationIds from the data release
 * - numbers here are game data; whoever shows them cites a GamedataSource
 * - unknown fields are stripped so an older app can read a newer release
 */

const name = z.string().min(1).describe("Display name in the release's default language");
const nonNegInt = z.int().nonnegative();

/** Path of a file (asset, shard, diff) inside the data release. */
export const ReleasePath = z
  .string()
  .min(1)
  .regex(/^(?!\/)(?!.*\.\.)[\w./-]+$/, "relative path inside the release, no ..")
  .describe("Path relative to the data release root");
export type ReleasePath = z.infer<typeof ReleasePath>;

/** Icon or sprite path inside the data release. */
export const AssetPath = ReleasePath;
export type AssetPath = ReleasePath;

/**
 * Entity fields (JSON pointers, as `FieldChange.path` gives them) that only change how an entity
 * looks or reads in the app, never what it does in the game: a new picture, or a new wording of a
 * gem's description and stat texts (what a gem does is in its stats, which still count), does not
 * touch a guide's choices or numbers, so the patch check of a guide (F-19) does not count it as a
 * change. `*` stands for one array index; a pointer below a listed field counts as that field.
 */
export const PRESENTATION_ONLY_FIELDS: readonly string[] = Object.freeze([
  "/icon",
  "/description",
  "/levels/*/statSetTexts",
]);

/** Whether a changed field (JSON pointer) is one of `PRESENTATION_ONLY_FIELDS` or below one. */
export function isPresentationOnlyField(path: string): boolean {
  const segments = path.split("/");
  return PRESENTATION_ONLY_FIELDS.some((field) => {
    const pattern = field.split("/");
    return (
      segments.length >= pattern.length &&
      pattern.every((p, i) => p === segments[i] || (p === "*" && /^\d+$/.test(segments[i] ?? "")))
    );
  });
}

/** A stat with its roll range. min === max for fixed values. */
export const StatRange = z
  .object({ statId: StatId, min: z.number(), max: z.number() })
  .refine((s) => s.min <= s.max, { message: "min must be <= max", path: ["max"] });
export type StatRange = z.infer<typeof StatRange>;

/** Value of a base property: fixed or a range (e.g. weapon damage). */
export const PropertyValue = z.union([
  z.number(),
  z
    .object({ min: z.number(), max: z.number() })
    .refine((r) => r.min <= r.max, { message: "min must be <= max", path: ["max"] }),
]);
export type PropertyValue = z.infer<typeof PropertyValue>;

export const Requirements = z.object({
  level: nonNegInt.optional(),
  /** Attribute requirement by attribute id from the release. */
  attributes: z.record(ClassificationId, nonNegInt).default({}),
});
export type Requirements = z.infer<typeof Requirements>;

export const BaseItem = z.object({
  id: BaseItemId,
  name,
  itemClass: ClassificationId,
  tags: z.array(ClassificationId),
  requirements: Requirements,
  implicitModIds: z.array(ModId),
  /** Base properties keyed by property id (defences, weapon values …). */
  properties: z.record(z.string().min(1), PropertyValue),
  socketCapacity: nonNegInt.optional(),
  /** Drop level if the source has one; absent rather than guessed. */
  dropLevel: nonNegInt.optional(),
  icon: AssetPath.optional(),
});
export type BaseItem = z.infer<typeof BaseItem>;

export const SpawnWeight = z.object({ tag: ClassificationId, weight: nonNegInt });
export type SpawnWeight = z.infer<typeof SpawnWeight>;

/**
 * A mod line whose stat values could not be resolved from the source. Kept
 * visible instead of silently dropping it or making `stats` look complete.
 */
export const UnresolvedLine = z.object({
  text: z.string().min(1),
  reason: z.enum(["unmatched", "ambiguous", "lossy", "hidden"]),
});
export type UnresolvedLine = z.infer<typeof UnresolvedLine>;

/**
 * One stat group of a mod as the official trade site knows it. `hash` is PoB's trade hash of the
 * group; the site's filter id is `explicit.stat_<hash>` (explicit mods). `min` is the lowest value
 * of the mod's range and only set when the group is a single positive stat (a filter on a
 * multi-value line like "Adds # to #" would need more than one number). Groups without a trade
 * hash are not listed: the app leaves such mods out of a trade search and says so.
 */
export const TradeFilter = z.object({
  hash: z.string().regex(/^\d+$/),
  min: z.number().positive().optional(),
});
export type TradeFilter = z.infer<typeof TradeFilter>;

export const Mod = z.object({
  id: ModId,
  /** Mod families/groups; two mods sharing a group exclude each other. */
  groups: z.array(ClassificationId),
  generationType: ClassificationId,
  /** The same mod can be valid in several domains. */
  domains: z.array(ClassificationId).min(1),
  /** Tier within its family as computed by the pipeline (1 = best); absent if not tiered. */
  tier: z.int().positive().optional(),
  requiredLevel: nonNegInt,
  stats: z.array(StatRange),
  unresolved: z.array(UnresolvedLine).default([]),
  spawnWeights: z.array(SpawnWeight),
  tags: z.array(ClassificationId).default([]),
  /** Rendered text in the default language; source of truth is StatTranslation. */
  text: z.string().optional(),
  /** Trade-site stat groups of the mod (seit 0.55.0); empty in releases made before. */
  tradeFilters: z.array(TradeFilter).default([]),
});
export type Mod = z.infer<typeof Mod>;

export const UniqueModLine = z.object({
  /** Mod id if the release has one for this line. */
  modId: ModId.optional(),
  stats: z.array(StatRange),
  unresolved: z.array(UnresolvedLine).default([]),
  text: z.string().optional(),
  /**
   * For a line that allocates a passive by name ("Allocates <node>"): that node.
   * `stats` is empty for such a line. If the name matches no node (or several),
   * the field is absent and the line stays in `unresolved`.
   */
  allocatesNodeId: PassiveNodeId.optional(),
  /**
   * For a line that grants a skill ("Grants Skill: <name>"): the gem of that
   * skill. `stats` is empty for such a line. If the name matches no gem (or
   * several), the field is absent and the line stays in `unresolved`.
   */
  grantsGemId: GemId.optional(),
  /** Restrict this line to some variants; absent = all variants. */
  variantIds: z.array(z.string().min(1)).optional(),
});
export type UniqueModLine = z.infer<typeof UniqueModLine>;

export const UniqueItem = z.object({
  id: UniqueItemId,
  name,
  baseItemId: BaseItemId,
  mods: z.array(UniqueModLine),
  variants: z.array(z.object({ id: z.string().min(1), name })).default([]),
  introducedIn: GameVersion.optional(),
  dropSources: z.array(z.string().min(1)).default([]),
  icon: AssetPath.optional(),
});
export type UniqueItem = z.infer<typeof UniqueItem>;

/**
 * The game text of one stat set of a gem at one level, as Path of Building renders it with the
 * game's own stat descriptions (e.g. a skill's "Projectile" and "Beam" parts). Like modifier
 * texts these are game data of the release; measured values (damage, cost of a build) still come
 * from Path of Building calculations.
 */
export const GemStatSetText = z.object({
  /** Name of the stat set as the game gives it (often the gem's own name for a single set). */
  label: z.string().min(1).optional(),
  lines: z.array(z.string().min(1)),
});
export type GemStatSetText = z.infer<typeof GemStatSetText>;

export const GemLevel = z.object({
  level: z.int().positive(),
  requirements: Requirements,
  /** Per-level values (cost, reservation, damage …) keyed by stat id. */
  stats: z.record(z.string().min(1), z.number()),
  /** Game texts of the gem's stat sets at this level; empty in releases without them. */
  statSetTexts: z.array(GemStatSetText).default([]),
});
export type GemLevel = z.infer<typeof GemLevel>;

export const Gem = z.object({
  id: GemId,
  name,
  /** Gem kind (skill, support, spirit, meta …) as defined by the release. */
  kind: ClassificationId,
  tags: z.array(ClassificationId),
  /** What the gem does, in the game's words; absent when the release has no text for it. */
  description: z.string().min(1).optional(),
  levels: z.array(GemLevel).min(1),
  /**
   * The gem's tier as the game gives it (contracts 0.70.0). For support gems it names the level of
   * the uncut support gem that can become this gem, so it decides from which area level the gem
   * can be had. Absent in older releases and for gems without a tier.
   */
  gemTier: z.int().positive().optional(),
  qualityStats: z.array(StatRange).default([]),
  /*
   * Support compatibility is not modelled yet: the source has boolean
   * expressions over skill types, not flat tag lists. It gets its own
   * expression schema in a later contract PR.
   */
  icon: AssetPath.optional(),
});
export type Gem = z.infer<typeof Gem>;

/** Point in passive tree units (y grows downwards, as in the source data). */
export const TreePoint = z.object({ x: z.number(), y: z.number() });
export type TreePoint = z.infer<typeof TreePoint>;

/**
 * Curved connection to another node: the shorter circular arc (at most half
 * a circle) around `center` with `radius` tree units, from this node to `to`.
 */
export const PassiveArc = z.object({
  to: PassiveNodeId,
  center: TreePoint,
  radius: z.number().positive(),
});
export type PassiveArc = z.infer<typeof PassiveArc>;

/**
 * Cluster of passive nodes around a common centre, for drawing only. Nodes
 * refer to it by `position.groupId`; `orbitRadii` lists the radii (tree
 * units) of the orbits its nodes sit on. The id is the source's layout index,
 * not a stable game id: builds and guides never reference groups.
 */
export const PassiveGroup = z.object({
  id: z.string().min(1),
  center: TreePoint,
  orbitRadii: z.array(z.number().nonnegative()),
});
export type PassiveGroup = z.infer<typeof PassiveGroup>;

export const PassiveNode = z.object({
  id: PassiveNodeId,
  /** Numeric node id used by Path of Building; secondary to `id`. */
  pobNodeId: nonNegInt.optional(),
  /**
   * The game's own string id of the node (`PassiveSkills.Id`, e.g. for the
   * `.build` export). Read from game data and matched to the PoB node by node
   * id and name; absent when no single table row matched, never guessed.
   * Unique within a release.
   */
  gameId: z.string().min(1).optional(),
  name,
  /** Node kind (small, notable, keystone, jewel socket …) as defined by the release. */
  kind: ClassificationId,
  stats: z.array(z.object({ statId: StatId.optional(), text: z.string().min(1) })),
  /**
   * Stat lines of this node whose values could not be resolved from the source
   * (same meaning as on mods); they also appear in `stats` as text when the
   * source has one.
   */
  unresolved: z.array(UnresolvedLine).default([]),
  position: z.object({
    groupId: z.string().min(1),
    orbit: nonNegInt,
    orbitIndex: nonNegInt,
    /**
     * Absolute point in tree units, derived from the group centre and the
     * release's orbit radii and angles. Absent in releases built before it
     * was added; renderers treat a missing point as an error, never as 0.
     */
    point: TreePoint.optional(),
  }),
  connections: z.array(PassiveNodeId),
  /**
   * Connections drawn as an arc instead of a straight line, in the release's
   * own geometry. Each target also appears in `connections`. Like the source
   * tool, renderers draw no connection into a class start or between
   * different ascendancies; the arc data may still be present for those.
   */
  arcs: z.array(PassiveArc).default([]),
  classStartFor: z.array(CharacterClassId).default([]),
  ascendancyId: AscendancyId.optional(),
  /**
   * The node can only be allocated while ALL of `nodeIds` (catalog ids of passive nodes, resolved
   * by the pipeline) are allocated (PoB: the node's `unlockConstraint`). Such a node can sit in the
   * normal tree without an `ascendancyId`; the source tool refuses it while the unlocking nodes
   * are missing. `ascendancyId` names the ascendancy the constraint belongs to, where PoB gives one.
   */
  unlockedBy: z
    .object({
      ascendancyId: AscendancyId.optional(),
      nodeIds: z.array(PassiveNodeId).min(1),
    })
    .optional(),
  icon: AssetPath.optional(),
});
export type PassiveNode = z.infer<typeof PassiveNode>;

export const CharacterClass = z.object({
  id: CharacterClassId,
  name,
  baseAttributes: z.record(ClassificationId, nonNegInt),
  startNodeId: PassiveNodeId,
  ascendancyIds: z.array(AscendancyId),
});
export type CharacterClass = z.infer<typeof CharacterClass>;

export const Ascendancy = z.object({
  id: AscendancyId,
  name,
  classId: CharacterClassId,
  startNodeId: PassiveNodeId.optional(),
  nodeIds: z.array(PassiveNodeId),
  /**
   * How ascendancy points are unlocked; source ids come from the release.
   * Absent if the source has no data on it.
   */
  pointUnlocks: z
    .array(z.object({ source: ClassificationId, points: z.int().positive() }))
    .optional(),
});
export type Ascendancy = z.infer<typeof Ascendancy>;

/**
 * A game mechanic the game explains in a popup (e.g. an ailment), from its keyword table. The
 * game's texts mark such a word with the keyword's id and the form they show (`[Id|Form]`);
 * Path of Building's texts lose that markup, so `forms` lists every form the release's marked
 * texts use for it, plus the name. `definition` is plain text (markup resolved to the shown form).
 */
export const Keyword = z.object({
  id: KeywordId,
  name,
  definition: z.string().min(1),
  forms: z.array(z.string().min(1)).min(1),
});
export type Keyword = z.infer<typeof Keyword>;

/**
 * Declarative crafting rule ("adds a random mod from pool P, weighted").
 * The op vocabulary and its params are owned by packages/crafting-sim and
 * versioned there; new currencies of a patch should be data only.
 */
export const CraftingRule = z.object({
  op: z.string().min(1),
  params: z.record(z.string(), JsonValue).default({}),
});
export type CraftingRule = z.infer<typeof CraftingRule>;

export const CraftingAction = z.object({
  id: CraftingActionId,
  name,
  /** Action kind (currency, omen, essence, socketable …) as defined by the release. */
  kind: ClassificationId,
  /** The item that is consumed, if the action is an item. */
  itemId: BaseItemId.optional(),
  preconditions: z.array(CraftingRule).default([]),
  effects: z.array(CraftingRule).min(1),
  icon: AssetPath.optional(),
});
export type CraftingAction = z.infer<typeof CraftingAction>;

export const StatTranslation = z
  .object({
    id: StatTranslationId,
    statIds: z.array(StatId).min(1),
    /** BCP 47 language tag. */
    lang: z.string().min(2).max(35),
    variants: z
      .array(
        z.object({
          /** One condition per stat id, same order as statIds. */
          conditions: z.array(
            z.object({
              min: z.number().optional(),
              max: z.number().optional(),
              negated: z.boolean().default(false),
            }),
          ),
          /** Template with {0}, {1} … placeholders. */
          template: z.string().min(1),
          /** Formatter ids per placeholder, defined by the release. */
          formatters: z.array(z.string()).default([]),
        }),
      )
      .min(1),
  })
  .superRefine((t, ctx) => {
    t.variants.forEach((v, i) => {
      if (v.conditions.length !== t.statIds.length) {
        ctx.addIssue({
          code: "custom",
          path: ["variants", i, "conditions"],
          message: "needs one condition per stat id",
        });
      }
    });
  });
export type StatTranslation = z.infer<typeof StatTranslation>;
