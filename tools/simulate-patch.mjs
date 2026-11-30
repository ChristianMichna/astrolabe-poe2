#!/usr/bin/env node
// Rehearsal helper for patch day (docs/day0-runbook.md, "Generalprobe lokal"):
// derives a *synthetic* next data release from a built catalog directory, so the
// release chain (diff, sweeper, carry-over, catalog-only mode) can be exercised
// without waiting for a real patch. The result is for local rehearsal only and is
// never published.
//
//   node tools/simulate-patch.mjs <catalogDir> <outDir> --game-version 1.0.0.1 --pob-version 0.23.1 \
//     [--revision 1] [--remove gem:<id> ...] [--touch mod:<id> ...]
//
// --remove drops one entity; --touch raises the first top-level number of one entity by one
// (an entity without one is an error), which reads as `changed`.
// Shard hashes and counts are recomputed, `previousReleaseId` is set; `assets` is linked,
// not copied. Run `astrolabe-data catalog-diff <catalogDir> <outDir>` afterwards to write
// the diff, exactly as the real pipeline does.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "game-version": { type: "string" },
    "pob-version": { type: "string" },
    revision: { type: "string", default: "1" },
    remove: { type: "string", multiple: true, default: [] },
    touch: { type: "string", multiple: true, default: [] },
  },
});
const [from, out] = positionals;
if (!from || !out || !values["game-version"] || !values["pob-version"]) {
  console.error("usage: simulate-patch.mjs <catalogDir> <outDir> --game-version V --pob-version V");
  process.exit(2);
}
if (existsSync(out)) {
  console.error(`${out} exists; refusing to overwrite`);
  process.exit(2);
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const readJson = (dir, file) => JSON.parse(readFileSync(join(dir, file), "utf8"));
const split = (spec) => {
  const i = spec.indexOf(":");
  if (i < 1) throw new Error(`expected kind:id, got ${spec}`);
  return [spec.slice(0, i), spec.slice(i + 1)];
};

const manifest = readJson(from, "manifest.json");
const oldId = manifest.release.id;
const newId = `poe2-${values["game-version"]}+r${values.revision}`;
mkdirSync(out, { recursive: true });
if (existsSync(join(from, "assets"))) symlinkSync(join(from, "assets"), join(out, "assets"));

const removals = values.remove.map(split);
const touches = values.touch.map(split);
const done = new Set();

for (const entry of [...manifest.shards, ...manifest.indexes]) {
  const text = readFileSync(join(from, entry.path), "utf8");
  const shard = JSON.parse(text);
  if (manifest.indexes.includes(entry)) {
    // The mechanics index names entities by `ref`; it follows the release id and the removals.
    shard.dataReleaseId = newId;
    shard.pobVersion = values["pob-version"];
    shard.entities = shard.entities.filter(
      (e) => !removals.some(([k, id]) => k === e.ref?.kind && id === e.ref?.id),
    );
    const next = `${JSON.stringify(shard)}\n`;
    writeFileSync(join(out, entry.path), next);
    entry.sha256 = sha256(next);
    entry.count = shard.entities.length;
    continue;
  }
  shard.dataReleaseId = newId;
  shard.entities = shard.entities.filter((e) => {
    const hit = removals.find(([k, id]) => k === entry.kind && id === e.id);
    if (hit) done.add(hit.join(":"));
    return !hit;
  });
  for (const e of shard.entities) {
    const hit = touches.find(([k, id]) => k === entry.kind && id === e.id);
    if (!hit) continue;
    done.add(hit.join(":"));
    const numeric = Object.keys(e).find((k) => typeof e[k] === "number" && k !== "schemaVersion");
    // Only a field the patch check counts reads as `changed` (a description or picture does not).
    if (!numeric)
      throw new Error(`${hit.join(":")} has no top-level number to change; pick another entity`);
    e[numeric] += 1;
  }
  const next = `${JSON.stringify(shard)}\n`;
  writeFileSync(join(out, entry.path), next);
  entry.sha256 = sha256(next);
  entry.count = shard.entities.length;
}
for (const spec of [...removals, ...touches].map((s) => s.join(":"))) {
  if (!done.has(spec)) throw new Error(`no such entity: ${spec}`);
}

Object.assign(manifest.release, {
  id: newId,
  gameVersion: values["game-version"],
  pobVersion: values["pob-version"],
  pipelineRevision: Number(values.revision),
  previousReleaseId: oldId,
  createdAt: new Date().toISOString(),
});
delete manifest.release.diffPath;
writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${oldId} -> ${newId}: removed ${removals.length}, touched ${touches.length}`);
