import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { EntityKind, EntityRef } from "@astrolabe/contracts/common";
import { collectGuideRefs, revalidateGuide } from "@astrolabe/revalidate";
import { loadEvalCatalog } from "../src/catalog.js";
import {
  g1Errors,
  gateG1,
  inventedId,
  refSites,
  releaseWithout,
  withIdAt,
  withIdsAt,
  type RefSite,
} from "../src/hallucination.js";

/*
 * Hallucination tests (projektplan, Benchmark-Suite für Guides; risk "LLM halluziniert
 * Entitäten"): real guides of the reference builds on their real release (catalog cut-out of
 * poe2-0.5.5.10+r15). Every way an entity can be wrong must fail gate G1 at the place it stands.
 */

const { file, catalog } = loadEvalCatalog(new URL("../fixtures/catalog.json", import.meta.url));
const GUIDES = ["boneshatter", "lightning-arrow", "skeletal-storm", "ice-nova"] as const;
const guideOf = (name: (typeof GUIDES)[number]): unknown =>
  (
    JSON.parse(
      readFileSync(new URL(`../../reference-builds/${name}.view.json`, import.meta.url), "utf8"),
    ) as { guide: unknown }
  ).guide;

/** One site per shape of place (indices folded), so each kind of reference is tried on its own. */
function oneSitePerShape(sites: readonly RefSite[]): RefSite[] {
  const seen = new Map<string, RefSite>();
  for (const s of sites) {
    const shape = `${s.path.replace(/\/\d+/g, "/*")} ${s.ref.kind}`;
    if (!seen.has(shape)) seen.set(shape, s);
  }
  return [...seen.values()];
}

const KINDS: readonly EntityKind[] = [
  "baseItem",
  "mod",
  "uniqueItem",
  "gem",
  "passiveNode",
  "characterClass",
  "ascendancy",
  "craftingAction",
];

describe.each(GUIDES)("hallucinations in the %s guide", (name) => {
  const guide = guideOf(name);
  const sites = refSites(guide);

  it("passes G1 as published, so every failure below comes from the mutation", async () => {
    expect(sites.length).toBeGreaterThan(100);
    expect(await g1Errors(guide, catalog)).toEqual([]);
  });

  it("checks every reference the patch revalidation knows, and no other", () => {
    const g1 = new Set(sites.map((s) => `${s.path} ${s.ref.kind} ${s.ref.id}`));
    const revalidation = new Set(
      collectGuideRefs(guide as Parameters<typeof collectGuideRefs>[0]).map(
        (r) => `${r.location} ${r.kind} ${r.id}`,
      ),
    );
    expect([...revalidation].filter((x) => !g1.has(x))).toEqual([]);
    expect([...g1].filter((x) => !revalidation.has(x))).toEqual([]);
  });

  it("fails at every place when every id is invented, and names each place once", async () => {
    const mutated = withIdsAt(
      guide,
      sites.map((s, n) => ({ pointer: s.path, id: inventedId(catalog, s.ref.kind, n) })),
    );
    const errors = await g1Errors(mutated, catalog);
    expect(errors.every((f) => f.code === "unknown_entity")).toBe(true);
    expect(errors.map((f) => f.path).sort()).toEqual(sites.map((s) => s.path).sort());
  });

  it.each(oneSitePerShape(sites).map((s) => [`${s.ref.kind} at ${s.path}`, s] as const))(
    "fails for an invented %s, and only there",
    async (_label, site) => {
      const id = inventedId(catalog, site.ref.kind, 0);
      const errors = await g1Errors(withIdAt(guide, site.path, id), catalog);
      expect(errors.map((f) => [f.code, f.path])).toEqual([["unknown_entity", site.path]]);
      expect(errors[0]?.message).toContain(id);
      expect(errors[0]?.message).toContain(file.release.id);
    },
  );

  // One case per swapped site, like the invented ids above: a single test over every site of a
  // detailed guide takes longer than the default test timeout.
  const byKind = new Map<EntityKind, string>();
  for (const s of sites) if (!byKind.has(s.ref.kind)) byKind.set(s.ref.kind, s.ref.id);
  const swaps = oneSitePerShape(sites).flatMap((site) => {
    const other = KINDS.find(
      (k) =>
        k !== site.ref.kind &&
        byKind.has(k) &&
        catalog.get({ kind: site.ref.kind, id: byKind.get(k) ?? "" } as EntityRef) === undefined,
    );
    return other === undefined ? [] : [{ site, id: byKind.get(other) ?? "" }];
  });

  it("has real ids of the wrong kind to try (a base item named as a unique, a mod as a gem …)", () => {
    expect(swaps.length).toBeGreaterThan(3);
  });

  it.each(swaps.map((w) => [`${w.site.ref.kind} at ${w.site.path}`, w] as const))(
    "fails for a real id of the wrong kind as the %s",
    async (_label, { site, id }) => {
      const errors = await g1Errors(withIdAt(guide, site.path, id), catalog);
      expect(errors.map((f) => f.path)).toEqual([site.path]);
    },
  );
});

describe("entities removed by a later data release", () => {
  const guide = guideOf("lightning-arrow");
  const sites = refSites(guide);
  // One entity of each kind the guide uses, except the build's own class (always in a release).
  const removed: EntityRef[] = [];
  for (const s of sites) {
    if (s.ref.kind === "characterClass") continue;
    if (!removed.some((r) => r.kind === s.ref.kind)) removed.push(s.ref);
  }
  const next = releaseWithout(file, removed);
  const hit = (s: RefSite): boolean =>
    removed.some((r) => r.kind === s.ref.kind && r.id === s.ref.id);

  it("fails G1 against the new release at every place that used a removed entity", async () => {
    expect(removed.length).toBeGreaterThanOrEqual(5);
    const g1 = await gateG1(guide, next.catalog);
    expect(g1.passed).toBe(false);
    expect(g1.findings.map((f) => f.path).sort()).toEqual(
      sites
        .filter(hit)
        .map((s) => s.path)
        .sort(),
    );
    expect(g1.findings.every((f) => f.message.includes(next.release.id))).toBe(true);
  });

  it("is reported as outdated by the patch revalidation, entity by entity", () => {
    const status = revalidateGuide({
      guide: guide as Parameters<typeof revalidateGuide>[0]["guide"],
      diffs: [next.diff],
      facts: { from: file.release, to: next.release },
      checkedAt: "2026-11-28T23:00:00Z",
    });
    expect(status.verdict).not.toBe("unaffected");
    const gone = status.findings.filter((f) => f.impact === "removed");
    expect(gone.map((f) => `${f.ref.kind} ${f.ref.id}`).sort()).toEqual(
      removed.map((r) => `${r.kind} ${r.id}`).sort(),
    );
    // Revalidation and G1 point at the same places.
    expect(gone.flatMap((f) => f.locations).sort()).toEqual(
      sites
        .filter(hit)
        .map((s) => s.path)
        .sort(),
    );
  });

  it("refuses to remove what the release does not have, so a case cannot test nothing", () => {
    expect(() =>
      releaseWithout(file, [{ kind: "gem", id: inventedId(catalog, "gem", 1) }]),
    ).toThrow(/not in/);
  });
});

describe("refunds of a declined respec", () => {
  // The reference guides were made with maxRespecs 0, so none has a declined respec. This one gets
  // one in a stage, built from that guide's own nodes, to check that G1 and the patch
  // revalidation see the refunds at the same places (contracts 0.40.0, refund rule since 0.44.0).
  const base = guideOf("lightning-arrow") as {
    progression: { stages: Record<string, unknown>[] };
  };
  const STAGE = 1;
  const stage = base.progression.stages[STAGE] as {
    state: { tree: { allocated: { nodeId: string }[] } };
    calcs: Record<string, { status: string; calcId?: string }>;
  };
  const refunds = stage.state.tree.allocated.slice(0, 2).map((n) => n.nodeId);
  const guide = {
    ...base,
    progression: {
      ...base.progression,
      stages: base.progression.stages.map((s, i) =>
        i === STAGE
          ? {
              ...s,
              respecDeclined: {
                reasons: ["gain_below_threshold"],
                metric: "TotalDPS",
                refunds,
                alternative: { calcs: stage.calcs },
                gain: { status: "uncalibrated", reason: "eval case" },
              },
            }
          : s,
      ),
    },
  };
  const place = (n: number): string => `/progression/stages/${STAGE}/respecDeclined/refunds/${n}`;

  it("has two refunds to test with, and passes G1 as built", async () => {
    expect(refunds).toHaveLength(2);
    expect(await g1Errors(guide, catalog)).toEqual([]);
  });

  it("is a refund site for G1 and for the patch revalidation, both at the same place", () => {
    const g1 = refSites(guide)
      .filter((s) => s.path.includes("/respecDeclined/"))
      .map((s) => `${s.path} ${s.ref.kind} ${s.ref.id}`);
    const revalidation = collectGuideRefs(guide as Parameters<typeof collectGuideRefs>[0])
      .filter((r) => r.location.includes("/respecDeclined/"))
      .map((r) => `${r.location} ${r.kind} ${r.id}`);
    expect(g1.sort()).toEqual(refunds.map((id, n) => `${place(n)} passiveNode ${id}`));
    expect(revalidation.sort()).toEqual(g1);
  });

  it("fails G1 for an invented refund, at its place and where the stage holds the node", async () => {
    // The contract demands a refund to stay allocated in the stage, so the node is renamed in the
    // whole stage, as a model that invented it would have to do.
    const id = inventedId(catalog, "passiveNode", 0);
    const old = refunds[1] ?? "";
    const stagePrefix = `/progression/stages/${STAGE}/`;
    const where = refSites(guide)
      .filter(
        (s) => s.path.startsWith(stagePrefix) && s.ref.kind === "passiveNode" && s.ref.id === old,
      )
      .map((s) => s.path);
    expect(where).toContain(place(1));
    const mutated = withIdsAt(
      guide,
      where.map((pointer) => ({ pointer, id })),
    );
    const errors = await g1Errors(mutated, catalog);
    expect(errors.every((f) => f.code === "unknown_entity")).toBe(true);
    expect(errors.map((f) => f.path).sort()).toEqual([...where].sort());
  });

  it("is reported by both when a later release removes a refunded node", async () => {
    const removed: EntityRef[] = [{ kind: "passiveNode", id: refunds[0] ?? "" }];
    const next = releaseWithout(file, removed);
    const g1 = await gateG1(guide, next.catalog);
    // The node may also stand elsewhere in the guide (the stage's tree): both must list the
    // refund place among the same places.
    const g1Places = g1.findings.map((f) => f.path).sort();
    expect(g1Places).toContain(place(0));
    const status = revalidateGuide({
      guide: guide as unknown as Parameters<typeof revalidateGuide>[0]["guide"],
      diffs: [next.diff],
      facts: { from: file.release, to: next.release },
      checkedAt: "2026-11-30T00:00:00Z",
    });
    const gone = status.findings.filter((f) => f.impact === "removed");
    expect(gone.flatMap((f) => f.locations).sort()).toEqual(g1Places);
  });
});
