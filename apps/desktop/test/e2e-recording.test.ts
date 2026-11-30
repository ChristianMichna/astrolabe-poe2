import { describe, expect, it } from "vitest";
import {
  buildRecording,
  rebindCalcRefs,
  replay,
  retargetRecording,
  ReplayError,
  ReplayRetry,
  type ReplayPort,
  type ReplayStep,
  type Recording,
  type RunLike,
} from "../e2e/recording.ts";

const request = { dataReleaseId: "poe2-test+r1" };
const run: RunLike = {
  request,
  phase: "done",
  results: {
    "S1.profile": { type: "S1.profile", by: "claude", value: { b: 2 }, at: "2026-01-01T00:00:02Z" },
    "S0.skill": { type: "S0.skill", by: "claude", value: { a: 1 }, at: "2026-01-01T00:00:01Z" },
    "S3.table": { type: "S3.table", by: "server", value: {}, at: "2026-01-01T00:00:03Z" },
  },
  interventions: [
    { intervention: { kind: "chooseVariant", candidateKey: "c1" }, at: "2026-01-01T00:00:05Z" },
    { intervention: { kind: "pause" }, at: "2026-01-01T00:00:04Z" },
  ],
};

/** A fake app that asks for the given types in order, waits once for the player, then is done. */
function fakeApp(types: string[], waitAfter = 1) {
  const log: string[] = [];
  let index = 0;
  let waitingFor: "player" | undefined;
  const current = (): ReplayStep => {
    if (waitingFor === "player") return { kind: "wait_user" };
    const type = types[index];
    return type === undefined
      ? { kind: "done", guideId: "g1" }
      : { kind: "task", task: { taskId: `t${index}`, type, attempt: 1 } };
  };
  const port: ReplayPort = {
    next: () => Promise.resolve(current()),
    submit: (task, payload) => {
      log.push(`submit ${task.taskId} ${JSON.stringify(payload)}`);
      index += 1;
      if (index === waitAfter) waitingFor = "player";
      return Promise.resolve({ result: "accepted", next: current() });
    },
    intervene: (i) => {
      log.push(`intervene ${String(i["kind"])}`);
      waitingFor = undefined;
      return Promise.resolve();
    },
  };
  return { port, log };
}

describe("buildRecording", () => {
  it("keeps the planning answers in acceptance order and the player's decisions", () => {
    const recording = buildRecording(run);
    expect(recording.answers).toEqual([
      { type: "S0.skill", value: { a: 1 } },
      { type: "S1.profile", value: { b: 2 } },
    ]);
    expect(recording.interventions).toEqual([{ kind: "chooseVariant", candidateKey: "c1" }]);
  });

  it("refuses a run that is not finished", () => {
    expect(() => buildRecording({ ...run, phase: "planning" })).toThrow(/planning/);
  });
});

describe("replay", () => {
  const recording: Recording = buildRecording(run);

  it("answers each task from the recording and acts when the app waits for the player", async () => {
    const { port, log } = fakeApp(["S0.skill", "S1.profile"]);
    const result = await replay(port, recording);
    expect(result).toEqual({ guideId: "g1", submitted: 2, interventions: 1 });
    expect(log).toEqual(['submit t0 {"a":1}', "intervene chooseVariant", 'submit t1 {"b":2}']);
  });

  it("fails when the run asks for a task that has no unused answer in the recording", async () => {
    const { port } = fakeApp(["S0.skill", "S2.candidate"]);
    await expect(replay(port, recording)).rejects.toThrow(/S2\.candidate.*no unused answer/);
  });

  it("answers independent tasks that the run hands out in another order than recorded", async () => {
    const { port, log } = fakeApp(["S1.profile", "S0.skill"]);
    const result = await replay(port, recording);
    expect(result.submitted).toBe(2);
    expect(log.filter((l) => l.startsWith("submit"))).toEqual([
      'submit t0 {"b":2}',
      'submit t1 {"a":1}',
    ]);
  });

  it("fails when a recorded answer is rejected now, naming the findings", async () => {
    const { port } = fakeApp(["S0.skill"]);
    port.submit = () =>
      Promise.resolve({
        result: "rejected",
        findings: [{ code: "x" }],
        next: { kind: "done", guideId: "g" },
      });
    await expect(replay(port, recording)).rejects.toThrow(/rejected.*"code":"x"/);
  });

  it("fails when the run ends before all answers were used", async () => {
    const { port } = fakeApp(["S0.skill"], 99);
    await expect(replay(port, recording)).rejects.toBeInstanceOf(ReplayError);
  });

  it("fails when the run keeps waiting and nothing more is recorded", async () => {
    const port: ReplayPort = {
      next: () => new Promise((r) => setTimeout(() => r({ kind: "wait_user" }), 10)),
      submit: () => Promise.reject(new Error("unused")),
      intervene: () => Promise.resolve(),
    };
    await expect(
      replay(port, { ...recording, interventions: [] }, { timeoutMs: 30 }),
    ).rejects.toThrow(/waiting/);
  });

  it("tries a player action again when the app is not ready for it yet", async () => {
    const { port, log } = fakeApp(["S0.skill", "S1.profile"]);
    const inner = port.intervene;
    let refused = 2;
    port.intervene = (i) =>
      refused-- > 0 ? Promise.reject(new ReplayRetry("not measured yet")) : inner(i);
    const result = await replay(port, recording);
    expect(result.interventions).toBe(1);
    expect(log.filter((l) => l.startsWith("intervene"))).toHaveLength(1);
  });

  it("gives up on a player action that is never accepted", async () => {
    const { port } = fakeApp(["S0.skill", "S1.profile"]);
    port.intervene = () => Promise.reject(new ReplayRetry("never"));
    await expect(replay(port, recording, { timeoutMs: 30 })).rejects.toThrow(/never/);
  });
});

describe("rebindCalcRefs", () => {
  const answer = {
    strengths: [[{ type: "calc", ref: { calcId: "calc-old", stat: "CombinedDPS" } }]],
    weaknesses: [[{ type: "calc", ref: { calcId: "calc-old", stat: "TotalEHP" } }]],
  };
  const offered = {
    calcs: [
      { profile: "pinnacle", calcId: "calc-boss" },
      { profile: "mapping", calcId: "calc-new" },
    ],
  };

  it("rebinds each stage of an answer to the calcs of the same stage in the context", () => {
    const cite = (id: string) => ({ type: "calc", ref: { calcId: id, stat: "CombinedDPS" } });
    const recorded = {
      stages: [
        { key: "early", tasks: [[cite("calc-old-1")]] },
        { key: "late", tasks: [[cite("calc-old-2"), cite("calc-old-3")]] },
      ],
    };
    const context = {
      stages: [
        { key: "early", calcs: { mapping: { status: "ok", calcId: "calc-early" } } },
        {
          key: "late",
          calcs: {
            mapping: { status: "ok", calcId: "calc-late" },
            pinnacle: { status: "ok", calcId: "calc-late-boss" },
          },
        },
      ],
    };
    const out = JSON.stringify(
      rebindCalcRefs(recorded, context, {
        "calc-old-1": "mapping",
        "calc-old-2": "mapping",
        "calc-old-3": "pinnacle",
      }),
    );
    expect(out.match(/calc-early/g)).toHaveLength(1);
    expect(out.match(/calc-late"/g)).toHaveLength(1);
    expect(out.match(/calc-late-boss/g)).toHaveLength(1);
    expect(out).not.toContain("calc-old");
  });

  it("falls back to another stage's profile when the stage itself lacks it", () => {
    const recorded = { stages: [{ key: "early", x: { calcId: "calc-old" } }] };
    const context = {
      stages: [
        { key: "early", calcs: { mapping: { status: "ok", calcId: "calc-early" } } },
        { key: "late", calcs: { pinnacle: { status: "ok", calcId: "calc-late-boss" } } },
      ],
    };
    expect(JSON.stringify(rebindCalcRefs(recorded, context, { "calc-old": "pinnacle" }))).toContain(
      "calc-late-boss",
    );
  });

  it("moves the references to the measurement of the same calc profile", () => {
    const out = JSON.stringify(rebindCalcRefs(answer, offered, { "calc-old": "mapping" }));
    expect(out).not.toContain("calc-old");
    expect(out).not.toContain("calc-boss");
    expect(out.match(/calc-new/g)).toHaveLength(2);
  });

  it("leaves answers without references alone", () => {
    const plain = { text: "x" };
    expect(rebindCalcRefs(plain, undefined)).toBe(plain);
  });

  it("refuses an id whose profile the recording does not name", () => {
    expect(() => rebindCalcRefs(answer, offered, {})).toThrow(ReplayError);
  });

  it("refuses when the task offers no measurement for the profile", () => {
    expect(() => rebindCalcRefs(answer, { calcs: [] }, { "calc-old": "mapping" })).toThrow(
      ReplayError,
    );
  });
});

describe("buildRecording calc profiles", () => {
  it("names the profile of each cited measurement", () => {
    const run: RunLike = {
      request: { dataReleaseId: "r" },
      phase: "done",
      results: {
        "S5.target": {
          type: "S5.target",
          by: "engine",
          at: "1",
          value: { mapping: { status: "ok", calcId: "calc-a" } },
        },
        "S9.summary": {
          type: "S9.summary",
          by: "claude",
          at: "2",
          value: { ref: { calcId: "calc-a", stat: "CombinedDPS" } },
        },
      },
      interventions: [],
    };
    expect(buildRecording(run).calcProfiles).toEqual({ "calc-a": "mapping" });
  });
});

describe("calc references of the gem task", () => {
  const run = (cited: string): RunLike => ({
    request: { dataReleaseId: "r" },
    phase: "done",
    results: {
      "S5.target": {
        type: "S5.target",
        by: "server",
        at: "1",
        value: {
          calcs: {
            mapping: { status: "ok", calcId: "calc-a" },
            pinnacle: { status: "ok", calcId: "calc-b" },
          },
        },
      },
      "S5.gems": {
        type: "S5.gems",
        by: "claude",
        at: "2",
        value: { ref: { calcId: cited, stat: "CombinedDPS" } },
      },
    },
    interventions: [],
  });

  it("reads the target's measurements from its calcs", () => {
    const recording = buildRecording(run("calc-b"));
    expect(recording.calcProfiles).toEqual({ "calc-b": "pinnacle" });
    expect(recording.calcProfilesAssumed).toBeUndefined();
  });

  it("gives a measurement the run does not hold the primary profile, and says so", () => {
    const recording = buildRecording(run("calc-own"));
    expect(recording.calcProfiles).toEqual({ "calc-own": "mapping" });
    expect(recording.calcProfilesAssumed).toEqual(["calc-own"]);
  });

  it("moves such a reference to the skeleton measurement the gem task offers", () => {
    const context = {
      skeletonEvaluation: {
        calcs: {
          mapping: { status: "ok", calcId: "calc-skel" },
          pinnacle: { status: "failed", error: { code: "x", message: "y" } },
        },
      },
    };
    const out = rebindCalcRefs({ ref: { calcId: "calc-own" } }, context, {
      "calc-own": "mapping",
    });
    expect(out).toEqual({ ref: { calcId: "calc-skel" } });
  });
});

describe("offered measurements in a nested context", () => {
  it("takes the task's own list first, then a stage's or skeleton's", () => {
    const context = {
      stage: { calcs: { mapping: { status: "ok", calcId: "calc-stage" } } },
      calcs: [{ profile: "mapping", calcId: "calc-top" }],
    };
    expect(rebindCalcRefs({ calcId: "calc-old" }, context, { "calc-old": "mapping" })).toEqual({
      calcId: "calc-top",
    });
    expect(
      rebindCalcRefs({ calcId: "calc-old" }, { stage: context.stage }, { "calc-old": "mapping" }),
    ).toEqual({ calcId: "calc-stage" });
  });
});

describe("calc profiles of older and incomplete runs", () => {
  const base = (target: unknown): RunLike => ({
    request: { dataReleaseId: "r" },
    phase: "done",
    results: {
      ...(target === undefined
        ? {}
        : { "S5.target": { type: "S5.target", by: "server", at: "1", value: target } }),
      "S9.summary": {
        type: "S9.summary",
        by: "claude",
        at: "2",
        value: { ref: { calcId: "calc-a", stat: "CombinedDPS" } },
      },
    },
    interventions: [],
  });

  it("reads a target whose value is the profile record itself (older runs)", () => {
    const recording = buildRecording(base({ pinnacle: { status: "ok", calcId: "calc-a" } }));
    expect(recording.calcProfiles).toEqual({ "calc-a": "pinnacle" });
  });

  it("refuses a citation when the run has no measured target build", () => {
    expect(() => buildRecording(base(undefined))).toThrow(/no measurement of the target build/);
  });

  it("ignores empty entries in a task's measurement list and still refuses a missing profile", () => {
    const context = { calcs: [null, { profile: "mapping", calcId: "calc-now" }] };
    expect(rebindCalcRefs({ calcId: "calc-a" }, context, { "calc-a": "mapping" })).toEqual({
      calcId: "calc-now",
    });
    expect(() => rebindCalcRefs({ calcId: "calc-a" }, context, { "calc-a": "pinnacle" })).toThrow(
      ReplayError,
    );
  });
});

describe("retargetRecording", () => {
  const recorded: Recording = {
    format: "astrolabe-run-recording",
    version: 1,
    request: { dataReleaseId: "poe2-0.5.5.10+r15", skill: "x" },
    answers: [],
    interventions: [],
  };

  it("moves a recording to another revision of the same game version, nothing else changes", () => {
    const out = retargetRecording(recorded, "poe2-0.5.5.10+r19");
    expect(out.request).toEqual({ dataReleaseId: "poe2-0.5.5.10+r19", skill: "x" });
    expect(recorded.request.dataReleaseId).toBe("poe2-0.5.5.10+r15");
  });

  it("refuses another game version", () => {
    expect(() => retargetRecording(recorded, "poe2-1.0.0.1+r1")).toThrow(/record a run/);
  });

  it("refuses ids it cannot read", () => {
    expect(() => retargetRecording(recorded, "latest")).toThrow(/cannot compare/);
  });
});
