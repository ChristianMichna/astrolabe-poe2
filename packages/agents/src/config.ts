import { z } from "zod";
import { GuideSpec, specRubricGaps } from "./guide-spec.js";
import { ResearchConfig } from "./research-config.js";
import { QualityRubric } from "./quality/rubric.js";
import { GuideStyle } from "./quality/style.js";
import { BudgetTierId, PriorityConfig, SkillSetup } from "@astrolabe/contracts/build";
import { CalcProfileId } from "@astrolabe/contracts/common";
import { CRITIC_ISSUE_KINDS } from "./critic-kinds.js";

/** Settings of the pipeline stages; lives versioned in config/agents/stages.json. */
export const StageConfig = z
  .object({
    version: z.string().min(1),
    /** Version of the prompt texts these stages use; reported in the guide metadata. */
    promptVersion: z.string().min(1),
    /**
     * Gem kinds (ids from the data release) that are support gems. Release
     * data, so it lives here and not in code; a patch that renames it only
     * changes this file.
     */
    supportGemKinds: z.array(z.string().min(1)).min(1),
    /**
     * File with the target build sliders (`PriorityConfig`), next to this config; the loader
     * reads it into `priorities`. Absent: requests with slider positions are refused.
     */
    prioritiesFile: z.string().min(1).optional(),
    priorities: PriorityConfig.optional(),
    /**
     * Builds whose main skill is a gem of one of `skillKinds` (the gem `kind` of the data release; the tag `minion` is on skills that deal their own damage too) take
     * their damage from PoB's minion outputs: the stat names in `statMap` are replaced for the
     * tree and gear objectives and the damage gate. PoB's own DPS stays 0 for such a skill, and a
     * stat PoB does not calculate is never replaced by an estimate. Absent: no replacement.
     */
    minion: z
      .object({
        skillKinds: z.array(z.string().min(1)).min(1),
        statMap: z.record(z.string().min(1), z.string().min(1)),
      })
      .optional(),
    /**
     * Highest gem level a build plans with (S3 and S5); levels above it come from item mods,
     * which Path of Building adds itself. Each gem's own levels and requirements are catalog data.
     */
    maxGemLevel: z.int().positive(),
    /**
     * The attributes the release's requirements name (`Requirements.attributes` ids) with PoB's
     * output names for the total and for the highest requirement of any item or gem. S3 fits the
     * skeleton's gem levels to the totals PoB measures.
     */
    attributes: z
      .array(
        z.object({
          id: z.string().min(1),
          have: z.string().min(1),
          need: z.string().min(1),
        }),
      )
      .min(1),
    /**
     * The "+N to any Attribute" passives: the release's node kind and the pattern of their stat
     * line (the first capture group is the points the node grants). S5 and S6 give each such node
     * the attribute the build is short of (`attribute-choice.ts`). Absent: nodes keep Path of
     * Building's default (Strength).
     */
    attributeNodes: z
      .object({
        kind: z.string().min(1),
        grantPattern: z
          .string()
          .min(1)
          .refine(
            (p) => {
              try {
                return new RegExp(`${p}|`).exec("")?.length === 2;
              } catch {
                return false;
              }
            },
            { message: "must be a valid regular expression with exactly one capture group" },
          ),
      })
      .optional(),
    s1: z.object({
      /** Upper bound per list a profile may contain (keeps tasks small). */
      maxListItems: z.int().positive(),
    }),
    s3: z.object({
      /** Character level of the skeleton build (a design parameter of the quick evaluation). */
      level: z.int().positive(),
      /** Passive points of the skeleton's tree: a deliberately small design budget of the quick evaluation, not the game's rule (S5 reads that from the release). */
      passivePoints: z.int().positive(),
      /**
       * Ascendancy points of the skeleton: the candidates of a class differ in their ascendancy, so
       * each skeleton takes its own ascendancy nodes. Absent: the release's ascendancy points.
       */
      ascendancyPoints: z.int().nonnegative().optional(),
      /** Support gems taken from the profile's candidates, in the profile's order. */
      supportCount: z.int().nonnegative(),
      /** Calc profiles every skeleton is measured with. */
      calcProfiles: z.array(CalcProfileId).min(1),
      /** Tree objective: PoB output names with weights and minimum values. */
      objective: z.object({
        weights: z.record(z.string().min(1), z.number()),
        floors: z.record(z.string().min(1), z.number()).default({}),
      }),
      /**
       * Attack skills deal no damage without a weapon, so the tree searches would be blind for
       * damage. When set, the skeleton wears the weapon (of a class the slot accepts, the lowest
       * requirement) that PoB measures best for the main skill; the gear stages replace it.
       */
      placeholderWeapon: z
        .object({
          /** Slot id of the release (`DataRelease.itemSlots`) that takes the weapon. */
          slot: z.string().min(1),
          /** Rarity id of the release the placeholder has (no modifiers). */
          rarity: z.string().min(1),
        })
        .optional(),
    }),
    /**
     * S5 target build. Optional on purpose: calc profiles and the tree objective
     * are a product decision that is not made yet. Level and passive points come
     * from the data release, never from here. Without this block the run stops
     * at S5 with an explicit error.
     */
    s5: z
      .object({
        calcProfiles: z.array(CalcProfileId).min(1),
        objective: z.object({
          weights: z.record(z.string().min(1), z.number()),
          floors: z.record(z.string().min(1), z.number()).default({}),
          /** Metric held to another measured metric, e.g. Int against ReqInt (no numbers typed here). */
          floorsFromMetrics: z.record(z.string().min(1), z.string().min(1)).default({}),
        }),
        /**
         * What the ascendancy search does with nodes whose mods Path of Building does not
         * calculate: `avoid` searches again without them (the numbers would ignore their effect),
         * `accept` keeps them (G2 then needs `s10.acceptedUnsupportedModPatterns` for them).
         */
        unsupportedMods: z.enum(["avoid", "accept"]).default("avoid"),
        unsupportedMaxRounds: z.number().int().positive().default(4),
        /**
         * Refine rounds of the repeat searches after banning nodes (they start from the earlier tree,
         * which is already refined). Absent = the optimizer's full `maxRefineRounds`.
         */
        warmRefineRounds: z.number().int().nonnegative().optional(),
        /**
         * Support check: every support of the S5 setup is measured once without it; one that
         * changes none of `metrics` by more than `minRelativeChange` (a share of the larger value)
         * in any profile goes back (support_no_effect). S9 measures the endgame build the same way
         * and hands the pairs to the writers. Metrics and share are quality bars of the developers.
         * Absent: no check, no measurement.
         */
        supportCheck: z
          .object({
            metrics: z.array(z.string().min(1)).min(1),
            minRelativeChange: z.number().nonnegative(),
            /**
             * Skill roles whose supports must show an effect: a utility or movement skill does not
             * move damage or defence stats, so its supports are measured for the writers but
             * never sent back.
             */
            roles: z.array(SkillSetup.shape.role).min(1),
            /**
             * Support tiers: the release sells a support in tiers as separate gems whose names
             * differ in a tier mark ("Name I", "Name II"). `namePattern` is a regular expression
             * whose first group is the name without the mark; gems of the same kind with the same
             * first group are tiers of each other. Each other tier is measured in the support's
             * place and a clearly better one (a tracked stat rises by more than `minRelativeChange`,
             * none falls by that much) sends the setup back (support_tier_better). Absent: tiers are
             * not compared.
             */
            tiers: z
              .object({
                namePattern: z.string().min(1),
                minRelativeChange: z.number().nonnegative(),
              })
              .optional(),
            /**
             * Roles whose setups are measured as PoB's main skill (`mainSkill`) when their
             * supports are checked: a boss skill's supports change its own damage, never the main
             * skill's. Absent: every setup is measured on the build's main skill.
             */
            measureAsMain: z.array(SkillSetup.shape.role).optional(),
          })
          .optional(),
        /**
         * Plan research (S5.research): community findings turned into requirements every planning
         * stage meets or declines with a measurement. Runs only when s9 research is on (hosts and
         * switch come from there). Counts are quality bars of the developers, not game facts.
         */
        research: z
          .object({
            findings: z.object({ min: z.int().nonnegative(), max: z.int().positive() }),
            minRequirements: z.int().nonnegative(),
          })
          .optional(),
        /**
         * Roles the endgame bar must cover with a setup of its own (S5.gems). A role left out
         * needs a reason with a measurement (roleGaps). `damageMetrics`: PoB stats of which a
         * secondary setup, measured as main skill, must report one above zero.
         */
        roles: z
          .object({
            required: z.array(SkillSetup.shape.role).default([]),
            damageMetrics: z.array(z.string().min(1)).min(1),
          })
          .optional(),
      })
      .optional(),
    /**
     * S6 progression: calc profiles and tree objective. The stage table is
     * derived from the data release (acts, level bands, passive points); an
     * explicit `stages` list overrides that. Without this block the run stops at
     * S6 with an explicit error.
     */
    s6: z
      .object({
        stages: z
          .array(
            z.object({
              key: z.string().regex(/^[a-z][a-z0-9-]*$/),
              label: z.string().min(1).max(120),
              kind: z.enum(["campaign", "endgame"]),
              act: z.int().positive().optional(),
              levelRange: z.tuple([z.int().positive(), z.int().positive()]),
              /** Main-tree points available at the end of this stage. */
              passivePoints: z.int().nonnegative(),
            }),
          )
          .min(1)
          .superRefine((stages, ctx) => {
            const keys = new Set<string>();
            stages.forEach((st, i) => {
              if (keys.has(st.key)) {
                ctx.addIssue({
                  code: "custom",
                  message: `duplicate stage key ${st.key}`,
                  path: [i, "key"],
                });
              }
              keys.add(st.key);
              if (st.levelRange[0] > st.levelRange[1]) {
                ctx.addIssue({
                  code: "custom",
                  message: "levelRange must be ascending",
                  path: [i, "levelRange"],
                });
              }
              const prev = stages[i - 1];
              if (prev !== undefined && st.passivePoints < prev.passivePoints) {
                ctx.addIssue({
                  code: "custom",
                  message: "passivePoints must not decrease",
                  path: [i, "passivePoints"],
                });
              }
              if (prev !== undefined && st.levelRange[0] <= prev.levelRange[1]) {
                ctx.addIssue({
                  code: "custom",
                  message: "level bands must not overlap",
                  path: [i, "levelRange"],
                });
              }
            });
          })
          .optional(),
        /**
         * When ascendancy points become available: the stage in which a trial is done and the
         * points the character has by the end of that stage (cumulative, rising along the list).
         * The data release only knows the total (`passivePoints.ascendancy`), not the split, so
         * this is a product-owner setting (see the comment in config/agents/stages.json). A stage
         * keeps the points of the last entry up to it; the stage at the target level always
         * carries the whole target ascendancy. Empty: all points belong to that last stage.
         */
        ascendancyUnlocks: z
          .array(
            z.object({
              stage: z.string().regex(/^[a-z][a-z0-9-]*$/),
              points: z.int().positive(),
            }),
          )
          .default([])
          .superRefine((unlocks, ctx) => {
            unlocks.forEach((u, i) => {
              const prev = unlocks[i - 1];
              if (prev !== undefined && u.points <= prev.points) {
                ctx.addIssue({
                  code: "custom",
                  message: "ascendancy points must rise along the list",
                  path: [i, "points"],
                });
              }
              if (unlocks.findIndex((o) => o.stage === u.stage) !== i) {
                ctx.addIssue({
                  code: "custom",
                  message: `stage ${u.stage} is listed twice`,
                  path: [i, "stage"],
                });
              }
            });
          }),
        /**
         * S6.gems: Claude plans the bar of every campaign stage (leveling skills, supports growing
         * act by act) before the tree is ordered. Absent: every stage plays the target's bar.
         * `maxSupports` caps the supports per skill by the end of a stage (stage key → count); a
         * product-owner planning setting, not game data. A stage left out takes the target's most.
         */
        gems: z
          .object({
            maxSupports: z.record(z.string().regex(/^[a-z][a-z0-9-]*$/), z.int().nonnegative()),
            /**
             * Gem tiers (catalog `gemTier`). A support of tier N drops as the uncut support gem of
             * tier N, so a stage plays it only from that gem's drop level on: the bases of
             * `supportBaseItemClass` sorted by drop level are tiers 1, 2, … (the catalog holds
             * every level, config only names the class). With `skillGemsFromTierLevel` a skill gem
             * of tier N is never below gem level N, so a stage plays it only once that gem level's
             * catalog requirement fits. Absent: tiers are not checked.
             */
            tiers: z
              .object({
                supportBaseItemClass: z.string().min(1),
                skillGemsFromTierLevel: z.boolean().default(false),
              })
              .optional(),
          })
          .optional(),
        calcProfiles: z.array(CalcProfileId).min(1),
        objective: z.object({
          weights: z.record(z.string().min(1), z.number()),
          floors: z.record(z.string().min(1), z.number()).default({}),
          /** Metric held to another measured metric, e.g. Int against ReqInt (no numbers typed here). */
          floorsFromMetrics: z.record(z.string().min(1), z.string().min(1)).default({}),
        }),
        /**
         * Respecs between stages (at most one per stage boundary, `maxRespecs` in the whole guide).
         * Absent or `maxRespecs: 0`: the stages only ever extend the previous one. A respec
         * happens only when the freely re-picked tree gains `minGainRatio` (of its kind) on
         * `metric`; its cost is not measured (it does not matter, play flow does).
         */
        respec: z
          .object({
            maxRespecs: z.int().nonnegative(),
            maxRefund: z.int().nonnegative(),
            metric: z.string().min(1),
            /**
             * Relative gain on `metric` (1 = double) a stage of this kind needs to respec;
             * a kind left out never respecs. Set the campaign's much higher than the endgame's.
             */
            minGainRatio: z
              .object({
                campaign: z.number().positive().optional(),
                endgame: z.number().positive().optional(),
              })
              .refine((g) => g.campaign !== undefined || g.endgame !== undefined, {
                message: "needs a gain for at least one stage kind",
              }),
          })
          .optional(),
      })
      .optional(),
    /**
     * S7 gear. Optional on purpose, like s5 and s6: the item slots come from the
     * release (PoB slot ids and the classes each accepts), the budget tiers are
     * an editable default that the product owner adjusts. Without this block the run stops at S7 with an
     * explicit error.
     */
    s7: z
      .object({
        /**
         * Overrides the slots of the release (`DataRelease.itemSlots`, ids exactly
         * as PoB names them). Without it the release's slots are used.
         */
        slots: z.array(z.string().min(1)).min(1).optional(),
        /** Slots every tier must fill; absent means the release's slots that are neither optional nor dependent. */
        requiredSlots: z.array(z.string().min(1)).optional(),
        /** Budget tiers in ascending order; the request names tiers by id. */
        tiers: z
          .array(z.object({ id: BudgetTierId, label: z.string().min(1).max(120) }))
          .min(1)
          .refine((t) => new Set(t.map((x) => x.id)).size === t.length, {
            message: "duplicate tier id",
          }),
        calcProfiles: z.array(CalcProfileId).min(1),
        /**
         * `endgame`: profiles the last tier of a run (the endgame build with its gear) is measured
         * with on top of `objective.calcProfile` (product owner, 29.11.2026: also against uber).
         * Informational only: a failed calculation is stored as failed and does not stop S7, and
         * no gate reads these profiles (G2 reports a failure as a warning).
         */
        extraCalcProfiles: z
          .object({ endgame: z.array(CalcProfileId).min(1) })
          .strict()
          .optional(),
        /**
         * Alternatives Claude names per slot besides the target item (product owner, 4.12.2026:
         * two to three in most slots, one or two of them uniques). `minUniques` binds only where
         * the catalog has a unique that fits the slot. Without this block S7 asks for none.
         */
        alternatives: z
          .object({
            min: z.int().nonnegative(),
            max: z.int().positive(),
            minUniques: z.int().nonnegative(),
            /** How many fitting uniques a `minUniques` finding names as examples. */
            examples: z.int().positive(),
            /** Slots without alternatives rules (minor slots such as charms and flasks). */
            exemptSlots: z.array(z.string().min(1)).default([]),
            /**
             * PoB check of every alternative (product owner, 5.12.2026: clearly weaker or too
             * expensive uniques drop out). Each alternative is worn in place of the target and
             * measured with `objective.calcProfile`; its weighted change (`objective.weights`,
             * relative to the target, divided by the sum of the weights) must not fall below
             * `-maxLoss`. A unique that costs more than the unique it replaces must not measure
             * weaker. Swap-set slots are not measured. Without this block alternatives are not
             * measured and `minUniques` cannot be waived.
             */
            measure: z
              .object({
                maxLoss: z.number().positive().max(1),
                /**
                 * How many open uniques a slot must list in `weakUniques` (each measured clearly
                 * weaker) to go without a unique alternative; fewer when the catalog has fewer.
                 */
                waiverChecks: z.int().positive().default(3),
              })
              .optional(),
          })
          .refine((a) => a.min <= a.max && a.minUniques <= a.max, {
            message: "alternatives needs min <= max and minUniques <= max",
          })
          .optional(),
        /** Weights of the PoB outputs that rank gear upgrades (gain per cost). */
        objective: z.object({
          /** PoB outputs that rank upgrades; at least one, finite. */
          weights: z
            .record(z.string().min(1), z.number().finite())
            .refine((w) => Object.keys(w).length > 0, { message: "needs at least one weight" }),
          /** The calc profile the ranking is measured with; one of `calcProfiles`. */
          calcProfile: CalcProfileId,
        }),
        /**
         * "What to improve next" per tier (F-04): the items of the next higher tier, screened
         * with `calc.itemPower` and measured with `objective.calcProfile`. Without this block, or
         * without weights for a tier, that tier's list is `unavailable` with the reason.
         */
        nextUpgrades: z
          .object({
            /** Entries per tier that are fully measured; candidates PoB could not value come on top. */
            maxEntries: z.int().positive(),
            /**
             * Below this price amount (in the currency the price is given in, the price book's
             * reference currency) the gain per cost is uncalibrated: a tiny price would inflate it.
             * The tier's `upgradeOrder` applies this floor and `minConfidence` too.
             */
            minPriceAmount: z.number().positive().optional(),
            /** Market prices of lower confidence give no gain per cost (uncalibrated). */
            minConfidence: z.enum(["high", "medium", "low"]).optional(),
            /** Weights of PoB outputs per budget tier id; the keys are the metrics measured. */
            tiers: z.record(
              BudgetTierId,
              z.object({
                weights: z
                  .record(z.string().min(1), z.number().finite())
                  .refine((w) => Object.keys(w).length > 0, {
                    message: "needs at least one weight",
                  }),
              }),
            ),
          })
          .optional(),
      })
      .refine((c) => c.calcProfiles.includes(c.objective.calcProfile), {
        message: "objective.calcProfile must be one of calcProfiles",
        path: ["objective", "calcProfile"],
      })
      .refine(
        (c) =>
          Object.keys(c.nextUpgrades?.tiers ?? {}).every((id) => c.tiers.some((t) => t.id === id)),
        {
          message: "nextUpgrades names a tier that is not in tiers",
          path: ["nextUpgrades", "tiers"],
        },
      )
      .optional(),
    /**
     * S10 gates that need PoB outputs and thresholds. Stat names are PoB's own output names.
     * Thresholds are calibrated per patch by the product owner; a gate whose thresholds are
     * absent is reported as not checked, never as passed.
     */
    s10: z
      .object({
        /** The calc profile of a stage that the gates read. */
        calcProfile: CalcProfileId,
        /** Fewest progression stages and gear tiers a guide may have (G7). */
        minProgressionStages: z.int().positive(),
        minGearTiers: z.int().positive(),
        /** Profiles every progression stage must have a calculation for (G2). */
        requiredCalcProfiles: z.array(CalcProfileId),
        /** Patterns (regular expressions) of unsupported-mod texts as PoB reports them that the product owner accepts; they stay visible as warnings in the report, every other one fails G2. */
        acceptedUnsupportedModPatterns: z.array(
          z.string().refine(
            (p) => {
              try {
                new RegExp(p);
                return true;
              } catch {
                return false;
              }
            },
            { message: "not a valid regular expression" },
          ),
        ),
        /** How often gate findings may send the same stage back before the run fails. */
        maxReturnsPerStage: z.int().min(1).max(10),
        /**
         * How many critic answers (S10.critic) a run gets. Once that many were accepted, the issues
         * of the last critic and the unmet questions of the quality judge no longer fail G8/G7 but
         * stay in the report as open points, so the run ends. Absent = no limit.
         */
        maxCriticRounds: z.int().min(1).max(50).optional(),
        /**
         * Critic issue kinds that fail G8; issues of the other kinds stay in the report as
         * warnings. Absent = every kind fails G8; at least one kind must block.
         */
        criticBlockingKinds: z
          .array(z.enum(CRITIC_ISSUE_KINDS))
          .min(1)
          .refine((k) => new Set(k).size === k.length, { message: "duplicate kind" })
          .optional(),
        stats: z.object({
          /** Unreserved spirit; below zero the build reserves more than it has (G3). */
          spiritFree: z.string().min(1),
          /** Resistance still missing to the cap per element (PoB's "Missing…Resist", never negative); above zero the cap is not reached (G4). */
          resistMissing: z.array(z.string().min(1)).min(1),
          /** Attribute totals and the highest requirement of any item or gem (PoB's Str/ReqStr…); a total below its requirement fails G3. */
          attributes: z
            .array(z.object({ have: z.string().min(1), need: z.string().min(1) }))
            .min(1),
          ehp: z.string().min(1),
          dps: z.string().min(1),
        }),
        /** Progression stage kinds ("campaign" or "endgame") whose resistances must be at cap. */
        resistanceCapStageKinds: z.array(z.enum(["campaign", "endgame"])).min(1),
        /** False while the thresholds are measured starting values, not set by the product owner; the report then carries a warning. */
        thresholdsCalibrated: z.boolean().default(false),
        /** Minimum EHP and DPS from a character level on; for each of the two minimums the entry with the highest fromLevel at or below a stage's level that sets it applies. */
        thresholds: z
          .array(
            z.object({
              fromLevel: z.int().positive(),
              minEhp: z.number().positive().optional(),
              minDps: z.number().positive().optional(),
            }),
          )
          .refine((t) => new Set(t.map((x) => x.fromLevel)).size === t.length, {
            message: "duplicate fromLevel",
          }),
        /**
         * Thresholds derived from the guide's own measurements instead of fixed numbers (product
         * owner decision 26.11.2026: automatic): a stage must keep at least this share of the
         * previous stage's EHP and damage, and the first stage must have any. Patch-agnostic: no
         * value depends on the game version. Replaces `thresholds`, which must then be empty.
         */
        derived: z.object({ minRatioToBest: z.number().positive().max(1) }).optional(),
      })
      .refine((c) => c.derived === undefined || c.thresholds.length === 0, {
        message: "derived thresholds replace the fixed ones: `thresholds` must be empty",
      })
      .optional(),
    /**
     * S11 publishing: weights of the guide parts for the completeness score
     * (share of the weighted parts that are not empty). Without this block the run stops
     * after validation with an explicit error.
     */
    s11: z
      .object({
        scoringConfigVersion: z.string().min(1),
        weights: z
          .object({
            summary: z.number().nonnegative(),
            mechanics: z.number().nonnegative(),
            progression: z.number().nonnegative(),
            gear: z.number().nonnegative(),
            crafting: z.number().nonnegative(),
            playstyle: z.number().nonnegative(),
            atlas: z.number().nonnegative(),
            variants: z.number().nonnegative(),
            faq: z.number().nonnegative(),
          })
          .refine((w) => Object.values(w).some((x) => x > 0), { message: "all weights are zero" }),
      })
      .optional(),
    /**
     * S9 depth of the guide: the detail pass (one task per stage, tier, slot and crafting plan) and
     * the least amount of prose the sections must hold. Without this block the guide has only the
     * short sections. Counts are the product owner's quality bar, not game facts.
     */
    s9: z
      .object({
        /** File with the quality rubric, next to this config; the loader reads it into `rubric`. */
        rubricFile: z.string().min(1).optional(),
        rubric: QualityRubric.optional(),
        /** File with the guide specification, next to this config; the loader reads it into `guideSpec`. */
        guideSpecFile: z.string().min(1).optional(),
        guideSpec: GuideSpec.optional(),
        /** File with the research settings, next to this config; the loader reads it into `research`. */
        researchFile: z.string().min(1).optional(),
        research: ResearchConfig.optional(),
        /**
         * Style of the guide prose (gate G7, voice): phrasing patterns and redundancy limits each
         * writing task's answer is held against. Absent: no style check.
         */
        style: GuideStyle.optional(),
        /**
         * Cut round after each written part (S9.cut-*): a second task shortens the part by deleting
         * only, checked by the app. `tasks` names the writing tasks that get one. Absent: no cut.
         * Needs the content plan (`outline`): only runs with a plan get cuts.
         */
        cut: z
          .object({
            tasks: z.array(z.string().min(1)).min(1),
            /**
             * Words a cut may drop only with their whole sentence (negations and limits such as
             * "not" or "only"), in lower case. Language, not game knowledge.
             */
            keepWords: z.array(
              z
                .string()
                .min(1)
                .regex(/^[^A-Z\s]+$/),
            ),
          })
          .optional(),
        /**
         * Voice round after the cut (S9.voice-*): a third task rewords the shortened part so it
         * reads like an experienced guide writer; the app holds the shape, the segments, the
         * length and most content words. `tasks` names the writing tasks that get one. Uses the
         * cut's keep words and the style's stop words. Absent: no voice round.
         */
        voice: z
          .object({
            tasks: z.array(z.string().min(1)).min(1),
            /** At most this many words, as a share of the text worked on (1 = not longer). */
            maxGrowth: z.number().positive(),
            /** A text keeps at least this share of its content words (style stop words aside). */
            minOverlap: z.number().min(0).max(1),
            /** A text with fewer content words than this keeps all of them. */
            minContentWords: z.int().positive(),
            /** At most this share of a reworded text's content words may be new. */
            maxNewContent: z.number().min(0).max(1),
          })
          .optional(),
        /**
         * Content plan before the writers (S9.outline-*): every statement of the guide once, with
         * the one part it belongs to. Caps are the developers' brevity bar, not game facts.
         * Absent: no content plan, the writers plan on their own.
         */
        outline: z
          .object({
            /** At most this many statements per part, by kind of part. */
            maxFacts: z.object({
              section: z.int().positive(),
              stage: z.int().positive(),
              tier: z.int().positive(),
              slot: z.int().positive(),
            }),
            /** Every written section gets at least this many statements. */
            minFactsPerSection: z.int().nonnegative(),
            /** A statement is one sentence of at most this many words. */
            maxClaimWords: z.int().positive(),
          })
          .refine((o) => o.minFactsPerSection <= o.maxFacts.section, {
            message: "minFactsPerSection must not exceed maxFacts.section",
            path: ["minFactsPerSection"],
          })
          .optional(),
        /**
         * Pressure scan before the writers (S9.pressure): which PoB stats show where a stage or gear
         * tier is short of attributes, spirit, resistances or mana. The tight margin is a quality bar
         * of the developers, not a game fact. Absent: no scan, the writers get no pressure points.
         */
        pressure: z
          .object({
            /** One of the profiles S6 and S7 both calculate; checked against them below. */
            calcProfile: CalcProfileId,
            attributes: z
              .array(z.object({ have: z.string().min(1), need: z.string().min(1) }))
              .min(1),
            attributeTightMargin: z.number().nonnegative(),
            spiritFree: z.string().min(1),
            resistMissing: z.array(z.string().min(1)).min(1),
            mana: z.object({ cost: z.string().min(1), regen: z.string().min(1) }).optional(),
          })
          .optional(),
        depth: z.object({
          introductionParagraphs: z.int().nonnegative(),
          interactions: z.int().nonnegative(),
          defences: z.int().nonnegative(),
          gemSetups: z.int().nonnegative(),
          rotationSteps: z.int().nonnegative(),
          tips: z.int().nonnegative(),
          commonMistakes: z.int().nonnegative(),
          atlasPhases: z.int().nonnegative(),
          waystoneTips: z.int().nonnegative(),
          variants: z.int().nonnegative(),
          faq: z.int().nonnegative(),
          minTreeNotesPerStage: z.int().nonnegative(),
          minStatPrioritiesPerSlot: z.int().nonnegative(),
        }),
      })
      .refine(
        (s9) => {
          if (s9.rubric === undefined || s9.guideSpec === undefined) return true;
          const gaps = specRubricGaps(s9.guideSpec, s9.rubric);
          return gaps.unknown.length === 0 && gaps.unreferenced.length === 0;
        },
        {
          message:
            "the guide specification and the quality rubric disagree: every rubric rule must be explained by a spec item and every spec item may name only existing rules",
          path: ["guideSpec"],
        },
      )
      .refine((s9) => s9.rubric !== undefined || s9.rubricFile !== undefined, {
        message: "s9 needs the quality rubric (rubricFile): the quality gate must not be off",
        path: ["rubricFile"],
      })
      .refine((s9) => s9.cut === undefined || s9.outline !== undefined, {
        message: "s9.cut needs s9.outline: only runs with a content plan get cuts",
        path: ["cut"],
      })
      .refine((s9) => s9.voice === undefined || s9.cut !== undefined, {
        message: "s9.voice needs s9.cut: the voice round rewords the cut and keeps its keep words",
        path: ["voice"],
      })
      .refine((s9) => s9.voice === undefined || s9.style !== undefined, {
        message: "s9.voice needs s9.style: its content-word check uses the style's stop words",
        path: ["voice"],
      })
      .optional(),
    s2: z.object({
      /** Number of archetype candidates (the plan asks for 3–6). */
      candidateCount: z.int().min(1).max(6),
      maxKeyEntities: z.int().positive(),
    }),
  })
  .refine(
    (c) =>
      c.s10 === undefined || c.s7 === undefined || c.s10.calcProfile === c.s7.objective.calcProfile,
    {
      message:
        "s10.calcProfile must equal s7.objective.calcProfile: the gates read the gear measurement S7 made",
      path: ["s10", "calcProfile"],
    },
  )
  .refine(
    (c) =>
      c.s10 === undefined ||
      c.s6 === undefined ||
      c.s10.requiredCalcProfiles.every((p) => c.s6?.calcProfiles.includes(p) === true),
    {
      message: "s10.requiredCalcProfiles must be profiles S6 calculates (s6.calcProfiles)",
      path: ["s10", "requiredCalcProfiles"],
    },
  )
  .refine(
    (c) => {
      const profile = c.s9?.pressure?.calcProfile;
      if (profile === undefined) return true;
      return (
        (c.s6 === undefined || c.s6.calcProfiles.includes(profile)) &&
        (c.s7 === undefined || c.s7.calcProfiles.includes(profile))
      );
    },
    {
      message:
        "s9.pressure.calcProfile must be a profile S6 and S7 calculate (s6.calcProfiles, s7.calcProfiles)",
      path: ["s9", "pressure", "calcProfile"],
    },
  );
export type StageConfig = z.infer<typeof StageConfig>;
