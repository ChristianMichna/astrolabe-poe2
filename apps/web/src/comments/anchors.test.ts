import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { locate, resolveTarget } from "./anchors";

function page(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  return root;
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const all = (): boolean => true;

describe("comment targets", () => {
  it("routes a line to the nearest section the guide can change", () => {
    const root = page(
      `<section data-comment-section="S9.a" data-comment-label="A"><div data-comment-section="S7.x" data-comment-label="X"><p id="p">Hello</p></div></section>`,
    );
    const p = root.querySelector("#p");
    expect(resolveTarget(p, root, all)?.section).toBe("S7.x");
    expect(resolveTarget(p, root, (k) => k === "S9.a")?.section).toBe("S9.a");
    expect(resolveTarget(p, root, () => false)).toBeUndefined();
  });

  it("tells equal lines apart and finds them again", () => {
    const root = page(
      `<section data-comment-section="S9.a" data-comment-label="A"><ul><li>Same</li><li>Same</li></ul></section>`,
    );
    const second = root.querySelectorAll("li")[1];
    const target = resolveTarget(second ?? null, root, all);
    expect(target?.anchor?.excerpt).toBe("Same");
    const located = locate(root, "S9.a", target?.anchor);
    expect(located?.exact).toBe(true);
    expect(located?.element).toBe(second);
  });

  it("falls back to the section when the text was rewritten", () => {
    const root = page(
      `<section data-comment-section="S9.a" data-comment-label="A"><p id="p">Before</p></section>`,
    );
    const anchor = resolveTarget(root.querySelector("#p"), root, all)?.anchor;
    const p = root.querySelector("#p");
    if (p !== null) p.textContent = "After";
    const located = locate(root, "S9.a", anchor);
    expect(located?.exact).toBe(false);
    expect(located?.element.getAttribute("data-comment-section")).toBe("S9.a");
  });

  it("prefers a marked element over the line around it and ignores plain controls", () => {
    const root = page(
      `<section data-comment-section="S9.a" data-comment-label="A"><p>Use <b id="b" data-comment-anchor="gem:Spark" data-comment-label="Gem: Spark">Spark</b></p><button id="btn">Go</button></section>`,
    );
    expect(resolveTarget(root.querySelector("#b"), root, all)?.anchor?.label).toBe("Gem: Spark");
    expect(resolveTarget(root.querySelector("#btn"), root, all)).toBeUndefined();
  });

  it("gives no target for an unlisted section or outside the root", () => {
    const root = page(`<p id="p">Loose</p>`);
    expect(resolveTarget(root.querySelector("#p"), root, all)).toBeUndefined();
  });
});
