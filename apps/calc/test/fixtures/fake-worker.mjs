// Fake calc worker for supervisor tests (calc-fake): speaks the worker
// protocol of lua/worker.lua without Path of Building. Numbers are
// deterministic fantasy values, never game values.
//
// Started like the real worker: node fake-worker.mjs <dir> <init.json>
// FAKE_MODE=fail-start | protocol-2 changes start behaviour; calc.stats with
// mainSkill "crash" | "hang" | "garbage" | "wrong-id" | "bad-result" misbehaves on purpose.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const MARKER = "@@ASTROLABE_RPC@@";
const init = JSON.parse(readFileSync(process.argv[3], "utf8"));
const mode = process.env.FAKE_MODE ?? "";

if (mode === "fail-start") {
  process.stderr.write("fake: refusing to start\n");
  process.exit(3);
}

const sha = (s) => createHash("sha256").update(s).digest("hex");
const send = (obj) => process.stdout.write(`${MARKER}${JSON.stringify(obj)}\n`);
const states = new Map();
let next = 1;

// PoB-style noise on stdout must be ignored by the supervisor.
process.stdout.write("Loading main script...\n");

function rpcError(id, kind, message, detail) {
  send({ jsonrpc: "2.0", id, error: { code: -32000, message, data: { kind, detail } } });
}

const handlers = {
  "meta.version": () => ({
    protocolVersion: mode === "protocol-2" ? 2 : init.protocolVersion,
    pobVersion: "0.0.1",
    gameVersion: "0.5",
    dataReleaseId: init.dataReleaseId ?? "poe2-0.5+r0",
    dataHash: init.dataHash,
  }),
  "build.load": (p, id) => {
    if (!p.payload.startsWith("<PathOfBuilding2")) {
      rpcError(id, "build_load_failed", "Not a Path of Building (PoE2) build");
      return undefined;
    }
    const handle = `w${next++}`;
    states.set(handle, p.payload);
    return { handle, warnings: [`fake loaded ${handle}`] };
  },
  "build.export": (p, id) => {
    if (!states.has(p.handle))
      return rpcError(id, "unknown_handle", "Unknown build handle", p.handle);
    return { payload: states.get(p.handle) };
  },
  "build.applyPatch": (p, id) => {
    const xml = states.get(p.handle);
    if (xml === undefined) return rpcError(id, "unknown_handle", "Unknown build handle", p.handle);
    if (p.ops.some((o) => o.op === "setLevel" && o.level > 100)) {
      return rpcError(id, "invalid_params", "Level above maximum", "op 1 (setLevel)");
    }
    // like PoB: an attribute choice is only valid for an attribute passive (fixture id prefix)
    const badAttribute = p.ops.findIndex(
      (o) => o.op === "setAttribute" && !String(o.nodeId).startsWith("fake_attribute"),
    );
    if (badAttribute >= 0) {
      return rpcError(
        id,
        "invalid_params",
        "Passive node is not an attribute passive",
        `op ${badAttribute + 1} (setAttribute)`,
      );
    }
    const handle = `w${next++}`;
    states.set(handle, `${xml}<!--${JSON.stringify(p.ops)}-->`);
    return { handle, warnings: [] };
  },
  "build.release": (p, id) => {
    if (!states.delete(p.handle))
      return rpcError(id, "unknown_handle", "Unknown build handle", p.handle);
    return {};
  },
  "build.template": (p) => ({
    payload: `<PathOfBuilding2><Build level="1" className="${p.classId}"/></PathOfBuilding2>`,
  }),
  // fixed fantasy node list for calc.nodePower (supervisor tests)
  "tree.reachable": (p, id) => {
    if (!states.has(p.handle))
      return rpcError(id, "unknown_handle", "Unknown build handle", p.handle);
    return {
      nodes: [
        { nodeId: "101", pathCost: 1, path: ["101"] },
        { nodeId: "102", pathCost: 3, path: ["104", "103", "102"] },
      ],
    };
  },
  // calc.itemPower candidates: slot "NoSlot" fails the request, slot "Garbage" answers with the
  // wrong keys; a candidate mentioning "badItem" fails on its own.
  "item.candidates": (p, id) => {
    if (!states.has(p.handle))
      return rpcError(id, "unknown_handle", "Unknown build handle", p.handle);
    if (p.slot === "NoSlot") return rpcError(id, "invalid_params", "No such slot", p.slot);
    const results = p.candidates.map((c) => {
      const text = c.kind === "mod" ? `Fake item\n${c.modLine}` : c.itemText;
      if (text.includes("badItem")) {
        return { key: c.key, ok: false, error: { kind: "invalid_params", detail: "unreadable" } };
      }
      return {
        key: p.slot === "Garbage" ? `x${c.key}` : c.key,
        ok: true,
        itemText: text,
        unsupportedLines: c.kind === "item" && text.includes("odd") ? ["odd"] : [],
      };
    });
    return { results };
  },
  // Fast tree path: one answer per candidate. FakeFast = 1 marks that this path was used;
  // a node id "drift" makes the worker report that the tree did not restore.
  "calc.evalTree": (p, id) => {
    const xml = states.get(p.handle);
    if (xml === undefined) return rpcError(id, "unknown_handle", "Unknown build handle", p.handle);
    if (JSON.stringify(p.candidates).includes("failChunk")) {
      return rpcError(id, "calc_failed", "Fake chunk failure");
    }
    const results = p.candidates.map((c) => {
      const text = JSON.stringify(c.ops);
      if (text.includes("badNode")) {
        return {
          key: c.key,
          ok: false,
          error: { kind: "invalid_params", detail: "op 1 (allocateNodes): cannot connect" },
        };
      }
      const stats = { FakeLength: xml.length + text.length + 7, FakeFast: 1 };
      return {
        key: c.key,
        ok: true,
        stats: Object.fromEntries(p.metrics.filter((m) => m in stats).map((m) => [m, stats[m]])),
      };
    });
    return { results, drifted: JSON.stringify(p.candidates).includes("driftNode") };
  },
  "calc.stats": (p, id) => {
    const xml = states.get(p.handle);
    if (xml === undefined) return rpcError(id, "unknown_handle", "Unknown build handle", p.handle);
    if (!init.profiles[p.profile])
      return rpcError(id, "invalid_params", "Unknown calc profile", p.profile);
    switch (p.mainSkill) {
      case "crash":
        process.exit(1);
        break;
      case "hang":
        return undefined;
      case "garbage":
        process.stdout.write(`${MARKER}{not json\n`);
        return undefined;
      case "wrong-id":
        send({ jsonrpc: "2.0", id: id + 1000, result: {} });
        return undefined;
      case "bad-result":
        return { calcId: "x" };
      default:
    }
    // patched states whose ops mention these keys misbehave (evalBatch tests)
    if (xml.includes("failCalc")) return rpcError(id, "calc_failed", "Fake calc failure");
    const inputHash = sha(xml);
    return {
      calcId: `calc-${sha(`${inputHash}|${p.profile}|${JSON.stringify(p.overrides ?? {})}`).slice(0, 40)}`,
      ...(p.overrides === undefined ? {} : { overrides: p.overrides }),
      pobVersion: "0.0.1",
      dataReleaseId: init.dataReleaseId ?? "poe2-0.5+r0",
      calcProfile: p.profile,
      inputHash,
      computedAt: new Date().toISOString(),
      mainSkill: p.mainSkill ?? "Fake Skill",
      stats: xml.includes("dropMetric")
        ? { FakePid: process.pid }
        : { FakeLength: xml.length, FakePid: process.pid, FakeFast: 0 },
      warnings: [],
      unsupportedMods: [],
    };
  },
};

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const req = JSON.parse(line);
  const handler = handlers[req.method];
  if (!handler) return rpcError(req.id, "unknown_method", "Method not supported", req.method);
  const result = handler(req.params ?? {}, req.id);
  if (result !== undefined) send({ jsonrpc: "2.0", id: req.id, result });
});
