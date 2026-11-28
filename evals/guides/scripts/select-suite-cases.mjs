#!/usr/bin/env node
/**
 * Picks the benchmark cases of evals/guides/suite.json mechanically from a data release, so the
 * suite covers every class and the configured tag families without anyone choosing skills from
 * memory. Prints the `cases` array; review it and paste it into suite.json.
 *
 *   node evals/guides/scripts/select-suite-cases.mjs <release catalog dir> evals/guides/suite.json
 *
 * Rule (only catalog data): a candidate is a skill gem (id under Metadata/Items/Gems/SkillGem,
 * tag grants_active_skill, not a support, meta, buff or lineage gem, at least `minGemLevels`
 * levels) with at least one damage tag of the suite. The cases of `seeds` come first (skills with
 * recorded runs). Then, two rounds over the classes in catalog order: each class gets the
 * candidate whose attribute tag matches one of the class's highest base attributes and that
 * covers the most families not yet covered (ties by id). Profiles rotate over the cases.
 */
import { readFileSync } from "node:fs";

const [dir, suitePath] = process.argv.slice(2);
if (dir === undefined || suitePath === undefined) {
  throw new Error("usage: select-suite-cases.mjs <release catalog dir> <suite.json>");
}
const read = (kind) => JSON.parse(readFileSync(`${dir}/${kind}.json`, "utf8")).entities;
const suite = JSON.parse(readFileSync(suitePath, "utf8"));
const gems = read("gem");
const classes = read("characterClass");
const sel = suite.selection;
const families = suite.coverage.families.flatMap((f) => f.anyOfTags);
const damage = suite.coverage.families
  .filter((f) => f.group === "damage")
  .flatMap((f) => f.anyOfTags);

// The selection rules and the coverage claims name catalog values; a release that no longer has
// one (or starts tagging an uncovered family) must stop the selection instead of changing it silently.
const allTags = new Set(gems.flatMap((g) => g.tags));
const allKinds = new Set(gems.map((g) => g.kind));
const absent = [
  ...[sel.activeTag, ...sel.excludeTags, ...Object.keys(sel.attributeTags), ...families]
    .filter((t) => !allTags.has(t))
    .map((t) => `tag ${t}`),
  ...sel.excludeKinds.filter((k) => !allKinds.has(k)).map((k) => `gem kind ${k}`),
];
if (absent.length > 0) throw new Error(`not in the release: ${absent.join(", ")}`);
const nowTagged = suite.coverage.uncovered.filter((u) => allTags.has(u.family));
if (nowTagged.length > 0) {
  throw new Error(
    `the release tags families listed as uncovered: ${nowTagged.map((u) => u.family).join(", ")}`,
  );
}

const candidates = gems.filter(
  (g) =>
    g.id.startsWith(sel.gemIdPrefix) &&
    g.tags.includes(sel.activeTag) &&
    !sel.excludeKinds.includes(g.kind) &&
    !g.tags.some((t) => sel.excludeTags.includes(t)) &&
    g.levels.length >= sel.minGemLevels &&
    g.tags.some((t) => damage.includes(t)),
);
const topAttributes = (c) => {
  const max = Math.max(...Object.values(c.baseAttributes));
  return Object.entries(c.baseAttributes)
    .filter(([, v]) => v === max)
    .map(([k]) => k);
};
const fits = (g, c) =>
  g.tags.some(
    (t) => sel.attributeTags[t] !== undefined && topAttributes(c).includes(sel.attributeTags[t]),
  );

const covered = new Set();
const chosen = [];
const take = (classId, gem) => {
  chosen.push({ classId, gem });
  for (const t of gem.tags) covered.add(t);
};
for (const seed of sel.seeds) {
  const gem = gems.find((g) => g.id === seed.mainSkillId);
  if (gem === undefined) throw new Error(`seed ${seed.mainSkillId} is not in the release`);
  take(seed.classId, gem);
}
const gain = (g) => g.tags.filter((t) => families.includes(t) && !covered.has(t)).length;
for (let round = 0; round < sel.casesPerClass; round += 1) {
  for (const c of classes) {
    if (chosen.filter((x) => x.classId === c.id).length > round) continue;
    const pick = candidates
      .filter((g) => fits(g, c) && !chosen.some((x) => x.gem.id === g.id))
      .sort((a, b) => gain(b) - gain(a) || a.id.localeCompare(b.id))[0];
    if (pick !== undefined) take(c.id, pick);
  }
}
const profiles = Object.keys(suite.profiles);
const cases = chosen.map((x, i) => ({
  id: `${x.classId.toLowerCase()}-${x.gem.id.replace(sel.gemIdPrefix, "").toLowerCase()}`,
  mainSkillId: x.gem.id,
  classId: x.classId,
  profiles: i < sel.seeds.length ? profiles : [profiles[i % profiles.length]],
}));
process.stdout.write(`${JSON.stringify(cases, null, 2)}\n`);
