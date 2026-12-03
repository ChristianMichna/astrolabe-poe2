import { z } from "zod";
import { CalcResult } from "../calc/result.js";
import { PropertyValue, ReleasePath, Requirements, TradeFilter } from "../catalog/entities.js";
import { ClassificationId, UniqueItemId } from "../common/ids.js";
import { DataReleaseId, IsoDateTime } from "../common/version.js";
import { BudgetTierId } from "../build/request.js";
import { PublishedGuide } from "./document.js";

/** One modifier line of an item card; `text` is absent when the catalog has no text for it. */
export const GuideItemLine = z.object({
  modId: z.string().min(1).optional(),
  text: z.string().min(1).optional(),
  /** Generation type id of the mod (prefix, suffix …); absent for implicits and unique lines. */
  generationType: ClassificationId.optional(),
  /** Tier within the mod family (1 = best), as the catalog gives it. */
  tier: z.int().positive().optional(),
  /**
   * Trade-site stat groups of the line's mod (seit 0.55.0), so the app can build a trade search;
   * absent when the mod has none or in views built before contracts 0.55.0.
   */
  tradeFilters: z.array(TradeFilter).optional(),
});
export type GuideItemLine = z.infer<typeof GuideItemLine>;

/**
 * An item of the gear plan as the catalog describes it: names and modifier texts come from the
 * catalog the server runs with, never from the guide text.
 */
export const GuideItemCard = z.object({
  kind: z.enum(["unique", "crafted"]),
  /** Rarity id of a crafted item as the guide gives it; absent for a unique. */
  rarityId: ClassificationId.optional(),
  /** Display name of that rarity from the release; absent when the release does not know the id. */
  rarityName: z.string().min(1).optional(),
  /** Unique item name; absent for crafted items. */
  name: z.string().min(1).optional(),
  /**
   * Catalog id of the unique (seit 0.54.0), so the app can ask for its market price; absent for
   * crafted items and in views built before contracts 0.54.0.
   */
  uniqueId: UniqueItemId.optional(),
  baseName: z.string().min(1),
  /**
   * Inventory image of the item as a path inside the data release the
   * server runs with; the server serves it at `/api/release-assets/<icon>`. A unique gets its own
   * image only, a crafted item the image of its base. Absent when the release has no image for
   * the item; the app then shows its own slot icon.
   */
  icon: ReleasePath.optional(),
  itemClass: ClassificationId,
  /**
   * Properties of the base item by property id, as the catalog has them (weapon damage, attack
   * rate, defences …). These are the base's values: local modifiers of the item change them, and
   * the item's own values would be a Path of Building number. The app labels them as base values
   * on an item with modifiers. Absent in views built before contracts 0.38.0.
   */
  baseProperties: z.record(z.string().min(1), PropertyValue).optional(),
  /**
   * Requirements of the base item from the catalog. Only for crafted items, and only the base's:
   * modifiers and uniques can require more, and the catalog keeps neither as a requirement.
   */
  baseRequirements: Requirements.optional(),
  /** Name of the unique's variant whose lines the card shows; absent for one without variants. */
  variantName: z.string().min(1).optional(),
  /**
   * True when the unique has variants but none is chosen (a mention in the text): the card shows
   * only the lines all variants share.
   */
  variantLinesOmitted: z.boolean().optional(),
  implicits: z.array(GuideItemLine),
  explicits: z.array(GuideItemLine),
});
export type GuideItemCard = z.infer<typeof GuideItemCard>;

/** The items of one gear slot; `null` where the catalog does not know the item (see `unresolved`). */
export const GuideGearEntry = z.object({
  budgetTier: BudgetTierId,
  slot: z.string().min(1),
  target: GuideItemCard.nullable(),
  minimum: GuideItemCard.nullable().optional(),
  alternatives: z.array(GuideItemCard.nullable()),
});
export type GuideGearEntry = z.infer<typeof GuideGearEntry>;

/** How a guide of an older data release is shown with the running catalog (see `GuideView`). */
export const GuideCarriedOver = z.object({
  /** The release the guide was built with (`GuideMetadata.dataReleaseId`). */
  fromReleaseId: DataReleaseId,
  /** Verdict of the patch check; `broken` (an id is gone) never carries a guide over. */
  verdict: z.enum(["unaffected", "needs-recalc"]),
  /** When the patch check was made. */
  checkedAt: IsoDateTime,
});
export type GuideCarriedOver = z.infer<typeof GuideCarriedOver>;

/**
 * What the app shows when the reader points at an entity named in the guide (a hover card, as
 * community guides do). Everything comes from the catalog the server runs with; nothing is
 * written by hand. Where the catalog has no text, a card says so (`untranslated`, or an item
 * line without `text`) instead of showing raw ids.
 */
export const GuideEntityCard = z.discriminatedUnion("kind", [
  /**
   * A base item (as a plain drop: the release's first rarity, no modifiers) or a unique item. A
   * base item that is the item of a crafting action (a currency) gets a `craftingAction` card.
   */
  z.object({ kind: z.literal("item"), item: GuideItemCard }),
  z.object({
    kind: z.literal("gem"),
    name: z.string().min(1),
    /** Gem kind (skill, support, spirit …) as the release names it. */
    gemKind: ClassificationId,
    tags: z.array(ClassificationId),
    /**
     * The highest level the plan's skill setups (progression stages) use the gem at; the gem's
     * first level when they set none or a level the gem does not have.
     */
    level: z.int().positive(),
    /** True when `level` comes from the guide's plan, false when it is the gem's first level. */
    levelFromGuide: z.boolean(),
    requirements: Requirements,
    /** The gem's description from the release; absent while the release has none. */
    description: z.string().min(1).optional(),
    /**
     * Effect lines at `level` as the release renders them, per stat set of the skill (a skill can
     * have several parts, e.g. a projectile and a beam, each with its label); empty while the
     * release has none.
     */
    statSets: z
      .array(z.object({ label: z.string().min(1).optional(), lines: z.array(z.string().min(1)) }))
      .default([]),
    /** Stats of that level the release has no text for; shown as a count, never as raw ids. */
    untranslated: z.int().nonnegative().default(0),
    icon: ReleasePath.optional(),
  }),
  z.object({
    kind: z.literal("passiveNode"),
    name: z.string().min(1),
    /** Node kind (small, notable, keystone …) as defined by the release. */
    nodeKind: ClassificationId,
    lines: z.array(z.string().min(1)),
    /** Name of the ascendancy the node belongs to, if any. */
    ascendancyName: z.string().min(1).optional(),
    /** Path of Building's numeric node id, to find the node's icon in the tree icon atlas. */
    pobNodeId: z.int().nonnegative().optional(),
  }),
  z.object({
    kind: z.literal("mod"),
    lines: z.array(z.string().min(1)),
    generationType: ClassificationId,
    tier: z.int().positive().optional(),
    requiredLevel: z.int().nonnegative(),
    /** Greater than 0 when the release has no text for the mod: its number of stats (at least 1). */
    untranslated: z.int().nonnegative().default(0),
  }),
  z.object({
    kind: z.literal("ascendancy"),
    name: z.string().min(1),
    className: z.string().min(1).optional(),
    /**
     * The ascendancy's nodes with their kind, in catalog order; the app picks which it lists.
     * `id` is the node's catalog id: `GuideView.entities` then also holds the node's own card
     * (`passiveNode:<id>`), so the app can open it from the ascendancy card.
     */
    nodes: z.array(
      z.object({
        id: z.string().min(1).optional(),
        name: z.string().min(1),
        nodeKind: ClassificationId,
      }),
    ),
  }),
  z.object({
    kind: z.literal("craftingAction"),
    name: z.string().min(1),
    /** Action kind (currency, omen, essence …) as defined by the release. */
    actionKind: ClassificationId,
    icon: ReleasePath.optional(),
  }),
  z.object({ kind: z.literal("characterClass"), name: z.string().min(1) }),
  /** A game mechanic with the game's own explanation (contracts 0.44.0). */
  z.object({
    kind: z.literal("keyword"),
    name: z.string().min(1),
    definition: z.string().min(1),
  }),
]);
export type GuideEntityCard = z.infer<typeof GuideEntityCard>;

/**
 * A stored guide with everything the app window needs to show it (server:
 * GET /api/guides/:guideId/view): the display names of the catalog entities it refers to and
 * the stored calculation results behind its numbers. Nothing here is made up: a name or result
 * the server does not have is listed in `unresolved` and stays absent.
 */
export const GuideView = z
  .object({
    guide: PublishedGuide,
    /** The data release the server (and so the catalog behind `names`) runs with. */
    catalogReleaseId: DataReleaseId,
    /**
     * The guide was built with `catalogReleaseId`. When false, names, gear and the tree are only
     * resolved with the running catalog if `carriedOver` is set (a patch check showed every id
     * still exists); otherwise every catalog reference is in `unresolved` and the guide needs
     * revalidation (the same id could mean something else in another release). Results carry
     * their own release and stay.
     */
    current: z.boolean(),
    /**
     * Set only when `current` is false and the stored patch check (F-19) of this guide revision
     * against `catalogReleaseId` removed no id the guide uses: names, gear cards and the
     * tree then come from the running catalog. `needs-recalc` means some entities or release facts
     * changed, so the numbers (which keep their own release) may be out of date.
     */
    carriedOver: GuideCarriedOver.optional(),
    /** The gear plan's items with names and modifier texts, in the order of `guide.gear.tiers`. */
    gear: z.array(GuideGearEntry),
    /** Display names by `<kind>:<id>` of the entity (e.g. `gem:Metadata/Items/Gem/Foo`). */
    names: z.record(z.string().min(1), z.string().min(1)),
    /**
     * Hover cards by the same `<kind>:<id>` key, for every named entity the catalog can describe
     * (contracts 0.38.0; empty in older views and for guides of another release that are not
     * `carriedOver`).
     */
    entities: z.record(z.string().min(1), GuideEntityCard).default({}),
    /**
     * Words in the texts of the cards (and of keyword definitions) that name a game mechanic,
     * mapped to the keyword's id; each has its card in `entities` (`keyword:<id>`). The app finds
     * them with `keywordSpans` (contracts 0.44.0; empty in older views).
     */
    keywordForms: z.record(z.string().min(1), z.string().min(1)).default({}),
    /** Stored calculation results by calc id, for the numbers of the guide and of its stages. */
    results: z.record(z.string().min(1), CalcResult),
    /**
     * Catalog references and calc ids the server could not resolve, as `<kind>:<id>` and
     * `calc:<id>`, plus `rarity:<id>` and `uniqueVariant:<uniqueId>:<variantId>` for gear. A key
     * can also be in `names`: then the name is known but its hover card could not be read.
     */
    unresolved: z.array(z.string().min(1)),
  })
  .superRefine((view, ctx) => {
    if (view.carriedOver === undefined) return;
    if (view.current)
      ctx.addIssue({
        code: "custom",
        path: ["carriedOver"],
        message: "only for a guide of another data release (current false)",
      });
    if (view.carriedOver.fromReleaseId !== view.guide.metadata.dataReleaseId)
      ctx.addIssue({
        code: "custom",
        path: ["carriedOver", "fromReleaseId"],
        message: "must be the release the guide was built with",
      });
  });
export type GuideView = z.infer<typeof GuideView>;
