// Unit tests for the pure helpers of tools/make-golden-builds.mjs (no PoB, no build needed).
//   node --test tools/make-golden-builds.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  goldenId,
  manifestEntry,
  mergeManifest,
  pinnedPobRef,
  planJobs,
  selectStages,
  slug,
  stageProfiles,
  stateForProfile,
  statDiffs,
  withItems,
} from "./make-golden-builds.mjs";

const stages = (n) => Array.from({ length: n }, (_, i) => ({ key: `s${i}` }));
const keys = (list) => list.map((s) => s.key);
const ok = (calcId) => ({ status: "ok", calcId });

test("selectStages keeps every stage when there are few", () => {
  assert.deepEqual(keys(selectStages(stages(6), 8)), ["s0", "s1", "s2", "s3", "s4", "s5"]);
});

test("selectStages spreads evenly and keeps first and last", () => {
  assert.deepEqual(keys(selectStages(stages(10), 4)), ["s0", "s3", "s6", "s9"]);
  assert.deepEqual(keys(selectStages(stages(10), 2)), ["s0", "s9"]);
  assert.deepEqual(keys(selectStages(stages(10), 1)), ["s9"]);
});

test("selectStages rejects a non-positive limit", () => {
  assert.throws(() => selectStages(stages(3), 0));
  assert.throws(() => selectStages(stages(3), Number.NaN));
});

test("slug makes manifest-safe id parts", () => {
  assert.equal(slug("Act 1"), "act-1");
  assert.equal(slug("endgame"), "endgame");
  assert.throws(() => slug("--"));
});

test("goldenId always names the profile", () => {
  assert.equal(
    goldenId("lightning-arrow", ["act-1"], "mapping"),
    "guide-lightning-arrow-act-1-mapping",
  );
  assert.equal(
    goldenId("boneshatter", ["gear", "mid"], "pinnacle"),
    "guide-boneshatter-gear-mid-pinnacle",
  );
});

test("stageProfiles: all stored profiles for the last stage, the primary one elsewhere", () => {
  const stored = { pinnacle: ok("b"), mapping: ok("a"), broken: { status: "failed" } };
  const order = ["mapping", "pinnacle", "broken"];
  assert.deepEqual(stageProfiles(stored, order, true), ["mapping", "pinnacle"]);
  assert.deepEqual(stageProfiles(stored, order, false), ["mapping"]);
  assert.deepEqual(stageProfiles({ pinnacle: ok("b") }, order, false), []);
});

test("planJobs: stages, endgame twins, gear tiers deduplicated by calcId", () => {
  const guide = {
    progression: {
      stages: [
        { key: "act-1", state: { n: 1 }, calcs: { mapping: ok("c1"), pinnacle: ok("c2") } },
        { key: "endgame", state: { n: 2 }, calcs: { mapping: ok("c3"), pinnacle: ok("c4") } },
      ],
    },
    gear: {
      tiers: [
        {
          budgetTier: "start",
          slots: [{ slot: "Weapon 1", target: { k: 1 } }],
          calcs: { mapping: ok("g1") },
        },
        { budgetTier: "mid", slots: [], calcs: { mapping: ok("g1") } },
      ],
    },
  };
  const jobs = planJobs(guide, { maxStages: 8, profileOrder: ["mapping", "pinnacle"] });
  assert.deepEqual(
    jobs.map((j) => [j.parts.join("/"), j.profile, j.calcId]),
    [
      ["act-1", "mapping", "c1"],
      ["endgame", "mapping", "c3"],
      ["endgame", "pinnacle", "c4"],
      ["gear/start", "mapping", "g1"],
    ],
  );
  assert.deepEqual(jobs[3].items, [{ slot: "Weapon 1", item: { k: 1 } }]);
});

test("planJobs: a tier with the same items but another calcId is the same build", () => {
  const slots = [{ slot: "Weapon 1", target: { k: 1 } }];
  const guide = {
    progression: { stages: [] },
    gear: {
      tiers: [
        { budgetTier: "start", slots, calcs: { mapping: ok("g1") } },
        { budgetTier: "mid", slots, calcs: { mapping: ok("g2") } },
        { budgetTier: "end", slots: [], calcs: { mapping: ok("g3") } },
      ],
    },
  };
  const jobs = planJobs(guide, { maxStages: 8, profileOrder: ["mapping"] });
  assert.deepEqual(
    jobs.map((j) => j.calcId),
    ["g1", "g3"],
  );
});

test("withItems and stateForProfile return new states", () => {
  const state = { level: 1, items: [{ slot: "a" }], config: { a: 1 } };
  assert.deepEqual(withItems(state, []).items, []);
  const out = stateForProfile(state, { config: [{ key: "b", value: "x" }] });
  assert.deepEqual(out.config, { a: 1, b: "x" });
  assert.deepEqual(state, { level: 1, items: [{ slot: "a" }], config: { a: 1 } });
});

test("statDiffs uses the tolerance and treats missing values as differences", () => {
  const tol = { relative: 0.001, absolute: 0.01 };
  assert.deepEqual(statDiffs({ a: 1000.5, b: 1 }, { a: 1000, b: 1.5 }, ["a", "b"], tol), ["b"]);
  assert.deepEqual(statDiffs({}, { a: 0 }, ["a"], tol), ["a"]);
  assert.deepEqual(statDiffs({}, {}, ["a"], tol), []);
});

test("manifestEntry marks the origin and names guide, profile config and PoB commit", () => {
  const e = manifestEntry({
    id: "guide-x-act-1-pinnacle",
    source: "evals/golden/builds/guide-x-act-1-pinnacle.xml",
    guideFile: "examples/guides/x.json",
    job: { label: "stage act-1", calcId: "calc-1" },
    profile: { id: "pinnacle", config: [{ key: "enemyIsBoss", value: "Pinnacle" }] },
    dataReleaseId: "rel+r1",
    pob: { version: "v", commit: "c0ffee" },
  });
  assert.equal(e.origin, "headless-export");
  for (const part of ["x.json", "act-1", "rel+r1", "c0ffee", "enemyIsBoss=Pinnacle", "calc-1"]) {
    assert.ok(e.note.includes(part), part);
  }
});

test("mergeManifest appends new ids and keeps existing ones unless forced", () => {
  const manifest = { $comment: "c", builds: [{ id: "a", note: "old" }] };
  const added = [
    { id: "a", note: "new" },
    { id: "b", note: "b" },
  ];
  assert.deepEqual(mergeManifest(manifest, added).builds, [
    { id: "a", note: "old" },
    { id: "b", note: "b" },
  ]);
  assert.deepEqual(mergeManifest(manifest, added, true).builds[0], { id: "a", note: "new" });
  assert.equal(mergeManifest(manifest, added).$comment, "c");
});

test("pinnedPobRef reads tools/setup_pob.sh, POB_REF overrides", () => {
  const script = 'X=1\nPOB_REF="${POB_REF:-abc123}"   # comment\n';
  assert.equal(pinnedPobRef(script, {}), "abc123");
  assert.equal(pinnedPobRef(script, { POB_REF: "def" }), "def");
  assert.equal(pinnedPobRef("nothing", {}), undefined);
});
