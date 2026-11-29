#!/usr/bin/env node
// Screenshots of the guide window for the layout pass of the guide critic
// (docs/guide-critic/layout-checklist.md): every reference build at each width, the first screen
// and the whole page. Starts the reference mode of apps/web itself (no server, no PoB).
//
//   node tools/guide-screens.mjs --out <dir> [--widths 1920,2560,3840] [--builds a,b]
//
// Writes <dir>/<build>-<width>-fold.png and <dir>/<build>-<width>-full.png.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
};
const out = flag("--out");
if (out === undefined) {
  console.error(
    "Usage: node tools/guide-screens.mjs --out <dir> [--widths 1920,2560,3840] [--builds a,b]",
  );
  process.exit(2);
}
// Common monitor sizes at 16:9; the width is what the layout pass judges.
const widths = (flag("--widths") ?? "1920,2560,3840").split(",").map(Number);
if (widths.some((w) => !Number.isInteger(w) || w < 800))
  throw new Error("--widths: whole pixel widths");
const manifest = JSON.parse(
  readFileSync(join(root, "evals/reference-builds/manifest.json"), "utf8"),
);
const wanted = flag("--builds")?.split(",");
const builds = manifest.builds.filter((b) => wanted === undefined || wanted.includes(b.name));
if (builds.length === 0) throw new Error("No reference build matches --builds.");

const PORT = 5199;
const STARTUP_MS = 60_000;
const web = join(root, "apps/web");
const vite = spawn(
  process.platform === "win32" ? "pnpm.cmd" : "pnpm",
  [
    "exec",
    "vite",
    "--mode",
    "reference",
    "--host",
    "127.0.0.1",
    "--port",
    String(PORT),
    "--strictPort",
  ],
  // pnpm is a .cmd script on Windows, which spawn only starts through a shell.
  { cwd: web, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" },
);
let log = "";
vite.stdout.on("data", (d) => (log += d));
vite.stderr.on("data", (d) => (log += d));

const base = `http://127.0.0.1:${String(PORT)}`;
async function waitForServer() {
  const until = Date.now() + STARTUP_MS;
  while (Date.now() < until) {
    if (vite.exitCode !== null) throw new Error(`vite exited early:\n${log}`);
    try {
      const res = await fetch(base);
      if (res.ok) return;
    } catch {
      // not listening yet; retried until STARTUP_MS
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`vite did not answer within ${String(STARTUP_MS)} ms:\n${log}`);
}

const { chromium } = createRequire(join(web, "package.json"))("@playwright/test");
let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  mkdirSync(out, { recursive: true });
  for (const width of widths) {
    const page = await browser.newPage({
      viewport: { width, height: Math.round((width * 9) / 16) },
    });
    for (const build of builds) {
      await page.goto(`${base}/#/guide/${build.guideId}`);
      await page.getByRole("heading", { level: 1 }).waitFor();
      // Runs in the page, where `document` exists.
      // eslint-disable-next-line no-undef
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(out, `${build.name}-${String(width)}-fold.png`) });
      await page.screenshot({
        path: join(out, `${build.name}-${String(width)}-full.png`),
        fullPage: true,
      });
      console.log(`${build.name} @ ${String(width)} done`);
    }
    await page.close();
  }
} finally {
  await browser?.close();
  vite.kill();
}
