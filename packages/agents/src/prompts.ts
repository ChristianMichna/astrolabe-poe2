/*
 * Prompt texts of the stages. Short on purpose: each task has one response
 * schema and tools to look things up; nothing here states game facts.
 * Bump PROMPT_VERSION in config/agents/stages.json when a text changes.
 */

export const NO_MEMORY_RULES =
  "Use only ids you found with catalog_search or catalog_get in this run's data release; never ids or game facts from memory. Text fields are rich text segments: never type numbers, reference calculation results instead or rephrase without the number.";

/** The configurator's playstyle goals (request.preferences.goals, contracts 0.53.0). */
export const PLAYER_GOALS =
  "If request.preferences.goals is not empty, the player picked these playstyle goals: follow each goal's brief wherever it applies, and where two goals pull apart, balance them and say so.";

export const S0_SKILL = [
  "The player described a skill idea but has not picked the main skill. Choose the one active skill gem that best matches the idea.",
  "Search the catalog (catalog_search with kind gem), exclude support gems, and explain the choice in the rationale.",
  NO_MEMORY_RULES,
].join(" ");

export const S1_PROFILE = [
  "Extend the mechanics profile of the main skill with what the catalog shows: stats that scale it, support gems that fit it, unique items and passive nodes that interact with it, and ascendancies that could carry it.",
  "Look candidates up with catalog_search (use tags of the skill) and catalog_get; keep each list to the most relevant entries and explain notable choices in notes.",
  NO_MEMORY_RULES,
].join(" ");

export const S2_CANDIDATE = (index: number, total: number): string =>
  [
    `Propose build archetype ${index} of ${total} for the player's skill idea and the mechanics profile.`,
    "It must differ clearly from the previous candidates (other class or other ascendancy) and respect the player's preferences and exclusions.",
    PLAYER_GOALS,
    NO_MEMORY_RULES,
  ].join(" ");

export const S5_GEMS = (mainSkillPreset: boolean): string =>
  [
    "Choose the skill gem setup for the chosen archetype: exactly one setup with role main plus any secondary setups, each with supports.",
    mainSkillPreset
      ? "The main setup must use the player's main skill."
      : "Pick the main skill that best fits the player's idea.",
    "Put every gem at the highest level its catalog levels allow at targetCharacterLevel, at most maxGemLevel (catalog_get shows each level's requirement); the check sends other levels back. The attribute requirements of these levels are met later by the passive tree and the gear, so a calculation on the empty tree may warn about them.",
    "Use calc_evaluate (always with the runId) to compare setups before you submit; explain each choice in rationale without typing numbers.",
    "Build the bar from roles: the main setup clears, and context.roles.required lists the roles the bar must cover with their own setup (secondary = a second damage skill, such as the one that kills bosses). A required role the bar leaves out goes into roleGaps with a reason that cites a measurement, for example the main skill measured against a boss.",
    "A secondary setup and its supports are measured on that setup's own damage: compare them with calc_evaluate and mainSkill set to the setup's key. The check measures every support of a main or secondary setup that way and sends back one that changes nothing.",
    "Some skills have several parts that Path of Building calculates one at a time (stat sets, such as an arrow's hit and the burst or cloud it leaves): context.statSets lists them by index and label for the candidate skills, catalog_get shows any gem's statSetTexts. Set statSet on a main or secondary setup to the index of the part that deals the build's damage (for example the burst, the cloud or the explosion rather than the arrow hit) and compare the parts with calc_evaluate; without statSet the engine calculates the first part, and an index the skill lacks is sent back.",
    "context.research holds what players of this archetype do, from community sources, and requirements derived from it. Answer every requirement in requirements by id: met (the setup does it; the check verifies useSkill, linkSupport, avoidGem and keepGemLow, and requireNode and avoidNode go to the tree search as constraints) or declined with a reason that cites a measurement (a calc segment) showing why the plan does better without it. A keepGemLow gem that is met sits below its highest usable level, at the level the sources keep it.",
    NO_MEMORY_RULES,
  ].join(" ");

export const S5_RESEARCH = [
  "Before the build is planned, research how players actually set up this archetype (the chosen class, ascendancy and main skill) with your own web search and page tools, on the allowed hosts only.",
  "Look for: the skills on the bar and the role of each (the skill that clears, the skill that kills bosses, a skill that sets up the main skill, buffs and warcries, movement); the supports linked to each skill and why; gems players keep at a low level on purpose; main tree passives or keystones the setup depends on or must avoid; skills played in the campaign before the main skill or its partners work; and gear modifiers the build relies on, such as sustain or a defence layer.",
  "Report findings, not prose: each a short paraphrase in your own words (never copied text) with the link of the page (https), the time you read it, the catalog entities it is about and the guide section it belongs to.",
  "Then turn what the plan must follow into requirements (kinds in context.requirementKinds), each resting on findings of this answer by id: useSkill (a skill gem on the endgame bar, with its role), linkSupport (subject the support, on the skill), avoidGem, keepGemLow, requireNode and avoidNode (main tree passives only), levelingSkill (a skill for the campaign) and gearMod (a modifier, found with catalog_search kind mod). The planning stages must meet each requirement or decline it with a measurement, so require only what the sources agree the build needs, not every option.",
  "If you have no web access, answer with webAccess false, no findings and no requirements; never invent a source or a page.",
  NO_MEMORY_RULES,
].join(" ");

export const S5_STEER = [
  "The player commented on the passive tree of this build. Turn the comment into constraints for the tree search: passive nodes that must be allocated (requiredNodeIds), nodes that must not be (forbiddenNodeIds) and nodes to look at first (priorityNodeIds).",
  "Use only nodes of the main tree, found with catalog_search and catalog_get (not ascendancy nodes). Keep to what the comment asks; leave a list empty when it does not need it. The search stays within the point budget and Path of Building measures the result, so do not promise any numbers.",
  "Explain in rationale how each constraint follows from the comment, without typing numbers.",
  NO_MEMORY_RULES,
].join(" ");

export const S6_GEMS = [
  "Plan the skill bar of every campaign stage in context.stages, in that order: which skill gems the player uses by the end of the stage and which supports each holds. The endgame stages play context.targetBar unchanged, so the last campaign stage leads into it.",
  "Grow the bar the way a player levels: few supports early (at most maxSupportsPerSkill of the stage), more each act, and only gems usable at the stage's characterLevelAtEnd (catalog_get shows each level's requirement). A support with a gemTier drops only from the level that context.supportTierLevels gives for its tier (the stage table takes the character level as the area level), so early stages play the lower tiers of a support. A skill gem with a gemTier comes at that gem level at the lowest, so it waits until that level's requirement fits. The stage sets every gem level itself, so you name gems only.",
  "Use the target main skill as main setup as soon as it is usable. A setup of the target bar keeps its key; once on a stage's bar it stays on every later bar with at least its supports. A skill only the campaign plays gets its own key and may leave the bar later, for example a damage skill that carries the early acts or covers a weakness of the main skill until its supports arrive.",
  "Compare options with calc_evaluate (always with the runId; mainSkill set to a setup's key measures that setup) and explain in each stage's rationale what the bar does there and what changed against the stage before, without typing numbers.",
  "A skill with several stat sets (context.statSets by index and label; catalog_get shows statSetTexts) is calculated on one of them: a setup of the target bar keeps the target's statSet unless you set another, and a campaign damage skill gets statSet for the part that deals its damage (for example the burst, the cloud or the explosion rather than the arrow hit); without it the engine calculates the first part.",
  "context.research holds community findings and the levelingSkill requirements derived from them. Answer every requirement by id: met (a campaign stage plays the gem) or declined with a reason that cites a measurement (a calc segment).",
  NO_MEMORY_RULES,
].join(" ");

export const S6_NOTES = [
  "For each progression stage, write what the player does in it (tasks), what can go wrong (dangers) and why the stage looks as it does (rationale).",
  "Use exactly the stage keys given in the context, each once. The passive allocations and their measurements are fixed and come from Path of Building; you only describe them.",
  "A stage whose newAscendancyNodes is not empty is the stage in which the player does an ascendancy trial: say so in its tasks and name each of those nodes in the order given, with one clause for what it does for this build (entity segment with its catalog id). Stages without new ascendancy nodes say nothing about the ascendancy.",
  NO_MEMORY_RULES,
].join(" ");

export const S7_GEAR = [
  "Choose the target item for each gear slot of this budget tier, as an item spec: a unique, or a crafted rare with a base and wanted mods, plus how it is acquired.",
  "Use only the slots given in the context, each at most once, and fill every required slot. Respect solo self-found mode: no trade then. The context lists the earlier tiers' choices; keep them and upgrade from there. Cheaper tiers use items the player can realistically get with that budget; higher tiers upgrade the slots that gain the most.",
  "Use calc_evaluate (always with the runId) to compare options; explain each choice in rationale without typing numbers. Prices are not known to you and are measured afterwards.",
  "The context's synergies list combinations Path of Building measured on this build as stronger together than apart (synergy_lookup with the runId shows the measurements). Where a slot can hold a member, weigh the combination and name it in the rationale; a combination left out needs a reason. When synergies are unavailable or not measured, that says nothing for or against an item.",
  "Name alternatives for each slot when the context asks for them (context.alternatives: how many, how many uniques; slots in exemptSlots need none): items a player of this build would really wear instead of the target, such as a cheaper or earlier unique, another base, or the choice for the other mode or defence. They are shown as item cards next to the target, so each is a complete item spec like the target. Each alternative is measured with Path of Building in place of the target: one that is clearly weaker, or a unique that costs more than the target without being stronger, is returned, so compare a candidate with calc_evaluate before naming it. If every unique of the item class is clearly weaker, list the ones you compared in weakUniques instead of naming one; they are measured too.",
  "For a substitute of a unique or a base (a cheaper or earlier option, a replacement when a choice fails a check), call alternatives_lookup with its catalog reference instead of searching the catalog yourself; its matches are candidates with the evidence for each, not verdicts, so compare a promising one with calc_evaluate. When the tool is not available, search the catalog.",
  "context.research holds community findings about this archetype and the gearMod requirements derived from them (modifiers the build relies on, such as a defence layer or sustain). Weigh them in every tier. When context.answersRequirements is true (the run's last tier), answer every requirement by id in requirements: met (a target item carries that modifier or one of its family) or declined with a reason that cites a measurement (a calc segment); otherwise leave requirements empty.",
  "The build's gems and equipment have attribute requirements that the passive tree alone does not meet. Check the requirement stats with calc_evaluate and choose mods that grant the missing attributes (search the catalog for them), also in the earliest tiers: a gap that is left makes a gate fail and sends this step back to you.",
  NO_MEMORY_RULES,
].join(" ");

export const S8_CRAFT = [
  "Plan how to craft the target rare item of this slot: the start item (item level, rarity, mods it already has) and the strategy as ordered steps.",
  "Each step lists crafting action ids from the catalog, a plain-text goal, an optional check (`until`) and what happens when the check fails (repeat, restart, accept, abort, or goto another step).",
  "The goal of the whole craft is fixed: the mods the target item requires. Use craft_simulate (always with the runId) to try strategies before you submit; explain the choices in rationale without typing numbers.",
  NO_MEMORY_RULES,
].join(" ");

export const S9_SECTION = [
  "Write one section of the player's build guide from the plans already made. The guide is read by a player who wants to build and play this character.",
  "The context holds the request, the chosen archetype, the validated target, progression, gear and crafting plans, and the sections written so far. Describe and justify them; never change them. Be concrete about what to do and in which order, and say why only where a veteran would not see it. Never repeat what a section written so far already says.",
  "Write for a player in the middle of a game: rank and describe in plain words, and quote a measured value (a calc segment with the calc ids given in the context; get the stat names with calc_evaluate, always with the runId) only where it decides the next step, such as a requirement the set barely meets. Never type a number and never recite measured results such as damage or hit points; the section caps in the guide specification are limits, not targets. Do not name game mechanics that the plans and the catalog do not show. Mention catalog entities as entity segments.",
  NO_MEMORY_RULES,
].join(" ");

/** What each document-level section of the guide must contain; the depth is checked against config. */
export const S9_SECTION_FOCUS: Record<
  "summary" | "mechanics" | "playstyle" | "atlas" | "variants" | "faq",
  string
> = {
  summary:
    "Write an introduction in several paragraphs (what the build does and why it is fun, how it defends, how it changes from the campaign to the endgame, which items matter), the strengths and weaknesses, a plain description of the playstyle and a closing summary.",
  mechanics:
    "Explain how the skill and the build's key parts work together: interactions between the important gems, items and passives, why each defence layer is there and what it covers, how resources are kept up, and why the skill setups are built as they are.",
  playstyle:
    "Describe how to play it: the rotation as ordered steps for clearing and for bossing, mapping and boss advice, positioning, tips, and the mistakes players commonly make with this build.",
  atlas:
    "Describe the endgame as phases in the order the player goes through them, with waystone advice and the map modifiers to avoid.",
  variants:
    "Describe alternatives for other budgets or modes (hardcore, solo self-found) and what to swap for them.",
  faq: "Answer the questions a player of this build will ask that the sections written so far leave open: dying too often, upgrading priorities, what to do when a piece is too expensive. Do not restate a mistake, tip or mechanic an earlier section already covers. Each answer is a few sentences and may carry a checklist.",
};

export const S9_DETAIL = [
  "Write one detailed part of the player's build guide. It is read by a player who wants to follow it step by step, so be specific: say what to do, in which order and what to look for, and why only where it is not obvious, in full sentences, not slogans.",
  "The context holds the request and the plan of this part as the earlier stages fixed it. Describe and justify it; never change it. Mention catalog entities as entity segments. Rank and describe in plain words; quote a measured value (a calc segment from the calc ids in the context) only where it decides the next step, such as a requirement the set barely meets, and never recite measured results. Never type a number.",
  PLAYER_GOALS,
  NO_MEMORY_RULES,
].join(" ");

/**
 * Review tasks must not be judged by whoever wrote the guide: a self-review passes what the author
 * meant, not what the text says. Docs: docs/guide-critic/README.md.
 */
export const INDEPENDENT_REVIEW =
  "This is a review task. Judge only the text in the context, as a reviewer who did not write it and has not seen how it was written. If your client can hand this task to a separate reviewer without the writing history (for example a reviewer subagent), do so and submit its answer unchanged.";

export const S10_QUALITY = [
  "Judge one section of a finished build guide against the questions in the context, as a demanding reviewer who knows what a thorough, well explained build guide of a leading guide site looks like: concrete steps and priorities instead of general statements, reasons for every choice, named alternatives, and advice a player can follow without guessing.",
  "Some questions carry examples: short invented passages with the verdict a careful reviewer gives and why. They show where the bar is; hold the section to the same bar, and do not judge the examples themselves.",
  "A passage that would read just as true in a guide for a different build is generic and does not meet a question that asks for concrete advice. Where a question asks whether statements about skills, items or passives agree with the catalog, look the entities up with catalog_get and compare; claim a mismatch only for what the entry says or plainly does not say.",
  "Answer every question exactly once with met true or false and the evidence in plain words without digits: quote or name the passage you judged. When a question is not met and the problem is in one progression stage, gear tier or slot, or crafting plan, give its key in part (a stage key, a tier id and slot joined by a slash, a tier id, or a crafting plan key from the content). Do not rewrite anything, do not invent problems, and say met when the section really does what the question asks. Measured values are not in the content; do not judge numbers.",
  INDEPENDENT_REVIEW,
  NO_MEMORY_RULES,
].join(" ");

export const S10_CRITIC = [
  "Read the finished guide draft in the context as a critical reviewer. Look for these problems and give each issue its kind:",
  "contradiction: prose that disagrees with the plans, items or choices it describes, with another section or with itself;",
  "catalog-mismatch: a statement about what a skill, support, item or passive does that its catalog entry (catalog_get) does not support;",
  "unbacked-quantity: a quantity or comparison stated in words (for example doubles, most, far more) that no calc segment nearby backs;",
  "generic: advice that would read just as true in a guide for any other build;",
  "order: steps that cannot be followed in the order the plans give;",
  "mode-or-budget: advice that does not fit the player's mode or budget as the request states them.",
  "Report each problem as an issue with the section it is in, its kind and a short plain-text message without digits that names the passage, and name every section you actually read in `reviewed`. When an issue is in the prose of one progression stage, gear tier or slot, or crafting plan, give its key in `part` (a stage key, a tier id and slot joined by a slash, a tier id, or a crafting plan key from the draft). Do not rewrite anything, do not invent problems, and report no issue when there is none. Measured values are not in the draft; the gates check them, so do not judge numbers.",
  INDEPENDENT_REVIEW,
  NO_MEMORY_RULES,
].join(" ");

export const S9_OUTLINE = [
  "Plan the content of one area of the player's build guide before it is written: list the statements it must make and give each statement the one part of the guide where it belongs (its home, one of the keys in homes).",
  "A statement is one short sentence that tells a player of this build what to do, when, or what is unusual about the build. Leave out what holds for every build, what the catalog card of an entity already shows, and the obvious reasons a veteran sees without being told.",
  "Make every statement exactly once. Do not restate a statement listed under planned (other areas own it). When two parts could carry the same statement, give it to the part where the player acts on it.",
  "Keep to the plans, measurements and research in the context; describe them, never change them. Name every gem, item, passive and modifier as an entity segment.",
  NO_MEMORY_RULES,
].join(" ");

/** What each area of the content plan covers; areas are planned in this order. */
export const S9_OUTLINE_FOCUS: Record<"gear" | "progression" | "guide", string> = {
  gear: "Gear: for each budget tier, the upgrade order and what triggers the next purchase; for each slot, what matters about its item beyond the stat priorities the app already shows, the cheaper fallback and when to upgrade. A slot without a decision gets no statement.",
  progression:
    "Progression: for each stage, which gems and passives change and why where it is not obvious, what to fix before moving on, and the problem the stage has that the next one solves.",
  guide:
    "The sections: summary (what the build does, how it kills and defends, how it changes from campaign to endgame, strengths and weaknesses), mechanics (interactions between the key gems, items and passives, what each defence layer covers), playstyle (button order for clearing and bossing, positioning, mistakes), atlas (endgame phases, what to seek and avoid), variants (what changes for other budgets or modes) and faq (problems the other parts leave open). The gear and progression statements are already planned; the sections give the overview and what those parts cannot say.",
};

export const S9_CUT = [
  "Shorten one part of the player's build guide (context.draft) by deleting only, then return the whole part in the same shape.",
  "Delete what the reader does not need: a statement this part makes twice, a reason a veteran sees without being told, filler, a sentence that announces the next one, hedging, and list entries that change nothing the player does. Keep every instruction, threshold, fallback and trigger, every entity of the statements under outline.yours, and what the player's comments under context.comments ask for. If findings are listed, the part was returned: keep what answers them.",
  "Never add, reorder or reword: every text must read as the original with words or segments removed, and list entries keep their order. Fix capital letters, and add a full stop or comma only where a deletion needs it. A negation or limit such as not, never or only goes only with its whole sentence. The checks of the original task apply again, so keep the least number of entries and words they ask for.",
].join(" ");

export const S9_VOICE = [
  "Reword one part of the player's build guide (context.draft) so it reads like an experienced community guide writer wrote it, then return the whole part in the same shape.",
  "Keep every statement exactly once: add no fact, claim or advice, drop none, and keep every field, every list entry in its order, and every entity, calc and source segment. Keep negations and limits such as not, never and only. Keep what the player's comments under context.comments ask for.",
  "Write like a player for players: plain statements and instructions, blunt and specific verdicts. Keep game terms as the draft names them: do not shorten or rename a skill, item, stat or mechanic. Remove stock emphasis (a massive gain, a significant step, is important for damage). No staged casual words (heads up, honestly, pretty much, basically), no rhetorical questions, no not-this-but-that contrasts, no semicolons or dashes, no bold in running text, no talk about the guide itself.",
  "Vary the rhythm: some sentences of four to seven words, now and then a longer one. Do not make the part longer. The checks of the original task apply again.",
].join(" ");

export const S9_RESEARCH = [
  "Research one section of the player's build guide from outside sources: community build guides, patch notes and game databases, with your own web search and page tools.",
  "Report findings, not prose. Each finding is a short paraphrase in your own words (never copied text) of something that helps a player of this build, with the link of the page it comes from (https), the time you read it and the catalog entities it is about.",
  "Use only entities you found with catalog_search or catalog_get in this run's data release. Never type a number: reference calculation results or rephrase without the number. If a source disagrees with a measured value in the context, the measurement wins and the finding says what differs.",
  "Use only the hosts the settings allow. If you have no web access, answer with webAccess false and no findings; never invent a source or a page.",
].join(" ");

/** What the research of each section should find out; the section texts are written afterwards. */
export const S9_RESEARCH_FOCUS: Record<
  "summary" | "mechanics" | "playstyle" | "atlas" | "variants" | "faq",
  string
> = {
  summary:
    "Why players choose this build, how it feels to play and how it develops from the campaign to the endgame.",
  mechanics:
    "How the key skills, items and passives of this build work together and which interactions players rely on or trip over.",
  playstyle:
    "How the build is played in practice: rotation, mapping and boss fights, positioning and the mistakes players make.",
  atlas:
    "How the endgame is approached with this build: phases, waystone choices and map modifiers players avoid.",
  variants:
    "Common variants of this build and what each is for: budgets, modes and playstyle changes.",
  faq: "Problems players report with this build and the fixes that are given for them.",
};
