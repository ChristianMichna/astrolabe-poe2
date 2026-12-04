import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { GuideView } from "@astrolabe/contracts/guide";
import { RichTextView } from "../guide/RichTextView";
import { FurtherReadingSection } from "./GuideText";

afterEach(cleanup);

const finding = {
  id: "boss-order",
  section: "playstyle",
  topic: "Boss phases",
  claim: [{ type: "text", text: "Fixture claim in the researcher's words." }],
  source: {
    url: "https://maxroll.gg/guide",
    title: "Fixture guide page",
    retrievedAt: "2026-11-28T00:00:00Z",
  },
  entities: [],
};
const viewWith = (research: unknown[]) =>
  ({ guide: { research }, names: {}, results: {} }) as never as GuideView;

describe("further reading of a guide", () => {
  it("lists each page once with its link, host and the topics it helps with", () => {
    const second = { ...finding, id: "boss-phases", topic: "Fixture second topic" };
    render(<FurtherReadingSection view={viewWith([finding, second])} />);
    const links = screen.getAllByRole("link", { name: "Fixture guide page" });
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe("https://maxroll.gg/guide");
    expect(screen.getByText("(maxroll.gg)")).toBeTruthy();
    expect(screen.getByText("Boss phases · Fixture second topic")).toBeTruthy();
    expect(screen.queryByText("Fixture claim in the researcher's words.")).toBeNull();
  });

  it("still renders when a link cannot be parsed, and shows the raw link instead of a host", () => {
    const odd = { ...finding, source: { ...finding.source, url: "https://a.1" } };
    render(<FurtherReadingSection view={viewWith([odd])} />);
    expect(screen.getByText("(https://a.1)")).toBeTruthy();
  });

  it("shows nothing when the guide was written without research", () => {
    const { container } = render(<FurtherReadingSection view={viewWith([])} />);
    expect(container.textContent).toBe("");
  });

  it("shows no citation in the text, known or unknown", () => {
    const { container } = render(
      <RichTextView
        view={viewWith([finding])}
        text={[
          { type: "text", text: "Fixture sentence." },
          { type: "source", id: "boss-order" },
          { type: "source", id: "made-up" },
        ]}
      />,
    );
    expect(container.textContent).toBe("Fixture sentence.");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("closes up the space a dropped citation leaves before punctuation", () => {
    const { container } = render(
      <RichTextView
        view={viewWith([finding])}
        text={[
          { type: "text", text: "Reach the fourth act " },
          { type: "source", id: "boss-order" },
          { type: "text", text: "." },
        ]}
      />,
    );
    expect(container.textContent).toBe("Reach the fourth act.");
  });
});
