#!/usr/bin/env node
/**
 * Cuts the eval catalog (fixtures/catalog.json) out of a published data release: the release
 * record plus every entity the reference guides and the benchmark suite refer to, copied
 * unchanged. Classes and ascendancies are copied whole (the suite checks every class).
 *
 *   pnpm --filter @astrolabe/evals-guides build
 *   node evals/guides/scripts/make-catalog-fixture.mjs \
 *     --catalog <unpacked release dir> --asset <catalog-….tar.gz> --sha256 <hash of the asset> \
 *     --suite evals/guides/suite.json --out evals/guides/fixtures/catalog.json \
 *     evals/reference-builds/*.view.json
 *
 * A guide is read from a guide view (`.guide`), a guide file (`.guide`) or a bare GuideDocument.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { collectGuideRefs } from "@astrolabe/revalidate";
import { refSites, EVAL_CATALOG_FORMAT, EvalCatalogFile } from "../dist/index.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    catalog: { type: "string" },
    asset: { type: "string" },
    sha256: { type: "string" },
    suite: { type: "string" },
    out: { type: "string" },
  },
});
for (const flag of ["catalog", "asset", "sha256", "suite", "out"]) {
  if (values[flag] === undefined) throw new Error(`--${flag} is required`);
}
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const manifest = readJson(join(values.catalog, "manifest.json"));
const wanted = new Map();
const want = (kind, id) => {
  const ids = wanted.get(kind) ?? new Set();
  ids.add(id);
  wanted.set(kind, ids);
};
for (const path of positionals) {
  const raw = readJson(path);
  const guide = raw.guide ?? raw;
  if (guide.metadata?.dataReleaseId !== manifest.release.id) {
    throw new Error(
      `${path} is of ${guide.metadata?.dataReleaseId}, the release is ${manifest.release.id}`,
    );
  }
  for (const site of refSites(guide)) want(site.ref.kind, site.ref.id);
  for (const ref of collectGuideRefs(guide)) want(ref.kind, ref.id);
}
const suite = readJson(values.suite);
for (const c of suite.cases) {
  want("gem", c.mainSkillId);
  want("characterClass", c.classId);
}
const whole = new Set(["characterClass", "ascendancy"]);
const shards = manifest.shards
  .filter((s) => whole.has(s.kind) || wanted.has(s.kind))
  .map((s) => {
    const shard = readJson(join(values.catalog, s.path));
    const ids = wanted.get(s.kind) ?? new Set();
    return {
      ...shard,
      entities: whole.has(s.kind) ? shard.entities : shard.entities.filter((e) => ids.has(e.id)),
    };
  });
const file = EvalCatalogFile.parse({
  format: EVAL_CATALOG_FORMAT,
  version: 1,
  release: manifest.release,
  source: { asset: values.asset, sha256: values.sha256 },
  shards,
});
writeFileSync(values.out, `${JSON.stringify(file)}\n`);
const counts = file.shards.map((s) => `${s.kind} ${String(s.entities.length)}`).join(", ");
process.stdout.write(`${values.out}: ${counts}\n`);
