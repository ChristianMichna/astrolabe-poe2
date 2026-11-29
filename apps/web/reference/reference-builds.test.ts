// @vitest-environment node
import { describe, expect, it } from "vitest";
import { GuideView, PassiveTreeData, collectCalcIds } from "@astrolabe/contracts/guide";
import {
  answerReferenceApi,
  loadIconSource,
  loadManifest,
  loadView,
  REFERENCE_DIR,
  withIcons,
} from "./reference-api";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const manifest = loadManifest();

describe("reference builds", () => {
  it("has a set of three to four builds of different skills", () => {
    expect(manifest.builds.length).toBeGreaterThanOrEqual(3);
    expect(manifest.builds.length).toBeLessThanOrEqual(4);
    expect(new Set(manifest.builds.map((b) => b.guideId)).size).toBe(manifest.builds.length);
  });

  it("holds the passive tree of the release the builds are of", () => {
    const tree = PassiveTreeData.parse(
      JSON.parse(readFileSync(join(REFERENCE_DIR, "tree.json"), "utf8")),
    );
    expect(tree.dataReleaseId).toBe(manifest.dataReleaseId);
  });

  for (const build of manifest.builds) {
    describe(build.name, () => {
      const view = GuideView.parse(loadView(build.name));

      it("is a current, complete guide view with stored PoB results behind every number", () => {
        expect(view.current).toBe(true);
        expect(view.catalogReleaseId).toBe(manifest.dataReleaseId);
        expect(view.guide.metadata.guideId).toBe(build.guideId);
        expect(view.guide.metadata.dataReleaseId).toBe(manifest.dataReleaseId);
        expect(view.unresolved).toEqual([]);
        for (const calcId of collectCalcIds(view.guide)) {
          const result = view.results[calcId];
          expect(result, `stored result ${calcId}`).toBeDefined();
          expect(result?.pobVersion).toBe(build.pobVersion);
        }
      });

      it("is served as the guide pages ask for it", () => {
        expect(answerReferenceApi("GET", `/api/guides/${build.guideId}/view`)?.body).toEqual(view);
      });
    });
  }

  it("answers an unknown guide and unknown paths with an error, never an empty answer", () => {
    expect(answerReferenceApi("GET", "/api/guides/unknown/view")?.status).toBe(404);
    expect(answerReferenceApi("GET", "/api/tree/icons.png")?.status).toBe(404);
    expect(answerReferenceApi("GET", "/index.html")).toBeUndefined();
  });
});

describe("item images from a data release", () => {
  const release = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "reference-release-"));
    mkdirSync(join(dir, "assets", "items"), { recursive: true });
    writeFileSync(join(dir, "assets", "items", "Base_A.png"), "png");
    writeFileSync(
      join(dir, "baseItem.json"),
      JSON.stringify({
        entities: [{ id: "base-a", icon: "assets/items/Base_A.png" }, { id: "base-b" }],
      }),
    );
    writeFileSync(
      join(dir, "uniqueItem.json"),
      JSON.stringify({ entities: [{ id: "unique-a", icon: "assets/items/Unique_A.png" }] }),
    );
    return dir;
  };
  const view = {
    guide: {
      gear: {
        tiers: [
          {
            slots: [
              {
                target: { kind: "crafted", baseItemId: "base-a" },
                minimum: { kind: "crafted", baseItemId: "base-b" },
                alternatives: [{ kind: "unique", uniqueId: "unique-a" }],
              },
            ],
          },
        ],
      },
    },
    gear: [
      { target: { baseName: "A" }, minimum: { baseName: "B" }, alternatives: [{ name: "U" }] },
    ],
  };

  it("fills the icon of each card from its item spec at the same position", () => {
    const filled = withIcons(view, loadIconSource(release()));
    expect(filled.gear[0]).toEqual({
      target: { baseName: "A", icon: "assets/items/Base_A.png" },
      minimum: { baseName: "B" },
      alternatives: [{ name: "U", icon: "assets/items/Unique_A.png" }],
    });
  });

  it("keeps the view when gear entries and slots do not line up", () => {
    const icons = loadIconSource(release());
    const odd = { ...view, gear: [...view.gear, ...view.gear] };
    expect(withIcons(odd, icons)).toBe(odd);
  });

  it("refuses a folder that is not an unpacked data release", () => {
    expect(() => loadIconSource(mkdtempSync(join(tmpdir(), "not-a-release-")))).toThrow(
      /not an unpacked data release/,
    );
  });

  it("answers item images only when a release is set", () => {
    expect(answerReferenceApi("GET", "/api/release-assets/assets/items/Base_A.png")?.status).toBe(
      404,
    );
    expect(answerReferenceApi("GET", "/api/release-assets/assets/items/..%2Fx.png")?.status).toBe(
      404,
    );
  });
});
