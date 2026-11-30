import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

// Fonts are bundled; wait for them so screenshots never catch a fallback font.
async function open(page: Page, hash: string) {
  await page.goto(`/${hash}`);
  await page.evaluate(() => document.fonts.ready);
}

test("design-system gallery renders every building block", async ({ page }) => {
  await open(page, "#/design");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Design System");
  for (const title of ["Colours", "Typography", "Buttons", "Tabs", "Item Cards"]) {
    await expect(page.getByRole("region", { name: title })).toBeVisible();
  }
  await expect(page).toHaveScreenshot("design-system.png", { fullPage: true });
});
