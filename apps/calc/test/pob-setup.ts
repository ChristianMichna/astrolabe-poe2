import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CalcPool,
  type PoolEvent,
  loadCalcProfiles,
  loadPoolConfig,
  pobInstallFromHome,
} from "../src/index.ts";

/*
 * Shared setup for integration tests against the real, pinned Path of
 * Building. They need tools/setup_pob.sh (or the Windows setup in CI).
 * Without PoB they are skipped, unless ASTROLABE_REQUIRE_POB=1 (CI), where
 * a missing PoB fails.
 */

export const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
export const install = pobInstallFromHome(process.env.ASTROLABE_POB_HOME ?? join(repoRoot, ".pob"));
export const havePob =
  existsSync(install.luajit) && existsSync(join(install.srcDir, "HeadlessWrapper.lua"));

if (process.env.ASTROLABE_REQUIRE_POB === "1" && !havePob) {
  throw new Error(
    `ASTROLABE_REQUIRE_POB=1 but no PoB install at ${install.srcDir} / ${install.luajit}`,
  );
}

export const golden = (id: string): Promise<string> =>
  readFile(join(repoRoot, "evals", "golden", "builds", `${id}.xml`), "utf8");

export async function startPobPool(
  size: number,
  onEvent?: (event: PoolEvent) => void,
  configOverride: { fastTreeEval?: boolean } = {},
): Promise<CalcPool> {
  const config = await loadPoolConfig(join(repoRoot, "config", "calc", "pool.json"));
  return CalcPool.start({
    install,
    profiles: await loadCalcProfiles(
      fileURLToPath(new URL("./fixtures/calc-profiles", import.meta.url)),
    ),
    size,
    config: { ...config, ...configOverride },
    ...(onEvent === undefined ? {} : { onEvent }),
  });
}

function decodeXmlText(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Facts read from a build XML: allocated nodes, first gem, equipped slots with their item text. */
export function readBuild(xml: string): {
  nodes: string[];
  gemId: string;
  slots: { name: string; itemText: string }[];
} {
  const nodes = /<Spec [^>]*nodes="([^"]*)"/.exec(xml)?.[1]?.split(",") ?? [];
  const gemId = /<Gem [^>]*gemId="([^"]+)"/.exec(xml)?.[1] ?? "";
  const items = new Map<string, string>();
  for (const m of xml.matchAll(/<Item id="(\d+)"[^>]*>([\s\S]*?)<\/Item>/g)) {
    if (m[1] && m[2]) items.set(m[1], decodeXmlText(m[2].replace(/<ModRange[^>]*\/>/g, "")).trim());
  }
  const slots: { name: string; itemText: string }[] = [];
  for (const m of xml.matchAll(/<Slot itemId="(\d+)"[^>]*name="([^"]+)"/g)) {
    const text = m[1] ? items.get(m[1]) : undefined;
    if (m[2] && text) slots.push({ name: m[2], itemText: text });
  }
  return { nodes, gemId, slots };
}
