import { describe, expect, it } from "vitest";
import { DataReleaseId } from "@astrolabe/contracts";
import { ForgeError } from "../src/engine/errors.js";
import { createMemoryLogger } from "../src/logger.js";
import { RunStore } from "../src/store/run-store.js";
import { RemeasureStoppedError } from "../src/tools/guide-remeasure.js";
import { GuideSweeper } from "../src/tools/guide-sweep.js";

const CURRENT = DataReleaseId.parse("poe2-9.8.9+r1");
const OLD = "poe2-9.8.8+r1";
const ID = {
  a: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  b: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  c: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  d: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
};
const ALL = [ID.a, ID.b, ID.c, ID.d];
let IDS = ALL;

function sweeper(store: RunStore, revalidate: (id: string) => Promise<unknown>) {
  return new GuideSweeper({
    listGuideIds: () => IDS,
    revalidate: ((input: { guideId: string }) => revalidate(input.guideId)) as never,
    builtWith: (id) => (id === ID.d ? CURRENT : OLD),
    save: (g, to, outcome, at) => store.savePatchCheck(g, to, outcome, at),
    remove: (g, to) => store.deletePatchCheck(g, to),
    list: (to) => store.listPatchChecks(to),
    currentReleaseId: CURRENT,
    now: () => new Date("2026-11-26T08:00:00Z"),
    logger: createMemoryLogger(),
  });
}

const GUIDE = "11111111-1111-4111-8111-111111111111";
const status = (to: string) => ({
  schemaVersion: 1,
  guideId: GUIDE,
  guideRevision: 0,
  fromReleaseId: OLD,
  toReleaseId: to,
  chain: [OLD, to],
  factChanges: [],
  checkedAt: "2026-11-26T08:00:00.000Z",
  checkedReferences: 0,
  verdict: "unaffected",
  findings: [],
});

describe("GuideSweeper", () => {
  it("stores a verdict, skips checked guides unless forced, hides vanished guides", async () => {
    IDS = [ID.a];
    const store = new RunStore(":memory:");
    let calls = 0;
    const s = sweeper(store, () => {
      calls += 1;
      return Promise.resolve(status(CURRENT));
    });
    await s.run();
    expect(s.view().guides[0]?.outcome?.kind).toBe("status");
    await s.run();
    expect(calls).toBe(1);
    await s.run({ force: true });
    expect(calls).toBe(2);
    IDS = [];
    expect(s.view().guides).toEqual([]);
    IDS = ALL;
  });

  it("checks again when a stored verdict counted a changed picture", async () => {
    IDS = [ID.a];
    const store = new RunStore(":memory:");
    const pictureOnly = {
      ...status(CURRENT),
      verdict: "needs-recalc",
      checkedReferences: 1,
      findings: [
        {
          ref: { kind: "baseItem", id: "Fixture Base" },
          impact: "changed",
          locations: ["/gear/tiers/0/slots/0/target"],
          stageIds: [],
          fields: [{ path: "/icon", after: "assets/items/A.png" }],
        },
      ],
    };
    store.savePatchCheck(
      ID.a,
      CURRENT,
      { kind: "status", status: pictureOnly } as never,
      "2026-11-26T07:00:00.000Z",
    );
    let calls = 0;
    const s = sweeper(store, () => {
      calls += 1;
      return Promise.resolve(status(CURRENT));
    });
    await s.run();
    expect(calls).toBe(1);
    const outcome = s.view().guides[0]?.outcome;
    expect(outcome?.kind === "status" ? outcome.status.verdict : undefined).toBe("unaffected");
    await s.run();
    expect(calls).toBe(1);
    IDS = ALL;
  });

  it("checks again when the stored verdict belongs to another revision of the guide", async () => {
    IDS = [ID.a];
    const store = new RunStore(":memory:");
    let revision = 0;
    let calls = 0;
    const s = new GuideSweeper({
      listGuideIds: () => IDS,
      revalidate: (() => {
        calls += 1;
        return Promise.resolve({ ...status(CURRENT), guideRevision: revision });
      }) as never,
      builtWith: () => OLD,
      revisionOf: () => revision,
      save: (g, to, outcome, at) => store.savePatchCheck(g, to, outcome, at),
      remove: (g, to) => store.deletePatchCheck(g, to),
      list: (to) => store.listPatchChecks(to),
      currentReleaseId: CURRENT,
      now: () => new Date("2026-11-26T08:00:00Z"),
      logger: createMemoryLogger(),
    });
    await s.run();
    await s.run();
    expect(calls).toBe(1);
    revision = 1;
    await s.run();
    expect(calls).toBe(2);
    IDS = ALL;
  });

  it("stop() waits for the current guide and does not write after it", async () => {
    const store = new RunStore(":memory:");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const s = sweeper(store, async () => {
      await gate;
      throw new ForgeError("diff_missing", "x");
    });
    const running = s.run();
    const stopping = s.stop();
    release();
    await stopping;
    await running;
    expect(store.listPatchChecks(CURRENT)).toEqual([]);
  });

  it("records a verdict or the error of every older guide and skips current ones", async () => {
    const store = new RunStore(":memory:");
    const calls: string[] = [];
    const s = sweeper(store, (id) => {
      calls.push(id);
      if (id === ID.a) return Promise.reject(new ForgeError("diff_missing", "chain incomplete"));
      if (id === ID.b) return Promise.reject(new Error("boom with /secret/path"));
      return Promise.reject(new ForgeError("guide_invalid", "damaged"));
    });
    await s.run();
    expect(calls).toEqual([ID.a, ID.b, ID.c]);
    const view = s.view();
    expect(view.running).toBe(false);
    expect(view.guides.map((g) => [g.guideId, g.outcome])).toEqual([
      [ID.a, { kind: "error", code: "diff_missing", message: "chain incomplete" }],
      [
        ID.b,
        { kind: "error", code: "internal", message: "The check failed. The app log has details." },
      ],
      [ID.c, { kind: "error", code: "guide_invalid", message: "damaged" }],
    ]);
  });

  it("does not run twice at once", async () => {
    const store = new RunStore(":memory:");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    const s = sweeper(store, async () => {
      calls += 1;
      await gate;
      throw new ForgeError("diff_missing", "x");
    });
    const first = s.run();
    expect(s.run()).toBe(first);
    expect(s.view().running).toBe(true);
    release();
    await first;
    expect(calls).toBe(3);
  });
});

describe("RunStore guide helpers", () => {
  it("shows damaged stored checks as internal errors, logs them and keeps the valid ones", () => {
    const logger = createMemoryLogger();
    const store = new RunStore(":memory:", logger);
    const at = "2026-11-26T08:00:00.000Z";
    const err = { kind: "error", code: "diff_missing", message: "x" } as const;
    store.savePatchCheck(ID.a, CURRENT, err, at);
    // another version wrote an unknown error code
    store.savePatchCheck(ID.b, CURRENT, { ...err, code: "from_the_future" } as never, at);
    // a damaged time
    store.savePatchCheck(ID.c, CURRENT, err, "t1");
    // not a guide id at all
    store.savePatchCheck("not-a-uuid", CURRENT, err, at);
    const rows = store.listPatchChecks(CURRENT);
    expect(rows.map((r) => r.guideId)).toEqual([ID.a, ID.b, ID.c]);
    expect(rows[0]?.outcome).toEqual(err);
    expect(rows[1]?.outcome).toMatchObject({ kind: "error", code: "internal" });
    expect(rows[2]?.outcome).toMatchObject({ kind: "error", code: "internal" });
    expect(rows[2]?.checkedAt).toBe("1970-01-01T00:00:00.000Z");
    expect(logger.entries.filter((e) => e.level === "error")).toHaveLength(3);
  });

  it("turns a ForgeError outside the documented codes into an internal error and logs it", async () => {
    IDS = [ID.a];
    const logger = createMemoryLogger();
    const store = new RunStore(":memory:");
    const s = new GuideSweeper({
      listGuideIds: () => IDS,
      revalidate: (() =>
        Promise.reject(new ForgeError("invalid_request", "secret /path"))) as never,
      builtWith: () => OLD,
      remove: (g, to) => store.deletePatchCheck(g, to),
      save: (g, to, o, at) => store.savePatchCheck(g, to, o, at),
      list: (to) => store.listPatchChecks(to),
      currentReleaseId: CURRENT,
      now: () => new Date("2026-11-26T08:00:00Z"),
      logger,
    });
    await s.run();
    const outcome = s.view().guides[0]?.outcome;
    expect(outcome).toMatchObject({ kind: "error", code: "internal" });
    expect(JSON.stringify(outcome)).not.toContain("/path");
    expect(logger.entries.some((e) => e.level === "error")).toBe(true);
    IDS = ALL;
  });

  it("does not check a run record whose guide id is not valid", async () => {
    IDS = ["not-a-uuid", ID.a];
    const calls: string[] = [];
    const s = sweeper(new RunStore(":memory:"), (id) => {
      calls.push(id);
      return Promise.reject(new ForgeError("diff_missing", "x"));
    });
    await s.run();
    expect(calls).toEqual([ID.a]);
    IDS = ALL;
  });

  it("overwrites a check of the same guide and release", () => {
    const store = new RunStore(":memory:");
    store.savePatchCheck(
      ID.a,
      CURRENT,
      { kind: "error", code: "diff_missing", message: "x" },
      "2026-11-26T08:00:00.000Z",
    );
    store.savePatchCheck(
      ID.a,
      CURRENT,
      { kind: "error", code: "guide_invalid", message: "y" },
      "2026-11-26T09:00:00.000Z",
    );
    const rows = store.listPatchChecks(CURRENT);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      checkedAt: "2026-11-26T09:00:00.000Z",
      outcome: { code: "guide_invalid" },
    });
    expect(store.listGuideIds()).toEqual([]);
  });
});

describe("GuideSweeper re-measurement after a Path of Building update (F-19)", () => {
  const NEW_POB = "v10.0.0";
  const SETTINGS_VERSION = "t-1";
  const remeasured = (
    guideId: string,
    verdict: "current" | "outdated" | "failed",
    revision = 0,
  ) => ({
    schemaVersion: 1,
    guideId,
    guideRevision: revision,
    fromPobVersion: "v9.9.9",
    toPobVersion: NEW_POB,
    checkedAt: "2026-11-26T08:00:00.000Z",
    settings: {
      version: SETTINGS_VERSION,
      compareStats: ["CombinedDPS"],
      tolerance: { relative: 0.01, absolute: 0.5 },
    },
    verdict,
    stages: [
      verdict === "failed"
        ? {
            status: "failed",
            stageKey: "s1",
            calcProfile: "mapping",
            error: { code: "calc_failed", message: "PoB crashed" },
          }
        : verdict === "outdated"
          ? {
              status: "moved",
              stageKey: "s1",
              calcProfile: "mapping",
              beforeCalcId: "c1",
              afterCalcId: "c2",
              drifts: [{ stat: "CombinedDPS", kind: "moved" }],
            }
          : {
              status: "unchanged",
              stageKey: "s1",
              calcProfile: "mapping",
              beforeCalcId: "c1",
              afterCalcId: "c2",
            },
    ],
  });

  interface Setup {
    store: RunStore;
    run: (id: string, options?: { stopped?: () => boolean }) => Promise<unknown>;
    measuredWith?: (id: string) => { pobVersion: string; revision: number } | undefined;
    builtWith?: (id: string) => string | undefined;
    revalidate?: () => Promise<unknown>;
    settingsVersion?: () => string;
    logger?: ReturnType<typeof createMemoryLogger>;
  }

  function withRemeasure(setup: Setup) {
    const settingsVersion = setup.settingsVersion ?? (() => SETTINGS_VERSION);
    return new GuideSweeper({
      listGuideIds: () => IDS,
      revalidate: (setup.revalidate ?? (() => Promise.resolve(status(CURRENT)))) as never,
      builtWith: setup.builtWith ?? (() => OLD),
      save: (g, to, outcome, at, r) => setup.store.savePatchCheck(g, to, outcome, at, r),
      remove: (g, to) => setup.store.deletePatchCheck(g, to),
      list: (to) => setup.store.listPatchChecks(to),
      currentReleaseId: CURRENT,
      remeasure: {
        pobVersion: NEW_POB,
        get settingsVersion() {
          return settingsVersion();
        },
        measuredWith: setup.measuredWith ?? (() => ({ pobVersion: "v9.9.9", revision: 0 })),
        run: setup.run as never,
      },
      now: () => new Date("2026-11-26T08:00:00Z"),
      logger: setup.logger ?? createMemoryLogger(),
    });
  }

  it("re-measures guides measured with another PoB and keeps the verdict next to the catalog check", async () => {
    IDS = [ID.a, ID.b];
    const store = new RunStore(":memory:");
    const calls: string[] = [];
    const s = withRemeasure({
      store,
      run: (id) => {
        calls.push(id);
        return Promise.resolve(remeasured(id, "outdated"));
      },
      // b was measured with the current PoB already ("v" or not)
      measuredWith: (id) => ({ pobVersion: id === ID.b ? "10.0.0" : "v9.9.9", revision: 0 }),
    });
    await s.run();
    expect(calls).toEqual([ID.a]);
    const [a, b] = s.view().guides;
    expect(a?.outcome?.kind).toBe("status");
    expect(a?.remeasure).toMatchObject({ kind: "status", status: { verdict: "outdated" } });
    expect(b?.remeasure).toBeUndefined();
    // stored: a second run does not measure again
    await s.run();
    expect(calls).toEqual([ID.a]);
    IDS = ALL;
  });

  it("re-measures a guide of the current data release when only the PoB version changed", async () => {
    IDS = [ID.a];
    const store = new RunStore(":memory:");
    let revalidations = 0;
    let calls = 0;
    const s = withRemeasure({
      store,
      builtWith: () => CURRENT,
      revalidate: () => {
        revalidations += 1;
        return Promise.resolve(status(CURRENT));
      },
      run: (id) => {
        calls += 1;
        return Promise.resolve(remeasured(id, "outdated"));
      },
    });
    await s.run();
    expect(revalidations).toBe(0);
    expect(calls).toBe(1);
    const [row] = s.view().guides;
    expect(row?.outcome).toBeUndefined();
    expect(row?.remeasure).toMatchObject({ status: { verdict: "outdated" } });
    await s.run();
    expect(calls).toBe(1);
    IDS = ALL;
  });

  it("warns, with the cause, about a re-measurement error that is not catalog-only mode", async () => {
    IDS = [ID.a];
    const logger = createMemoryLogger();
    const s = withRemeasure({
      store: new RunStore(":memory:", logger),
      logger,
      run: () => Promise.reject(new ForgeError("no_measurements", "Nothing stored to compare.")),
    });
    await s.run();
    expect(s.view().guides[0]?.remeasure).toMatchObject({ kind: "error", code: "no_measurements" });
    expect(
      logger.entries.some(
        (e) => e.level === "warn" && e.message === "a guide could not be re-measured",
      ),
    ).toBe(true);
  });

  it("records failures with what was attempted and repeats them only when that changes", async () => {
    IDS = [ID.a, ID.b, ID.c];
    const logger = createMemoryLogger();
    const store = new RunStore(":memory:", logger);
    const calls: string[] = [];
    let revision = 0;
    let settingsVersion = SETTINGS_VERSION;
    const s = withRemeasure({
      store,
      logger,
      settingsVersion: () => settingsVersion,
      run: (id) => {
        calls.push(id);
        if (id === ID.a) return Promise.reject(new ForgeError("calc_unavailable", "Catalog only."));
        if (id === ID.b) return Promise.reject(new Error("boom /secret/path"));
        return Promise.resolve({
          ...remeasured(id, "failed", revision),
          settings: { ...remeasured(id, "failed").settings, version: settingsVersion },
        });
      },
      measuredWith: () => ({ pobVersion: "v9.9.9", revision }),
    });
    await s.run();
    const view = s.view().guides.map((g) => g.remeasure);
    expect(view[0]).toEqual({
      kind: "error",
      code: "calc_unavailable",
      message: "Catalog only.",
      pobVersion: NEW_POB,
      settingsVersion: SETTINGS_VERSION,
      guideRevision: 0,
    });
    expect(view[1]).toMatchObject({ kind: "error", code: "internal", pobVersion: NEW_POB });
    expect(JSON.stringify(view[1])).not.toContain("/secret");
    expect(view[2]).toMatchObject({ kind: "status", status: { verdict: "failed" } });
    expect(logger.entries.some((e) => e.message === "guide re-measurement failed")).toBe(true);
    // catalog-only is a known state: one info line, no warning with a stack
    expect(
      logger.entries.some(
        (e) =>
          e.level === "info" &&
          e.message === "a guide waits for a matching Path of Building to be re-measured",
      ),
    ).toBe(true);
    expect(logger.entries.some((e) => e.message === "a guide could not be re-measured")).toBe(
      false,
    );
    // the same attempt is not repeated on every start
    await s.run();
    expect(calls).toEqual([ID.a, ID.b, ID.c]);
    // a new guide revision or new settings make it run again, and so does a refresh
    revision = 1;
    await s.run();
    expect(calls).toHaveLength(6);
    settingsVersion = "t-2";
    await s.run();
    expect(calls).toHaveLength(9);
    await s.run({ force: true });
    expect(calls).toHaveLength(12);
    IDS = ALL;
  });

  it("checks again a guide whose stored check predates the re-measurement, keeping its catalog verdict", async () => {
    IDS = [ID.a];
    const store = new RunStore(":memory:");
    store.savePatchCheck(
      ID.a,
      CURRENT,
      { kind: "status", status: status(CURRENT) } as never,
      "2026-11-25T08:00:00.000Z",
    );
    let calls = 0;
    let revalidations = 0;
    const s = withRemeasure({
      store,
      revalidate: () => {
        revalidations += 1;
        return Promise.resolve(status(CURRENT));
      },
      run: (id) => {
        calls += 1;
        return Promise.resolve(remeasured(id, "current"));
      },
    });
    await s.run();
    expect(calls).toBe(1);
    expect(revalidations).toBe(0);
    const [row] = s.view().guides;
    expect(row?.outcome?.kind).toBe("status");
    expect(row?.remeasure).toMatchObject({ status: { verdict: "current" } });
    IDS = ALL;
  });

  it("keeps a stored re-measurement when only the catalog check is repeated", async () => {
    IDS = [ID.a];
    const store = new RunStore(":memory:");
    let calls = 0;
    let fail = true;
    const s = withRemeasure({
      store,
      revalidate: () =>
        fail
          ? Promise.reject(new ForgeError("diff_missing", "chain incomplete"))
          : Promise.resolve(status(CURRENT)),
      run: (id) => {
        calls += 1;
        return Promise.resolve(remeasured(id, "outdated"));
      },
    });
    await s.run();
    expect(s.view().guides[0]?.outcome).toMatchObject({ kind: "error" });
    fail = false;
    await s.run();
    expect(calls).toBe(1);
    const [row] = s.view().guides;
    expect(row?.outcome?.kind).toBe("status");
    expect(row?.remeasure).toMatchObject({ status: { verdict: "outdated" } });
    IDS = ALL;
  });

  it("drops an old verdict once a newer revision is measured with the current PoB", async () => {
    IDS = [ID.a];
    const store = new RunStore(":memory:");
    let measured = { pobVersion: "v9.9.9", revision: 0 };
    let calls = 0;
    const s = withRemeasure({
      store,
      // built with the current release: no catalog check, only the re-measurement
      builtWith: () => CURRENT,
      measuredWith: () => measured,
      run: (id) => {
        calls += 1;
        return Promise.resolve(remeasured(id, "outdated"));
      },
    });
    await s.run();
    expect(s.view().guides[0]?.remeasure).toMatchObject({ status: { verdict: "outdated" } });
    // a rebuild stores revision 1, measured with the current PoB
    measured = { pobVersion: "10.0.0", revision: 1 };
    // not shown before the next sweep
    expect(s.view().guides).toEqual([]);
    await s.run();
    expect(calls).toBe(1);
    expect(s.view().guides).toEqual([]);
    expect(store.listPatchChecks(CURRENT)).toEqual([]);
    IDS = ALL;
  });

  it("drops an old error but keeps the catalog check when a newer revision is current", async () => {
    IDS = [ID.a];
    const store = new RunStore(":memory:");
    let measured = { pobVersion: "v9.9.9", revision: 0 };
    let revalidations = 0;
    const s = withRemeasure({
      store,
      measuredWith: () => measured,
      revalidate: () => {
        revalidations += 1;
        return Promise.resolve(status(CURRENT));
      },
      run: () => Promise.reject(new ForgeError("no_measurements", "Nothing measured.")),
    });
    await s.run();
    expect(s.view().guides[0]?.remeasure).toMatchObject({ kind: "error", guideRevision: 0 });
    measured = { pobVersion: "v10.0.0", revision: 2 };
    const [shown] = s.view().guides;
    expect(shown?.outcome?.kind).toBe("status");
    expect(shown?.remeasure).toBeUndefined();
    await s.run();
    expect(revalidations).toBe(1);
    const [row] = store.listPatchChecks(CURRENT);
    expect(row?.outcome?.kind).toBe("status");
    expect(row?.remeasure).toBeUndefined();
    IDS = ALL;
  });

  it("hides the whole row of a guide of the current release once its newer revision is current", async () => {
    IDS = [ID.a];
    const store = new RunStore(":memory:");
    let builtWith = OLD;
    let measured = { pobVersion: "v9.9.9", revision: 0 };
    const s = withRemeasure({
      store,
      builtWith: () => builtWith,
      measuredWith: () => measured,
      run: (id) => Promise.resolve(remeasured(id, "outdated")),
    });
    await s.run();
    expect(s.view().guides[0]?.outcome?.kind).toBe("status");
    // the rebuild uses the current release and the current PoB: the sweep would delete the row
    builtWith = CURRENT;
    measured = { pobVersion: "v10.0.0", revision: 1 };
    expect(s.view().guides).toEqual([]);
    await s.run();
    expect(store.listPatchChecks(CURRENT)).toEqual([]);
    IDS = ALL;
  });

  it("keeps the time of the catalog check when it only drops a superseded re-measurement", async () => {
    IDS = [ID.a];
    const store = new RunStore(":memory:");
    let measured = { pobVersion: "v9.9.9", revision: 0 };
    let now = "2026-11-26T08:00:00.000Z";
    const s = new GuideSweeper({
      listGuideIds: () => IDS,
      revalidate: (() => Promise.resolve(status(CURRENT))) as never,
      builtWith: () => OLD,
      save: (g, to, outcome, at, r) => store.savePatchCheck(g, to, outcome, at, r),
      remove: (g, to) => store.deletePatchCheck(g, to),
      list: (to) => store.listPatchChecks(to),
      currentReleaseId: CURRENT,
      remeasure: {
        pobVersion: NEW_POB,
        settingsVersion: SETTINGS_VERSION,
        measuredWith: () => measured,
        run: ((id: string) => Promise.resolve(remeasured(id, "outdated"))) as never,
      },
      now: () => new Date(now),
      logger: createMemoryLogger(),
    });
    await s.run();
    measured = { pobVersion: "v10.0.0", revision: 1 };
    now = "2026-11-27T08:00:00.000Z";
    await s.run();
    const [row] = store.listPatchChecks(CURRENT);
    expect(row?.remeasure).toBeUndefined();
    expect(row?.checkedAt).toBe("2026-11-26T08:00:00.000Z");
    IDS = ALL;
  });

  it("keeps showing and checking stored results when a run record is damaged", async () => {
    IDS = [ID.a, ID.b];
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { DatabaseSync } = await import("node:sqlite");
    const path = join(mkdtempSync(join(tmpdir(), "astrolabe-sweep-")), "broken.sqlite");
    const logger = createMemoryLogger();
    const store = new RunStore(path, logger);
    store.savePatchCheck(
      ID.a,
      CURRENT,
      { kind: "status", status: status(CURRENT) } as never,
      "2026-11-25T08:00:00.000Z",
      {
        kind: "status",
        status: remeasured(ID.a, "outdated"),
      } as never,
    );
    // a run record that names guide a but does not match the contract: findGuide throws
    const raw = new DatabaseSync(path);
    raw
      .prepare("INSERT INTO runs (run_id, session_code, record, updated_at) VALUES (?, NULL, ?, ?)")
      .run("r-broken", JSON.stringify({ guideId: ID.a, broken: true }), "2026-11-25T08:00:00.000Z");
    raw.close();
    expect(() => store.findGuide(ID.a)).toThrow();
    const calls: string[] = [];
    const s = withRemeasure({
      store,
      logger,
      // as in start.ts: the metadata of the stored guide
      measuredWith: (id) =>
        id === ID.a
          ? (store.findGuide(id) as { metadata: { pobVersion: string; revision: number } }).metadata
          : { pobVersion: "v9.9.9", revision: 0 },
      run: (id) => {
        calls.push(id);
        return Promise.resolve(remeasured(id, "current"));
      },
    });
    const [shown] = s.view().guides;
    expect(shown?.remeasure).toMatchObject({ status: { verdict: "outdated" } });
    expect(logger.entries).toContainEqual({
      level: "error",
      message: "the stored guide could not be read",
    });
    await s.run();
    expect(s.view().error).toBeUndefined();
    // the damaged guide does not stop the sweep: b is measured
    expect(calls).toContain(ID.b);
    IDS = ALL;
  });

  it("re-measures a newer revision still measured with the old PoB", async () => {
    IDS = [ID.a];
    const store = new RunStore(":memory:");
    let revision = 0;
    const s = withRemeasure({
      store,
      measuredWith: () => ({ pobVersion: "v9.9.9", revision }),
      run: (id) =>
        Promise.resolve(remeasured(id, revision === 0 ? "outdated" : "current", revision)),
    });
    await s.run();
    revision = 1;
    await s.run();
    expect(s.view().guides[0]?.remeasure).toMatchObject({
      status: { verdict: "current", guideRevision: 1 },
    });
    IDS = ALL;
  });

  it("stores nothing when the sweep is stopped during a re-measurement", async () => {
    IDS = [ID.a];
    const store = new RunStore(":memory:");
    let sawStop = false;
    const s: GuideSweeper = withRemeasure({
      store,
      run: (_id, options) => {
        void s.stop();
        sawStop = options?.stopped?.() === true;
        return Promise.reject(new RemeasureStoppedError(ID.a));
      },
    });
    await s.run();
    expect(sawStop).toBe(true);
    expect(store.listPatchChecks(CURRENT)).toEqual([]);
    IDS = ALL;
  });

  it("shows a damaged stored re-measurement as an internal error", () => {
    const logger = createMemoryLogger();
    const store = new RunStore(":memory:", logger);
    const ok = { kind: "status", status: status(CURRENT) } as never;
    store.savePatchCheck(ID.a, CURRENT, ok, "2026-11-26T08:00:00.000Z", {
      kind: "error",
      code: "from_the_future",
      message: "x",
    } as never);
    const [row] = store.listPatchChecks(CURRENT);
    expect(row?.outcome?.kind).toBe("status");
    expect(row?.remeasure).toMatchObject({ kind: "error", code: "internal" });
    expect(logger.entries.filter((e) => e.level === "error")).toHaveLength(1);
  });

  it("shows a row with neither part as damaged", () => {
    const logger = createMemoryLogger();
    const store = new RunStore(":memory:", logger);
    store.savePatchCheck(ID.a, CURRENT, null, "2026-11-26T08:00:00.000Z", null);
    const [row] = store.listPatchChecks(CURRENT);
    expect(row?.outcome).toMatchObject({ kind: "error", code: "internal" });
  });

  it("adds the re-measurement column to a database an older version created, also twice", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { DatabaseSync } = await import("node:sqlite");
    const path = join(mkdtempSync(join(tmpdir(), "astrolabe-sweep-")), "old.sqlite");
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE patch_checks (guide_id TEXT NOT NULL, to_release_id TEXT NOT NULL,
      outcome TEXT NOT NULL, checked_at TEXT NOT NULL, PRIMARY KEY (guide_id, to_release_id))`);
    old
      .prepare("INSERT INTO patch_checks VALUES (?, ?, ?, ?)")
      .run(
        ID.a,
        CURRENT,
        JSON.stringify({ kind: "status", status: status(CURRENT) }),
        "2026-11-25T08:00:00.000Z",
      );
    old.close();
    const first = new RunStore(path);
    const second = new RunStore(path);
    const [row] = second.listPatchChecks(CURRENT);
    expect(row?.outcome?.kind).toBe("status");
    expect(row?.remeasure).toBeUndefined();
    first.close();
    second.close();
  });
});
