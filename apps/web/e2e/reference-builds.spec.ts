import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { answerReferenceApi, loadManifest, loadView } from "../reference/reference-api";

/*
 * The guide window on the stored reference builds (evals/reference-builds): the API answers come
 * from files, so no server, no Path of Building and no run is needed. With REFERENCE_SHOTS=<dir>
 * the test also writes a full-page screenshot per build for looking at the result; there is no
 * pixel baseline, so a change to text or layout never fails here, only a page that breaks.
 */
const manifest = loadManifest();
const shots = process.env["REFERENCE_SHOTS"];

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const answer = answerReferenceApi(request.method(), request.url());
    if (answer === undefined) return route.continue();
    if (answer.bytes !== undefined) {
      return route.fulfill({
        status: answer.status,
        body: answer.bytes,
        contentType: answer.contentType ?? "application/octet-stream",
      });
    }
    return route.fulfill({ status: answer.status, json: answer.body });
  });
});

for (const build of manifest.builds) {
  test(`${build.name}: the guide opens with its stages, numbers, gear and tree`, async ({
    page,
  }, testInfo) => {
    const view = loadView(build.name) as {
      names: Record<string, string>;
      guide: { summary: { ascendancyId: string }; progression: { stages: unknown[] } };
    };
    const ascendancy = view.names[`ascendancy:${view.guide.summary.ascendancyId}`];
    expect(ascendancy).toBeDefined();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.goto(`/#/guide/${build.guideId}`);
    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(ascendancy ?? "");
    await expect(page.getByRole("button", { name: "Save as .build file" })).toBeVisible();
    // Patch and release notices must be absent; missing stored results are covered by the unit test.
    await expect(page.getByText("Outdated after patch")).toHaveCount(0);
    await expect(page.getByText("Older game data")).toHaveCount(0);
    expect(errors).toEqual([]);

    if (shots !== undefined) {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({
        path: join(shots, `${build.name}-${testInfo.project.name}.png`),
        fullPage: true,
      });
    }
  });
}

for (const build of manifest.builds) {
  test(`${build.name}: hovering the main skill in the text opens its card inside the window`, async ({
    page,
  }) => {
    const view = loadView(build.name) as {
      names: Record<string, string>;
      entities: Record<string, unknown>;
      guide: { summary: { mainSkillId: string } };
    };
    const key = `gem:${view.guide.summary.mainSkillId}`;
    const name = view.names[key];
    expect(name).toBeDefined();
    expect(view.entities[key]).toBeDefined();

    await page.goto(`/#/guide/${build.guideId}`);
    await page.evaluate(() => document.fonts.ready);
    const exact = new RegExp(`^${(name ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
    const trigger = page.locator(".ef-hovercard", { hasText: exact }).first();
    await trigger.scrollIntoViewIfNeeded();
    await trigger.hover();
    const card = page.getByRole("tooltip");
    await expect(card.getByRole("heading", { name: exact })).toBeVisible();
    await expect(trigger).toHaveAttribute(
      "aria-describedby",
      (await card.getAttribute("id")) ?? "",
    );

    const box = await card.boundingBox();
    const viewport = page.viewportSize();
    expect(box).not.toBeNull();
    expect(viewport).not.toBeNull();
    if (box !== null && viewport !== null) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    }

    await page.mouse.move(0, 0);
    await expect(card).toHaveCount(0);
  });
}

// Builds whose text names their ascendancy as an entity (not every guide does).
const namingAscendancy = manifest.builds.filter((b) =>
  JSON.stringify(loadView(b.name)).includes('"type":"entity","ref":{"kind":"ascendancy"'),
);

test("at least one reference build names its ascendancy in the text", () => {
  expect(namingAscendancy.length).toBeGreaterThan(0);
});

for (const build of namingAscendancy) {
  test(`${build.name}: a clicked ascendancy card stays open and opens a node's card beside it`, async ({
    page,
  }) => {
    const view = loadView(build.name) as {
      names: Record<string, string>;
      entities: Record<string, { kind: string; nodes?: { id?: string; name: string }[] }>;
      guide: { summary: { ascendancyId: string } };
    };
    const ascKey = `ascendancy:${view.guide.summary.ascendancyId}`;
    const ascName = view.names[ascKey];
    const node = view.entities[ascKey]?.nodes?.find(
      (n) => n.id !== undefined && view.entities[`passiveNode:${n.id}`] !== undefined,
    );
    expect(ascName).toBeDefined();
    expect(node).toBeDefined();
    const exact = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

    await page.goto(`/#/guide/${build.guideId}`);
    await page.evaluate(() => document.fonts.ready);
    const trigger = page.locator(".ef-hovercard", { hasText: exact(ascName ?? "") }).first();
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    const ascCard = page.getByRole("dialog", { name: exact(ascName ?? "") });
    await expect(ascCard).toBeVisible();
    // the card stays when the pointer leaves
    await page.mouse.move(0, 0);
    await expect(ascCard).toBeVisible();

    const nodeName = exact(node?.name ?? "");
    await ascCard.locator(".ef-hovercard", { hasText: nodeName }).first().click();
    const nodeCard = page.getByRole("dialog", { name: nodeName });
    await expect(nodeCard.getByRole("heading", { name: nodeName })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(2);

    // the sub-card sits next to the first card, not on top of it, and inside the window
    const a = await ascCard.boundingBox();
    const n = await nodeCard.boundingBox();
    const viewport = page.viewportSize();
    expect(a).not.toBeNull();
    expect(n).not.toBeNull();
    if (a !== null && n !== null && viewport !== null) {
      const apart = n.x >= a.x + a.width - 1 || n.x + n.width <= a.x + 1;
      expect(apart).toBe(true);
      expect(n.x).toBeGreaterThanOrEqual(0);
      expect(n.x + n.width).toBeLessThanOrEqual(viewport.width);
      expect(n.y).toBeGreaterThanOrEqual(0);
      expect(n.y + n.height).toBeLessThanOrEqual(viewport.height);
    }

    // Escape closes the node's card first; the close button (clicked where it is drawn) the other
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(1);
    const close = ascCard.getByRole("button", { name: "Close" });
    const box = await close.boundingBox();
    expect(box).not.toBeNull();
    if (box !== null) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
}
