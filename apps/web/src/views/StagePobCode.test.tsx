import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ProgressionStage } from "@astrolabe/contracts/build";
import { StagePobCodeExport } from "./StagePobCode";

const GUIDE_ID = "00000000-0000-4000-8000-000000000001";
const ANSWER = {
  guideId: GUIDE_ID,
  stageKey: "stage-1",
  label: "Fixture stage",
  pobVersion: "v0.0.1-test",
  calcProfile: "mapping",
  code: "fixture-pob-code",
};

/** Only the fields the export reads; values are test placeholders, not game data. */
function stageWith(items: unknown[] = []): ProgressionStage {
  return {
    key: "stage-1",
    label: "Fixture stage",
    // A profile of config/web/guide-stats.json, so the stage has a shown calculation.
    calcs: { mapping: { status: "ok", calcId: "calc-1" } },
    state: { items },
  } as unknown as ProgressionStage;
}
const STAGE = stageWith();

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function answer(status: number, body: unknown): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

describe("StagePobCodeExport", () => {
  it("asks the server only on request, shows the code and copies it", async () => {
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(() => answer(200, ANSWER));
    vi.stubGlobal("fetch", fetchMock);
    const copied: string[] = [];
    stubClipboard((text) => {
      copied.push(text);
      return Promise.resolve();
    });
    render(<StagePobCodeExport guideId={GUIDE_ID} stage={STAGE} />);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Get Path of Building code" }));
    const field = await screen.findByRole("textbox");
    expect((field as HTMLTextAreaElement).value).toBe("fixture-pob-code");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `/api/guides/${GUIDE_ID}/stages/stage-1/pob-code?profile=mapping`,
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(await screen.findByText(/Copied\./)).toBeTruthy();
    expect(copied).toEqual(["fixture-pob-code"]);
    expect(screen.getByText(/calc profile mapping/)).toBeTruthy();
  });

  it("copies the selected field when only the Clipboard API is refused", async () => {
    vi.stubGlobal("fetch", () => answer(200, ANSWER));
    stubClipboard(() => Promise.reject(new Error("not allowed")));
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    render(<StagePobCodeExport guideId={GUIDE_ID} stage={STAGE} />);
    fireEvent.click(screen.getByRole("button", { name: "Get Path of Building code" }));
    await screen.findByRole("textbox");
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(await screen.findByText(/Copied\./)).toBeTruthy();
    expect(execCommand).toHaveBeenCalledWith("copy");
  });

  it("names the measuring placeholder weapon the code contains", async () => {
    vi.stubGlobal("fetch", () => answer(200, ANSWER));
    const stage = stageWith([
      {
        slot: "FixtureWeaponSlot",
        item: { kind: "crafted", baseItemId: "b", rarity: "normal", mods: [] },
      },
    ]);
    render(<StagePobCodeExport guideId={GUIDE_ID} stage={stage} />);
    fireEvent.click(screen.getByRole("button", { name: "Get Path of Building code" }));
    expect(await screen.findByText(/FixtureWeaponSlot: an item without modifiers/)).toBeTruthy();
  });

  it("selects the code for Ctrl+C when the clipboard is refused", async () => {
    vi.stubGlobal("fetch", () => answer(200, ANSWER));
    stubClipboard(() => Promise.reject(new Error("not allowed")));
    const execCommand = vi.fn(() => false);
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    render(<StagePobCodeExport guideId={GUIDE_ID} stage={STAGE} />);
    fireEvent.click(screen.getByRole("button", { name: "Get Path of Building code" }));
    const field = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(await screen.findByText(/press Ctrl\+C/)).toBeTruthy();
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(ANSWER.code.length);
  });

  it("shows the server's reason when there is no code, never an empty one", async () => {
    vi.stubGlobal("fetch", () =>
      answer(409, {
        error: { code: "calc_unavailable", message: "Path of Building is not installed." },
      }),
    );
    render(<StagePobCodeExport guideId={GUIDE_ID} stage={STAGE} />);
    fireEvent.click(screen.getByRole("button", { name: "Get Path of Building code" }));
    expect(await screen.findByText("Path of Building is not installed.")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("rejects an answer without a code", async () => {
    vi.stubGlobal("fetch", () => answer(200, { ...ANSWER, code: "" }));
    render(<StagePobCodeExport guideId={GUIDE_ID} stage={STAGE} />);
    fireEvent.click(screen.getByRole("button", { name: "Get Path of Building code" }));
    expect(await screen.findByText(/does not understand/)).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("asks for the build as saved when the stage's shown calculation failed", async () => {
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(() =>
      answer(200, { ...ANSWER, calcProfile: undefined }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const stage = {
      ...STAGE,
      calcs: { mapping: { status: "failed", error: { code: "x", message: "boom" } } },
    } as unknown as ProgressionStage;
    render(<StagePobCodeExport guideId={GUIDE_ID} stage={stage} />);
    fireEvent.click(screen.getByRole("button", { name: "Get Path of Building code" }));
    expect(await screen.findByText(/own configuration/)).toBeTruthy();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `/api/guides/${GUIDE_ID}/stages/stage-1/pob-code`,
    ]);
  });
});
