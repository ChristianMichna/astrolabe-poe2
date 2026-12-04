import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

/*
 * The saved-guides list with the API answer from the server's arrangement (contracts 0.38.0):
 * one guide per build in the list, older copies and outdated guides in the archive. The answer is
 * a fixture, so no server or run is needed. With GUIDE_LIST_SHOTS=<dir> the test also writes
 * screenshots for looking at the result; there is no pixel baseline.
 */
const shots = process.env["GUIDE_LIST_SHOTS"];
const base = {
  dataReleaseId: "poe2-0.5.5.11+r16",
  origin: "run",
  mode: { hardcore: false, ssf: false },
};
const answer = {
  guides: [
    {
      ...base,
      guideId: "guide-lightning-arrow",
      generatedAt: "2026-11-29T09:12:00Z",
      ascendancyId: "Ranger1",
      ascendancyName: "Deadeye",
      mainSkillId: "LightningArrow",
      mainSkillName: "Lightning Arrow",
      current: true,
    },
    {
      ...base,
      guideId: "guide-boneshatter",
      generatedAt: "2026-11-28T22:34:00Z",
      origin: "imported",
      dataReleaseId: "poe2-0.5.5.10+r15",
      current: false,
      carriedOver: {
        fromReleaseId: "poe2-0.5.5.10+r15",
        verdict: "unaffected",
        checkedAt: "2026-11-29T18:00:00Z",
      },
      ascendancyId: "Warrior1",
      ascendancyName: "Titan",
      mainSkillId: "Boneshatter",
      mainSkillName: "Boneshatter",
    },
  ],
  archived: [
    {
      ...base,
      guideId: "guide-lightning-arrow-test",
      generatedAt: "2026-11-26T14:03:00Z",
      ascendancyId: "Ranger1",
      ascendancyName: "Deadeye",
      mainSkillId: "LightningArrow",
      mainSkillName: "Lightning Arrow",
      current: true,
      reason: "superseded",
      supersededBy: "guide-lightning-arrow",
    },
    {
      ...base,
      guideId: "guide-ice-nova",
      dataReleaseId: "poe2-0.5.5.9+r14",
      generatedAt: "2026-11-26T08:40:00Z",
      ascendancyId: "Witch1",
      ascendancyName: "Infernalist",
      mainSkillId: "IceNova",
      mainSkillName: "Ice Nova",
      current: false,
      reason: "older-data",
    },
  ],
};

test("the guide list shows each build once and keeps the rest in a closed archive", async ({
  page,
}, testInfo) => {
  await page.route("**/api/guides", (route) => route.fulfill({ status: 200, json: answer }));
  await page.route("**/api/guides/patch-status", (route) =>
    route.fulfill({
      status: 200,
      json: { enabled: true, releaseId: "poe2-0.5.5.11+r16", running: false, guides: [] },
    }),
  );
  // The list needs the desktop app; a minimal bridge stands in for it.
  await page.addInitScript(() => {
    // The first start offer is not what this test looks at.
    window.localStorage.setItem("astrolabe.claudeSetupSeen", "1");
    const status = {
      appVersion: "0.0.0",
      server: { state: "ready", port: 1, calcEngine: "pob", dataReleaseId: "poe2-0.5.5.11+r16" },
      update: { state: "idle" },
      data: { state: "idle" },
      patch: { state: "unknown" },
    };
    (window as unknown as { astrolabe: unknown }).astrolabe = {
      getStatus: () => Promise.resolve(status),
      onStatus: () => () => undefined,
    };
  });
  await page.goto("/#/guide");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Saved guides");
  const hrefs = () =>
    page
      .locator("ul.guide-list a.guide-list__link")
      .evaluateAll((links) => links.map((a) => a.getAttribute("href")));
  const archive = page.locator("details.guide-archive");
  await expect(archive).toHaveJSProperty("open", false);
  await expect(page.getByText("Earlier versions and older game data (2)")).toBeVisible();
  expect(await hrefs()).toHaveLength(4);
  await expect(page.locator("details.guide-archive li")).toHaveCount(2);
  if (shots !== undefined) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, `guide-list-closed-${testInfo.project.name}.png`) });
  }
  await archive.locator("summary").click();
  await expect(page.getByText("Replaced by another guide of the same build")).toBeVisible();
  await expect(page.getByText("Older game data", { exact: true })).toBeVisible();
  await expect(page.getByText("Checked for the current patch")).toBeVisible();
  if (shots !== undefined) {
    await page.screenshot({ path: join(shots, `guide-list-open-${testInfo.project.name}.png`) });
  }
});
