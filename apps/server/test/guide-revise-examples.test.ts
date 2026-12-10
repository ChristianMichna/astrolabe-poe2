import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createRevisePipeline,
  REVISE_ROUND_KEY,
  revisableParts,
  type PipelineContext,
} from "@astrolabe/agents";
import { GuideFile } from "@astrolabe/contracts/guide";
import { loadStageConfig } from "../src/start.js";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const dir = join(root, "examples/guides");

/**
 * Each part re-applies and compares the whole guide; the four-tier examples (about 1 MB, 60 gear
 * slots) take several seconds on a slow CI runner, above vitest's default of five.
 */
const EXAMPLE_TIMEOUT_MS = 60_000;

/**
 * Every example guide that ships with the app can be changed by the player's own Claude: all its
 * prose parts are listed, and the pipeline builds a writing task for each one.
 */
describe("the example guides can all be revised", async () => {
  const stages = await loadStageConfig(join(root, "config/agents/stages.json"));
  const pipeline = createRevisePipeline(stages);
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    it(
      `${name}: every part has a writing task with its own schema`,
      () => {
        const { guide } = GuideFile.parse(JSON.parse(readFileSync(join(dir, name), "utf8")));
        const parts = revisableParts(guide);
        const kinds = new Set(parts.map((p) => p.kind));
        // the six sections of the document and the stages are always there
        expect(kinds.has("section")).toBe(true);
        expect(kinds.has("stage")).toBe(true);
        expect(parts.length).toBeGreaterThan(10);
        for (const part of parts) {
          // the part as shown is a valid answer of its own task, and applying it changes nothing
          expect(part.schema.safeParse(part.current).success, part.key).toBe(true);
          const applied = JSON.parse(
            JSON.stringify(part.apply(guide, part.schema.parse(part.current))),
          );
          expect(isDeepStrictEqual(applied, JSON.parse(JSON.stringify(guide))), part.key).toBe(
            true,
          );
          const results: Record<string, unknown> = {
            [REVISE_ROUND_KEY]: { base: guide, sections: [part.key] },
          };
          const ctx = {
            run: { runId: "r", request: guide.request, interventions: [] },
            catalog: {},
            calc: {},
            latest: () => undefined,
            commentsOn: () => ["Make it shorter."],
            result: (key: string) => results[key],
          } as unknown as PipelineContext;
          const step = pipeline.plan(ctx);
          expect(step.kind, part.key).toBe("task");
          if (step.kind === "task") {
            expect(step.spec.key).toBe(part.key);
            expect(JSON.stringify(step.spec.context)).toContain("Make it shorter.");
          }
        }
      },
      EXAMPLE_TIMEOUT_MS,
    );
  }
});
