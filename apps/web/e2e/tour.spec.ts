import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

/*
 * The guided tour in the desktop app: it starts on its own at the first launch, lights one element
 * per step, steps with the buttons and arrow keys, can be skipped, and is remembered. The desktop
 * bridge is a stub, so no app or server is needed. With TOUR_SHOTS=<dir> the test also writes
 * screenshots for looking at the result; there is no pixel baseline.
 */
const shots = process.env["TOUR_SHOTS"];

const status = {
  appVersion: "1.2.3",
  server: { state: "ready", port: 1, calcEngine: "pob", dataReleaseId: "poe2-1.0.0+r1" },
  update: { state: "idle", checkedAt: "2026-12-05T10:00:00Z" },
  data: { state: "idle" },
  patch: { state: "unknown" },
};

async function openDesktop(page: Page, saved?: string) {
  await page.addInitScript(
    ([stub, key, value]) => {
      (window as unknown as { astrolabe: unknown }).astrolabe = {
        getStatus: () => Promise.resolve(stub),
        onStatus: () => () => undefined,
      };
      if (value !== undefined && window.localStorage.getItem(key as string) === null) {
        window.localStorage.setItem(key as string, value as string);
      }
    },
    [status, "astrolabe.tour.v1", saved] as const,
  );
  await page.route("**/api/**", (route) => route.fulfill({ json: { guides: [], archived: [] } }));
  await page.goto("/#/guide");
}

async function shot(page: Page, name: string) {
  if (shots === undefined) return;
  mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(450); // the frame glides between steps
  const size = page.viewportSize();
  await page.screenshot({ path: join(shots, `${name}-${size?.width ?? 0}.png`) });
}

test("the tour starts by itself, lights each step and is remembered", async ({ page }) => {
  await openDesktop(page);
  const card = page.getByRole("dialog");
  await expect(card).toContainText("Welcome to Astrolabe", { timeout: 5000 });
  await expect(card).toContainText("Step 1 of 8");
  await shot(page, "1-welcome");

  await page.keyboard.press("ArrowRight");
  await expect(card).toContainText("Connect Claude first");
  await expect(page).toHaveURL(/#\/setup$/);
  const spot = page.locator(".ef-tour__spot");
  await expect(spot).toBeVisible();
  await expect
    .poll(async () => {
      const lit = await spot.boundingBox();
      const link = await page.locator('[data-tour="nav-setup"]').boundingBox();
      return lit !== null && link !== null && Math.abs(lit.x - (link.x - 6)) < 2;
    })
    .toBe(true);
  await shot(page, "2-connect");

  await page.getByRole("button", { name: "Next step" }).click();
  await expect(card).toContainText("Plan a build");
  await shot(page, "3-plan");

  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Next step" }).click();
  await expect(card).toContainText("Tools");
  await shot(page, "6-tools");
  await page.getByRole("button", { name: "Next step" }).click();
  await expect(card).toContainText("Is everything ready?");
  await shot(page, "7-status");
  await page.getByRole("button", { name: "Next step" }).click();
  await expect(card).toContainText("Step 8 of 8");
  await shot(page, "8-about");

  await page.getByRole("button", { name: "Finish tour" }).click();
  await expect(card).toHaveCount(0);
  await expect(page).toHaveURL(/#\/guide$/);

  await page.reload();
  await page.waitForTimeout(1500);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Take the guided tour" }).click();
  await expect(page.getByRole("dialog")).toContainText("Step 1 of 8");
});

test("the tour can be skipped with Escape and does not block the app afterwards", async ({
  page,
}) => {
  await openDesktop(page);
  await expect(page.getByRole("dialog")).toBeVisible({ timeout: 5000 });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(page).toHaveURL(/#\/plan$/);
});
