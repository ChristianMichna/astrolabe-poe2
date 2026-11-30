import { describe, expect, it } from "vitest";
import { pidsInTasklist } from "../e2e/processes.ts";

// Shape of `tasklist /FO CSV /NH` (image, PID, session, session number, memory).
const rows = [
  '"Astrolabe.exe","4120","Console","1","98,312 K"',
  '"Astrolabe.exe","5532","Console","1","41,020 K"',
  '"Astrolabe-Setup-0.1.418.exe","6044","Console","1","3,880 K"',
  '"luajit.exe","7001","Console","1","12,004 K"',
].join("\r\n");

describe("pidsInTasklist", () => {
  it("finds every process of an exact image name, case-insensitively", () => {
    expect(pidsInTasklist(rows, "Astrolabe.exe")).toEqual(["4120", "5532"]);
    expect(pidsInTasklist(rows, "LUAJIT.EXE")).toEqual(["7001"]);
  });

  it("does not take the installer for the app or the app for the installer", () => {
    expect(pidsInTasklist(rows, "Astrolabe.exe")).not.toContain("6044");
    expect(pidsInTasklist(rows, "Astrolabe-Setup*")).toEqual(["6044"]);
  });

  it("treats a dot as a dot, not as any character", () => {
    expect(pidsInTasklist('"AstrolabeXexe","1","Console","1","1 K"', "Astrolabe.exe")).toEqual([]);
  });

  it("finds nothing in tasklist's answer for no match", () => {
    const none = "INFO: No tasks are running which match the specified criteria.\r\n";
    expect(pidsInTasklist(none, "Astrolabe-Setup*")).toEqual([]);
  });
});
