// @vitest-environment node
import { describe, expect, it } from "vitest";
import { GuideView, PassiveTreeData, collectCalcIds } from "@astrolabe/contracts/guide";
import { answerReferenceApi, loadManifest, loadView, REFERENCE_DIR } from "./reference-api";
import { readFileSync } from "node:fs";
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
