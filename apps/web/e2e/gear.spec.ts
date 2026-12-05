import { expect, test } from "@playwright/test";
import { publishedGuide } from "../src/fixtures/guide-fixture";

const guideId = publishedGuide.metadata.guideId;
const slots = [
  ["Weapon 1", "rare", "Fixture Bow"],
  ["Weapon 2", "magic", "Fixture Shield"],
  ["Helmet", "rare", "Fixture Helm"],
  ["Amulet", "magic", "Fixture Amulet"],
  ["Body Armour", "unique", "Fixture Body"],
  ["Ring 1", "rare", "Fixture Ring A"],
  ["Ring 2", "rare", "Fixture Ring B"],
  ["Gloves", "normal", "Fixture Gloves"],
  ["Belt", "rare", "Fixture Belt"],
  ["Boots", "rare", "Fixture Boots"],
  ["Charm 1", "magic", "Fixture Charm"],
  ["Charm 2", "magic", "Fixture Charm"],
  ["Flask 1", "normal", "Fixture Flask"],
  ["Flask 2", "normal", "Fixture Flask"],
] as const;

const priorityOf = (slot: string, tier: string): "core" | "important" | "nice" => {
  if (/^(Flask|Charm)/.test(slot)) return "nice";
  if (/^(Weapon|Body|Helmet|Gloves|Boots)/.test(slot)) return "core";
  return tier === "tier-a" ? "important" : "core";
};

const tierA = publishedGuide.gear.tiers[0];
if (tierA === undefined) throw new Error("the fixture guide has no gear tier");
const tiers = ["tier-a", "tier-b"] as const;
const guide = {
  ...publishedGuide,
  gear: {
    tiers: tiers.map((budgetTier) => ({
      ...tierA,
      budgetTier,
      slots: slots.map(([slot]) => ({
        slot,
        priority: priorityOf(slot, budgetTier),
        target: tierA.slots[0]?.target,
        acquisition: "drop",
        cost: tierA.slots[0]?.cost,
      })),
    })),
  },
};

const view = {
  guide,
  catalogReleaseId: publishedGuide.metadata.dataReleaseId,
  current: true,
  gear: tiers.flatMap((budgetTier) =>
    slots.map(([slot, rarity, name]) => ({
      budgetTier,
      slot,
      target: {
        kind: rarity === "unique" ? "unique" : "crafted",
        ...(rarity === "unique" ? { name } : {}),
        rarityName: rarity,
        baseName: rarity === "unique" ? "Fixture Base" : name,
        ...(slot === "Helmet" ? { icon: "assets/items/Fixture_Helm.png" } : {}),
        itemClass: "fixture_class",
        implicits: [],
        explicits: [{ text: `${slot} modifier line` }],
      },
      alternatives: [],
    })),
  ),
  names: {},
  results: {},
  unresolved: [],
};

// a 1x1 transparent PNG
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

test.beforeEach(async ({ page }) => {
  await page.route("**/api/release-assets/**", (route) =>
    route.fulfill({ body: PNG, contentType: "image/png" }),
  );
  await page.route(`**/api/guides/${guideId}/view`, (route) => route.fulfill({ json: view }));
  await page.route("**/api/tree", (route) =>
    route.fulfill({ json: { passiveNodes: [], passiveGroups: [], skipped: [] } }),
  );
  await page.goto(`/#/guide/${guideId}`);
  await page.evaluate(() => document.fonts.ready);
});

test("the rings sit level on both sides of the body armour", async ({ page }) => {
  const box = async (slot: string) => {
    const b = await page.locator(".gear-cell", { hasText: slot }).first().boundingBox();
    if (b === null) throw new Error(`no cell for ${slot}`);
    return b;
  };
  const [r1, r2, body] = [await box("Ring 1"), await box("Ring 2"), await box("Body Armour")];
  expect(r1.y).toBe(r2.y);
  expect(r1.x + r1.width).toBeLessThanOrEqual(body.x);
  expect(r2.x).toBeGreaterThanOrEqual(body.x + body.width);
  await expect(page.locator(".gear-cell__icon").first()).toBeVisible();
  const shot = process.env["GEAR_SHOT"];
  if (shot !== undefined) await page.locator(".gear-doll").screenshot({ path: shot });
});

test("the hover card never keeps the next slot from being hovered", async ({ page }) => {
  const picked = page.locator(".gear-cell", { hasText: "Weapon 1" }).first();
  await picked.hover();
  await expect(picked.locator(".gear-cell__hover")).toBeVisible();
  const helmet = page.locator(".gear-cell", { hasText: "Helmet" }).first();
  await helmet.hover();
  const card = helmet.locator(".gear-cell__hover");
  await expect(card).toBeVisible();
  // Move the pointer onto the card's text, then straight to a neighbouring slot.
  const c = await card.boundingBox();
  if (c === null) throw new Error("no card");
  await page.mouse.move(c.x + c.width / 2, c.y + 40);
  await expect(card).toBeHidden();
  const body = page.locator(".gear-cell", { hasText: "Body Armour" }).first();
  await body.hover();
  await expect(body.locator(".gear-cell__hover")).toBeVisible();
});

test("a hovered slot's card is above the picked slot's detail card", async ({ page }) => {
  const helmet = page.locator(".gear-cell", { hasText: "Helmet" }).first();
  await helmet.hover();
  const card = helmet.locator(".gear-cell__hover");
  await expect(card).toBeVisible();
  // The card never takes the pointer, so let it take it for the hit test: what is topmost at its
  // centre and corners must be the card itself, whatever the detail card beside the doll holds.
  const onTop = await card.evaluate((el) => {
    el.style.pointerEvents = "auto";
    const r = el.getBoundingClientRect();
    return [
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.right - 4, r.top + 4],
      [r.right - 4, r.bottom - 4],
    ].every(([x, y]) => el.contains(document.elementFromPoint(x ?? 0, y ?? 0)));
  });
  expect(onTop).toBe(true);
  // Off the doll, the doll is back in the normal layer (the sticky bars stay above it).
  await page.mouse.move(0, 0);
  await expect(page.locator(".gear-doll").first()).toHaveCSS("z-index", "auto");
});

test("a slot keeps its hover card after it was clicked", async ({ page }) => {
  const helmet = page.locator(".gear-cell", { hasText: "Helmet" }).first();
  await helmet.locator("button").click();
  await expect(helmet).toHaveAttribute("data-selected", "");
  // Away and back: the picked slot shows its card again, above the detail beside the doll.
  await page.mouse.move(0, 0);
  await expect(helmet.locator(".gear-cell__hover")).toBeHidden();
  await helmet.hover();
  const card = helmet.locator(".gear-cell__hover");
  await expect(card).toBeVisible();
  const onTop = await card.evaluate((el) => {
    el.style.pointerEvents = "auto";
    const r = el.getBoundingClientRect();
    return [
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.right - 4, r.bottom - 4],
    ].every(([x, y]) => el.contains(document.elementFromPoint(x ?? 0, y ?? 0)));
  });
  expect(onTop).toBe(true);
});

test("a clicked slot does not lift the doll over the sticky bars", async ({ page }) => {
  // The button keeps the focus after the click; the doll must stay in its normal layer.
  const picked = page.locator(".gear-cell", { hasText: "Helmet" }).first();
  await picked.locator("button").click();
  await page.mouse.move(0, 0);
  await expect(page.locator(".gear-doll").first()).toHaveCSS("z-index", "auto");
  // Keyboard focus on another slot (it has a card) does lift it.
  await page.locator(".gear-cell", { hasText: "Body Armour" }).first().locator("button").focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(page.locator(".gear-doll").first()).toHaveCSS("z-index", "1000");
  // Escape dismisses the card and the lift while the focus stays.
  await page.keyboard.press("Escape");
  await expect(page.locator(".gear-doll").first()).toHaveCSS("z-index", "auto");
});

test("a slot with a release image shows it, without a credit line; the others keep the slot icon", async ({
  page,
}) => {
  const helmet = page.locator(".gear-cell", { hasText: "Helmet" }).first();
  await expect(helmet.locator("img.gear-cell__art")).toHaveAttribute(
    "src",
    "/api/release-assets/assets/items/Fixture_Helm.png",
  );
  await expect(
    page.locator(".gear-cell", { hasText: "Belt" }).first().locator("svg.gear-cell__icon"),
  ).toBeVisible();
  await expect(page.locator(".gear-doll__credit")).toHaveCount(0);
  // The footer credits the graphics once; the gear itself carries no credit text.
  await expect(page.locator(".gear-tier").getByText("Graphics ©")).toHaveCount(0);
});

test("a release image that cannot be loaded leaves the slot icon", async ({ page }) => {
  await page.route("**/api/release-assets/**", (route) =>
    route.fulfill({ status: 404, json: { error: { message: "No item image." } } }),
  );
  await page.reload();
  await page.evaluate(() => document.fonts.ready);
  const helmet = page.locator(".gear-cell", { hasText: "Helmet" }).first();
  await expect(helmet.locator("svg.gear-cell__icon")).toBeVisible();
  await expect(helmet.locator("img.gear-cell__art")).toHaveCount(0);
});

test("each cell carries its slot priority, and the overview table is gone", async ({ page }) => {
  await expect(page.getByText("All slots by budget tier")).toHaveCount(0);
  const tag = (slot: string) =>
    page.locator(".gear-cell", { hasText: slot }).first().locator(".gear-cell__priority");
  await expect(tag("Weapon 1")).toHaveText("core");
  await expect(tag("Amulet")).toHaveText("important");
  await expect(tag("Flask 1")).toHaveText("nice");
  // The tag is part of the cell's accessible name.
  await expect(
    page.locator(".gear-cell", { hasText: "Amulet" }).first().locator("button"),
  ).toHaveAttribute("aria-label", /important priority/);
});

test("switching the budget tier changes the tags, not the doll's size or place", async ({
  page,
}) => {
  const doll = page.locator(".gear-doll").first();
  // Position on the page, not in the window: the tab click may scroll the page.
  const place = () =>
    doll.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y + window.scrollY, width: r.width, height: r.height };
    });
  const before = await place();
  const amulet = page.locator(".gear-cell", { hasText: "Amulet" }).first();
  await expect(amulet.locator(".gear-cell__priority")).toHaveText("important");
  await page.getByRole("tab", { name: /tier-b/ }).click();
  await expect(amulet.locator(".gear-cell__priority")).toHaveText("core");
  expect(await place()).toEqual(before);
});

test.describe("what to improve next sits in the gear view", () => {
  const pob = (calcId: string) => ({
    kind: "pob",
    pobVersion: "v0.0.0-calc-fake",
    dataReleaseId: publishedGuide.metadata.dataReleaseId,
    calcProfile: "fixture-profile",
    calcId,
  });
  const derived = (formula: string) => ({
    kind: "derived",
    formula,
    formulaVersion: "2",
    inputs: [pob("calc-a"), pob("calc-b")],
  });
  const entry = (slot: string, uniqueId: string, dps: number, ehp: number) => ({
    slot,
    candidate: { kind: "item", item: { kind: "unique", uniqueId }, fromTier: "tier-b", with: [] },
    deltas: {
      status: "ok",
      value: { CombinedDPS: dps, TotalEHP: ehp },
      source: derived("gear.upgrade-delta"),
    },
    unsupportedLines: [],
    gain: { status: "ok", value: 0.0456, source: derived("gear.upgrade-gain") },
    notAnUpgrade: false,
    price: { status: "uncalibrated", reason: "This item has no entry in the price book." },
    gainPerCost: { status: "uncalibrated", reason: "The gain per cost needs a price." },
  });
  const upgrades = {
    status: "ok",
    calcProfile: "fixture-profile",
    metrics: ["CombinedDPS", "TotalEHP"],
    entries: [
      entry("Weapon 1", "Fixture Unique B", 1520, 0),
      entry("Amulet", "Fixture Unique B", 906, 651),
      entry("Boots", "Fixture Unique B", 0, 410),
    ],
    notMeasured: 4,
  };

  test.beforeEach(async ({ page }) => {
    const tiersWithList = view.guide.gear.tiers.map((t) =>
      t.budgetTier === "tier-a" ? { ...t, nextUpgrades: upgrades } : t,
    );
    await page.route(`**/api/guides/${guideId}/view`, (route) =>
      route.fulfill({
        json: {
          ...view,
          guide: { ...view.guide, gear: { tiers: tiersWithList } },
          names: { "uniqueItem:Fixture Unique B": "Fixture Upgrade" },
        },
      }),
    );
    await page.reload();
    await page.evaluate(() => document.fonts.ready);
  });

  test("the doll marks the order, the slot says the gain in words, no raw numbers show", async ({
    page,
  }) => {
    const order = page.getByRole("navigation", { name: "Upgrade order" });
    await expect(order.getByRole("button")).toHaveCount(3);
    await order.getByRole("button", { name: /Amulet/ }).click();
    const group = page.getByRole("group", { name: "Amulet: next upgrade" });
    await expect(group).toContainText("+906 damage, +651 effective health");
    await expect(group.locator(".gear-upgrade__line")).not.toContainText(
      /uncalibrated|gear\.upgrade|0\.0456/i,
    );
    await expect(
      page.locator(".gear-cell", { hasText: "Amulet" }).first().locator(".gear-mark--order"),
    ).toHaveText("2");
    // a change that is zero in one output only names the other
    await order.getByRole("button", { name: /Boots/ }).click();
    await expect(page.getByRole("group", { name: "Boots: next upgrade" })).toContainText(
      "+410 effective health",
    );
    // the item card keeps its place between a slot with an upgrade line and one without
    const cardTop = () =>
      page.locator(".gear-item__card").evaluate((el) => el.getBoundingClientRect().top + scrollY);
    const withUpgrade = await cardTop();
    await order.getByRole("button", { name: /Weapon 1/ }).click();
    await page.locator(".gear-cell", { hasText: "Gloves" }).first().locator("button").click();
    await expect(page.getByRole("group", { name: "Gloves: next upgrade" })).toContainText(
      "No upgrade planned",
    );
    expect(await cardTop()).toBeCloseTo(withUpgrade, 0);
    const dir = process.env["UPGRADE_SHOT_DIR"];
    if (dir !== undefined) {
      const size = page.viewportSize()?.width ?? 0;
      await page.mouse.move(0, 0);
      await page.locator(".gear-panel").screenshot({ path: `${dir}/gear-upgrade-${size}.png` });
    }
  });
});
