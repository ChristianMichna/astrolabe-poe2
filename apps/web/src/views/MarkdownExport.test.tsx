import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiError } from "../api/client";
import { loadGuideMarkdown, type MarkdownExport } from "../api/markdown";
import { MarkdownExportButton } from "./MarkdownExport";

vi.mock("../api/markdown", () => ({ loadGuideMarkdown: vi.fn() }));
const load = vi.mocked(loadGuideMarkdown);

const GUIDE_ID = "00000000-0000-4000-8000-000000000001";
const BUTTON = { name: "Export Markdown" } as const;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  load.mockReset();
});

function textOf(blob: Blob | undefined): Promise<string> {
  return new Promise((resolve, reject) => {
    if (blob === undefined) return reject(new Error("nothing was saved"));
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("could not read the saved file"));
    reader.readAsText(blob);
  });
}

function stubDownload() {
  const created: Blob[] = [];
  vi.stubGlobal("URL", {
    createObjectURL: (blob: Blob) => {
      created.push(blob);
      return "blob:fixture";
    },
    revokeObjectURL: () => undefined,
  });
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    names.push(this.download);
  });
  return { created, names };
}

describe("MarkdownExportButton", () => {
  it("saves the server's Markdown under the file name it sent", async () => {
    load.mockResolvedValue({ fileName: "Fixture_Ascendancy-Skill.md", text: "# Fixture guide\n" });
    const { created, names } = stubDownload();
    render(<MarkdownExportButton guideId={GUIDE_ID} />);
    fireEvent.click(screen.getByRole("button", BUTTON));
    await waitFor(() => expect(names).toEqual(["Fixture_Ascendancy-Skill.md"]));
    expect(load).toHaveBeenCalledWith(GUIDE_ID, expect.any(AbortSignal));
    expect(created[0]?.type).toBe("text/markdown;charset=utf-8");
    expect(await textOf(created[0])).toBe("# Fixture guide\n");
  });

  it("is disabled while the export runs", async () => {
    let finish: (file: MarkdownExport) => void = () => undefined;
    load.mockReturnValue(
      new Promise<MarkdownExport>((resolve) => {
        finish = resolve;
      }),
    );
    stubDownload();
    render(<MarkdownExportButton guideId={GUIDE_ID} />);
    fireEvent.click(screen.getByRole("button", BUTTON));
    const running = screen.getByRole("button", { name: "Exporting…" }) as HTMLButtonElement;
    expect(running.disabled).toBe(true);
    finish({ fileName: "guide.md", text: "#" });
    const done = (await screen.findByRole("button", BUTTON)) as HTMLButtonElement;
    expect(done.disabled).toBe(false);
  });

  it("shows the server's code and reason and saves nothing when the export fails", async () => {
    load.mockRejectedValue(
      new ApiError("Guide x: entity gem/unknown cannot be exported.", 400, {
        code: "invalid_request",
      }),
    );
    const { created } = stubDownload();
    render(<MarkdownExportButton guideId={GUIDE_ID} />);
    fireEvent.click(screen.getByRole("button", BUTTON));
    expect(await screen.findByText("invalid_request")).toBeTruthy();
    expect(screen.getByText("Guide x: entity gem/unknown cannot be exported.")).toBeTruthy();
    expect(screen.getByText("The Markdown file could not be created")).toBeTruthy();
    expect(created).toEqual([]);
    expect((screen.getByRole("button", BUTTON) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows a network failure without a code and clears it on the next try", async () => {
    load
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ fileName: "guide.md", text: "#" });
    const { names } = stubDownload();
    render(<MarkdownExportButton guideId={GUIDE_ID} />);
    fireEvent.click(screen.getByRole("button", BUTTON));
    expect(await screen.findByText("Failed to fetch")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", BUTTON));
    await waitFor(() => expect(names).toEqual(["guide.md"]));
    expect(screen.queryByText("Failed to fetch")).toBeNull();
  });
});
