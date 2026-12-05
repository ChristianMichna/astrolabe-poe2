import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NavMenu } from "./NavMenu";
import { visibleNav, isNavGroup, type NavGroup } from "./route";

const group: NavGroup = {
  group: "tools",
  label: "Tools",
  items: [
    { id: "editor", label: "Tree Editor", href: "#/editor" },
    { id: "catalog", label: "Catalog", href: "#/catalog" },
  ],
};

afterEach(cleanup);

describe("NavMenu", () => {
  it("opens on click and closes on Escape", () => {
    render(<NavMenu group={group} route="guide" />);
    const button = screen.getByRole("button", { name: "Tools" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("link", { name: "Catalog" }).getAttribute("href")).toBe("#/catalog");
    fireEvent.keyDown(button, { key: "Escape" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("closes on a click elsewhere", () => {
    render(<NavMenu group={group} route="guide" />);
    const button = screen.getByRole("button", { name: "Tools" });
    fireEvent.click(button);
    fireEvent.pointerDown(document.body);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("marks the button and the page when the current page is inside", () => {
    render(<NavMenu group={group} route="catalog" />);
    const button = screen.getByRole("button", { name: "Tools" });
    expect(button.getAttribute("aria-current")).toBe("true");
    fireEvent.click(button);
    expect(screen.getByRole("link", { name: "Catalog" }).getAttribute("aria-current")).toBe("page");
  });
});

describe("visibleNav", () => {
  it("keeps only the pages that work without the desktop app in a browser", () => {
    const labels = visibleNav(false).map((entry) => entry.label);
    expect(labels).toEqual(["Tools", "About"]);
    const tools = visibleNav(false).find(isNavGroup);
    expect(tools?.items.map((item) => item.label)).toEqual(["Passive Tree", "Design System"]);
  });

  it("shows every entry in the desktop app", () => {
    expect(visibleNav(true).map((entry) => entry.label)).toEqual([
      "Guides",
      "Plan",
      "Import",
      "Tools",
      "Connect Claude",
      "About",
    ]);
  });
});
