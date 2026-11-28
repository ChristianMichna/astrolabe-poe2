#!/usr/bin/env node
// Builds the reference builds of evals/reference-builds/ from stored guides.
//
//   node tools/make-reference-builds.mjs --catalog <catalog-dir> --out evals/reference-builds \
//     <name>=<guide-file-or-view.json> [<name>=<…> …]
//
// Input is a guide file (`GuideFile`: guide + stored PoB results) or a `GuideView` that the local
// server once answered. Neither is recalculated: the stored calc results are passed on as they
// are. Only the names, item cards and passive tree come from the catalog of the guide's data
// release, exactly as the server builds them (`buildGuideView`, `buildPassiveTreeData`).
// Writes <out>/<name>.view.json, <out>/tree.json and <out>/manifest.json.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const [, value] = args.splice(i, 2);
  return value;
};
const catalogDir = flag("--catalog");
const outDir = flag("--out");
const inputs = args.map((a) => {
  const at = a.indexOf("=");
  return at < 1 ? undefined : { name: a.slice(0, at), path: a.slice(at + 1) };
});
if (!catalogDir || !outDir || inputs.length === 0 || inputs.includes(undefined)) {
  console.error(
    "Usage: node tools/make-reference-builds.mjs --catalog <dir> --out <dir> <name>=<file> …",
  );
  process.exit(2);
}
const load = (rel) => import(pathToFileURL(resolve(rel)).href);
const guideContracts = await load("packages/contracts/dist/guide/index.js");
const server = await load("apps/server/dist/index.js");
const { buildGuideView } = await load("apps/server/dist/guides/guide-view.js");
const { buildPassiveTreeData } = await load("apps/server/dist/guides/tree-data.js");

const catalog = await server.loadCatalogRelease(catalogDir);
mkdirSync(outDir, { recursive: true });

const entries = [];
for (const { name, path } of inputs) {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  // A guide file carries guide + results; a view carries them under the same names.
  const guide = guideContracts.PublishedGuide.parse(raw.guide);
  if (raw.results === undefined || Object.keys(raw.results).length === 0) {
    console.error(`${name}: the input has no stored PoB results.`);
    process.exit(1);
  }
  const results = raw.results;
  const calc = { getResult: async (calcId) => results[calcId] };
  const view = guideContracts.GuideView.parse(await buildGuideView(guide, catalog, calc));
  if (!view.current) {
    console.error(
      `${name}: guide is of ${guide.metadata.dataReleaseId}, catalog of ${catalog.dataReleaseId}.`,
    );
    process.exit(1);
  }
  if (view.unresolved.length > 0) {
    console.error(`${name}: unresolved references: ${view.unresolved.slice(0, 10).join(", ")}`);
    process.exit(1);
  }
  writeFileSync(join(outDir, `${name}.view.json`), `${JSON.stringify(view)}\n`);
  entries.push({
    name,
    guideId: guide.metadata.guideId,
    skillIdea: guide.request.skillIdea,
    dataReleaseId: guide.metadata.dataReleaseId,
    pobVersion: guide.metadata.pobVersion,
    stages: guide.progression.stages.length,
    calcResults: Object.keys(view.results).length,
    unresolved: view.unresolved.length,
  });
  console.log(
    `${name}: ${entries.at(-1).calcResults} stored results, ${view.unresolved.length} unresolved`,
  );
}
const tree = guideContracts.PassiveTreeData.parse(buildPassiveTreeData(catalog));
writeFileSync(join(outDir, "tree.json"), `${JSON.stringify(tree)}\n`);
const manifest = {
  format: "astrolabe-reference-builds",
  version: 1,
  dataReleaseId: catalog.dataReleaseId,
  builds: entries,
};
writeFileSync(join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote ${entries.length} builds and the passive tree to ${outDir}`);
