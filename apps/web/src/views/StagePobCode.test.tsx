import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StagePobCodeExport } from "./StagePobCode";

const GUIDE_ID = "00000000-0000-4000-8000-000000000001";
const ANSWER = {
  guideId: GUIDE_ID,
  stageKey: "stage-1",
  label: "Fixture stage",
  pobVersion: "v0.0.1-test",
  code: "fixture-pob-code",
};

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
    render(<StagePobCodeExport guideId={GUIDE_ID} stageKey="stage-1" />);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Get Path of Building code" }));
    const field = await screen.findByRole("textbox");
    expect((field as HTMLTextAreaElement).value).toBe("fixture-pob-code");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `/api/guides/${GUIDE_ID}/stages/stage-1/pob-code`,
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(await screen.findByText(/Copied\./)).toBeTruthy();
    expect(copied).toEqual(["fixture-pob-code"]);
  });

  it("selects the code for Ctrl+C when the clipboard is refused", async () => {
    vi.stubGlobal("fetch", () => answer(200, ANSWER));
    stubClipboard(() => Promise.reject(new Error("not allowed")));
    const execCommand = vi.fn(() => false);
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    render(<StagePobCodeExport guideId={GUIDE_ID} stageKey="stage-1" />);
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
    render(<StagePobCodeExport guideId={GUIDE_ID} stageKey="stage-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Get Path of Building code" }));
    expect(await screen.findByText("Path of Building is not installed.")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("rejects an answer without a code", async () => {
    vi.stubGlobal("fetch", () => answer(200, { ...ANSWER, code: "" }));
    render(<StagePobCodeExport guideId={GUIDE_ID} stageKey="stage-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Get Path of Building code" }));
    expect(await screen.findByText(/does not understand/)).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
