#!/usr/bin/env node
// Adds builds of our own guides to the golden corpus (evals/golden) as a regression corpus.
//
//   pnpm build
//   node tools/make-golden-builds.mjs --catalog <catalog-dir> [--pob-home <dir>] \
//     [--max-stages 8] [--force] [--target <name>=<target.json>] \
//     <name>=<guide-file-or-view.json> [<name>=<…> …]
//
// Builds per guide:
// - progression stages (at most --max-stages, spread evenly): the stage's BuildState, with the
//   primary calc profile (first of config/agents/stages.json s6.calcProfiles); the last stage
//   (endgame) with every profile the guide measured it with;
// - gear tiers: the endgame build wearing the tier's items, as S7 measured it (`geared()` in
//   packages/agents), once per stored tier result. The base state is the run's S5 target
//   (--target, see evals/golden/sources/) or else the endgame stage; the one whose PoB calcId
//   equals the stored one is taken.
//
// Each build goes into the headless PoB worker pool the way the server does it (class base
// build plus patch, item text from the catalog of the data release) with the profile's Config
// tab overrides, and PoB's own XML export is stored as evals/golden/builds/<id>.xml. No number
// is written: expected values come from `python tools/golden_builds.py record --missing`.
//
// Cross-checks, each failure is an error and the build is not written:
// - the state calculated with the profile must give the guide's stored result (calcRef) for
//   every compared stat of evals/golden/config.json (calcIds are not compared: they cover the
//   data hash of the PoB install and the saved XML text, which differ between machines);
// - the exported XML, loaded again and calculated as saved, must give the same values.
// A stage PoB does not apply exactly (patch diverged) is skipped and reported.
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { resolve, join, relative } from "node:path";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const GOLDEN = join(ROOT, "evals", "golden");
export const ORIGIN = "headless-export";

// --- pure helpers (tested in tools/make-golden-builds.test.mjs) -------------

/**
 * Picks at most `max` stages spread evenly over the progression, always keeping the first and
 * the last stage (campaign start and endgame). Order is kept.
 */
export function selectStages(stages, max) {
  if (!Number.isInteger(max) || max < 1) throw new Error(`max must be a positive integer: ${max}`);
  if (stages.length <= max) return [...stages];
  if (max === 1) return [stages.at(-1)];
  const picked = new Set();
  for (let i = 0; i < max; i++) picked.add(Math.round((i * (stages.length - 1)) / (max - 1)));
  return [...picked].sort((a, b) => a - b).map((i) => stages[i]);
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Lowercase, hyphens only: what evals/golden/manifest.json expects of an id. */
export function slug(text) {
  const s = String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!SLUG.test(s)) throw new Error(`cannot make an id part from ${JSON.stringify(text)}`);
  return s;
}

/** `guide-<name>-<part>…-<profile>`; the profile is always part of the id. */
export function goldenId(name, parts, profile) {
  return ["guide", name, ...parts, profile].map(slug).join("-");
}

/**
 * Profiles a stage is exported with: every stored profile for the last stage (endgame), only
 * the primary one elsewhere. Profiles follow `order`; ones without a stored result are left out.
 */
export function stageProfiles(stored, order, isLast) {
  const available = order.filter((p) => stored[p]?.status === "ok");
  return isLast ? available : available.filter((p) => p === order[0]);
}

/** The jobs of one guide: stages, then gear tiers without repeating the same build. */
export function planJobs(guide, { maxStages, profileOrder }) {
  const all = guide.progression.stages;
  const stages = selectStages(all, maxStages);
  const jobs = stages.flatMap((stage) =>
    stageProfiles(stage.calcs, profileOrder, stage === all.at(-1)).map((profile) => ({
      kind: "stage",
      parts: [stage.key],
      label: `stage ${stage.key}`,
      profile,
      calcId: stage.calcs[profile].calcId,
      states: [stage.state],
    })),
  );
  // A tier with the same calcId, or with the same items and profile, is the same build.
  const seen = new Set();
  for (const tier of guide.gear.tiers) {
    const items = tier.slots.map((s) => ({ slot: s.slot, item: s.target }));
    for (const [profile, outcome] of Object.entries(tier.calcs)) {
      const sameItems = `${profile}\n${JSON.stringify(items)}`;
      if (outcome.status !== "ok" || seen.has(outcome.calcId) || seen.has(sameItems)) continue;
      seen.add(outcome.calcId).add(sameItems);
      jobs.push({
        kind: "gear",
        parts: ["gear", tier.budgetTier],
        label: `gear tier ${tier.budgetTier}`,
        profile,
        calcId: outcome.calcId,
        items,
      });
    }
  }
  return jobs;
}

/** The base state wearing exactly the given items (as `geared()` in packages/agents). */
export function withItems(state, items) {
  return { ...state, items };
}

/** The BuildState with the calc profile's Config tab overrides as its config. */
export function stateForProfile(state, profile) {
  const config = { ...state.config };
  for (const { key, value } of profile.config) config[key] = value;
  return { ...state, config };
}

/** Stats of `keys` that differ between two results beyond the tolerance (missing ≠ 0). */
export function statDiffs(actual, expected, keys, tol) {
  return keys.filter((k) => {
    const a = actual[k];
    const e = expected[k];
    if (a === undefined || e === undefined) return a !== e;
    return !(Math.abs(a - e) <= Math.max(tol.absolute, Math.abs(e) * tol.relative));
  });
}

export function manifestEntry({ id, source, guideFile, job, profile, dataReleaseId, pob, base }) {
  const config = profile.config.map((c) => `${c.key}=${c.value}`).join(", ") || "none";
  return {
    id,
    source,
    origin: ORIGIN,
    note:
      `${job.label} of guide ${guideFile} (data release ${dataReleaseId})` +
      (base === undefined ? "" : `, base state ${base}`) +
      `, calc profile ${profile.id} (Config tab: ${config}), exported by headless PoB ` +
      `${pob.version} (commit ${pob.commit}) via tools/make-golden-builds.mjs; matches ` +
      `${job.calcId} of the guide.`,
  };
}

/** Adds entries; an id that is already in the manifest is kept as it is unless `force`. */
export function mergeManifest(manifest, added, force = false) {
  const builds = [...manifest.builds];
  for (const entry of added) {
    const at = builds.findIndex((b) => b.id === entry.id);
    if (at < 0) builds.push(entry);
    else if (force) builds[at] = entry;
  }
  return { ...manifest, builds };
}

/** The pinned PoB commit of tools/setup_pob.sh (POB_REF in the environment overrides). */
export function pinnedPobRef(setupScript, env = process.env) {
  if (env.POB_REF) return env.POB_REF;
  const m = /^POB_REF="\$\{POB_REF:-([0-9a-f]+)\}"/m.exec(setupScript);
  return m?.[1];
}

// --- main -------------------------------------------------------------------

function parseCli(argv) {
  const args = [...argv];
  const flags = (name) => {
    const out = [];
    for (let i = args.indexOf(name); i >= 0; i = args.indexOf(name)) {
      out.push(args.splice(i, 2)[1]);
    }
    return out;
  };
  const toggle = (name) => {
    const i = args.indexOf(name);
    if (i >= 0) args.splice(i, 1);
    return i >= 0;
  };
  const pair = (a) => {
    const at = a?.indexOf("=") ?? -1;
    return at < 1 ? undefined : { name: a.slice(0, at), path: a.slice(at + 1) };
  };
  const opts = {
    catalog: flags("--catalog")[0],
    pobHome: flags("--pob-home")[0] ?? join(ROOT, ".pob"),
    maxStages: Number(flags("--max-stages")[0] ?? "8"),
    targets: flags("--target").map(pair),
    force: toggle("--force"),
  };
  opts.inputs = args.map(pair);
  return opts;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (cause) {
    throw new Error(`cannot read ${path}`, { cause });
  }
}

function pobCommit(pobHome) {
  const head = join(pobHome, "PathOfBuilding-PoE2", ".git", "HEAD");
  const text = existsSync(head) ? readFileSync(head, "utf8").trim() : "";
  if (!/^[0-9a-f]{40}$/.test(text)) {
    throw new Error(`cannot read the PoB commit from ${head} (expected a detached HEAD)`);
  }
  const pinned = pinnedPobRef(readFileSync(join(ROOT, "tools", "setup_pob.sh"), "utf8"));
  if (pinned !== text) {
    throw new Error(`PoB in ${pobHome} is at ${text}, tools/setup_pob.sh pins ${pinned}`);
  }
  return text;
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  if (
    !opts.catalog ||
    opts.inputs.length === 0 ||
    opts.inputs.includes(undefined) ||
    opts.targets.includes(undefined)
  ) {
    console.error(
      "Usage: node tools/make-golden-builds.mjs --catalog <dir> [--pob-home <dir>] " +
        "[--max-stages N] [--force] [--target <name>=<target.json>] <name>=<guide-file> …",
    );
    process.exit(2);
  }
  const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
  const guideContracts = await load("packages/contracts/dist/guide/index.js");
  const buildContracts = await load("packages/contracts/dist/build/index.js");
  const server = await load("apps/server/dist/index.js");
  const calc = await load("apps/calc/dist/index.js");

  const commit = pobCommit(opts.pobHome);
  const profiles = await calc.loadCalcProfiles(join(ROOT, "config", "calc-profiles"));
  const profileOrder = readJson(join(ROOT, "config", "agents", "stages.json")).s6.calcProfiles;
  const golden = readJson(join(GOLDEN, "config.json"));
  const targets = new Map(
    opts.targets.map(({ name, path }) => [
      name,
      {
        path: relative(ROOT, resolve(path)),
        state: buildContracts.BuildState.parse(readJson(path).state),
      },
    ]),
  );

  const catalog = await server.loadCatalogRelease(opts.catalog);
  const logger = server.createStderrLogger("make-golden-builds");
  const pool = await calc.startCalcPool({
    root: ROOT,
    install: calc.pobInstallFromHome(opts.pobHome),
    dataReleaseId: catalog.dataReleaseId,
  });
  const pob = new server.PobCalc({
    pool,
    bases: new server.ClassBaseBuilds(pool),
    renderItem: server.createItemRenderer(catalog),
    logger,
  });
  const pobInfo = { version: pool.meta.pobVersion, commit };
  // Neither the calcId (it covers the data hash of the PoB install) nor the input hash (the
  // saved XML text) is the same on another machine with the same pinned PoB, so a candidate
  // state is accepted when it reproduces the guide's stored values.
  const statsOf = (state, profile) =>
    pob.withBuild(state, async (handle) => {
      const r = await pool.request("calc.stats", { handle, profile });
      return r.stats;
    });
  /** Exports `state` with the profile's config; the XML must reproduce `stored` as saved. */
  const exportChecked = async (state, profile, stored) => {
    const xml = await pob.withBuild(stateForProfile(state, profile), async (handle) => {
      const exported = await pool.request("build.export", { handle, format: "xml" });
      return exported.payload;
    });
    const loaded = await pool.request("build.load", { format: "xml", payload: xml });
    try {
      const again = await pool.request("calc.stats", {
        handle: loaded.handle,
        profile: "as-saved",
      });
      return {
        xml,
        diffs: statDiffs(again.stats, stored.stats, golden.compareStats, golden.tolerance),
      };
    } finally {
      await pool.request("build.release", { handle: loaded.handle });
    }
  };

  const manifestPath = join(GOLDEN, "manifest.json");
  const manifest = readJson(manifestPath);
  const known = new Set(manifest.builds.map((b) => b.id));
  const added = [];
  const problems = [];
  const counts = [];
  mkdirSync(join(GOLDEN, "builds"), { recursive: true });
  try {
    for (const { name, path } of opts.inputs) {
      const raw = readJson(path);
      const guide = guideContracts.PublishedGuide.parse(raw.guide);
      const results = raw.results ?? {};
      const release = guide.metadata.dataReleaseId;
      if (release !== catalog.dataReleaseId) {
        throw new Error(`${name}: guide is of ${release}, catalog of ${catalog.dataReleaseId}`);
      }
      const guideFile = relative(ROOT, resolve(path)).replaceAll("\\", "/");
      const target = targets.get(name);
      const endgame = guide.progression.stages.at(-1).state;
      const tally = { name, stage: 0, gear: 0 };
      for (const job of planJobs(guide, { maxStages: opts.maxStages, profileOrder })) {
        const id = goldenId(name, job.parts, job.profile);
        if (known.has(id) && !opts.force) {
          console.log(`${id}: already in the manifest, kept`);
          continue;
        }
        const profile = profiles.get(job.profile);
        const stored = results[job.calcId];
        if (profile === undefined || stored === undefined) {
          problems.push(
            `${id}: ${profile ? `stored result ${job.calcId} missing` : "unknown profile"}`,
          );
          continue;
        }
        const bases =
          job.kind === "stage"
            ? [{ state: job.states[0] }]
            : [
                ...(target
                  ? [{ state: withItems(target.state, job.items), base: target.path }]
                  : []),
                { state: withItems(endgame, job.items), base: "endgame stage" },
              ];
        try {
          let chosen;
          const tried = [];
          for (const candidate of bases) {
            const stats = await statsOf(candidate.state, job.profile);
            const diffs = statDiffs(stats, stored.stats, golden.compareStats, golden.tolerance);
            if (diffs.length === 0) {
              chosen = candidate;
              break;
            }
            tried.push(`${candidate.base ?? "stage state"} differs in ${diffs.join(", ")}`);
          }
          if (chosen === undefined) {
            problems.push(
              `${id}: no base state reproduces the values of ${job.calcId} of the guide (${tried.join("; ")})`,
            );
            continue;
          }
          const { xml, diffs } = await exportChecked(chosen.state, profile, stored);
          if (diffs.length > 0) {
            problems.push(`${id}: exported XML differs from ${job.calcId} in ${diffs.join(", ")}`);
            continue;
          }
          const source = `evals/golden/builds/${id}.xml`;
          writeFileSync(join(ROOT, source), xml.endsWith("\n") ? xml : `${xml}\n`);
          const stale = join(GOLDEN, "expected", `${id}.json`);
          if (existsSync(stale)) rmSync(stale); // only reached with --force: record anew
          added.push(
            manifestEntry({
              id,
              source,
              guideFile,
              job,
              profile,
              dataReleaseId: release,
              pob: pobInfo,
              base: job.kind === "gear" ? chosen.base : undefined,
            }),
          );
          tally[job.kind]++;
          console.log(
            `${id}: exported, matches ${job.calcId} (${Math.round(xml.length / 1024)} KiB)`,
          );
        } catch (error) {
          if (error?.kind !== "patch_diverged") throw error;
          problems.push(`${id}: skipped, ${error.message}`);
        }
      }
      counts.push(tally);
    }
  } finally {
    await pob.close();
    await pool.close();
  }
  const merged = mergeManifest(manifest, added, opts.force);
  writeFileSync(manifestPath, `${JSON.stringify(merged, null, 2)}\n`);
  for (const c of counts) console.log(`${c.name}: ${c.stage} stage builds, ${c.gear} gear builds`);
  for (const p of problems) console.error(`ERROR ${p}`);
  console.log(
    `Added ${added.length} builds, ${problems.length} errors. Next: golden_builds.py record --missing`,
  );
  if (problems.length > 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
