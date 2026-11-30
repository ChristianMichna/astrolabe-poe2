import { StrictMode, type ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReleasedImage, useReleasedImages } from "./use-released-image";

class FakeBitmap {
  close = vi.fn();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("ImageBitmap", FakeBitmap);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const strict = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>;
const bitmap = () => new FakeBitmap() as unknown as ImageBitmap & FakeBitmap;

describe("useReleasedImage", () => {
  it("keeps the picture open through the double effect of the development mode", () => {
    const image = bitmap();
    renderHook(() => useReleasedImage(image), { wrapper: strict });
    vi.runAllTimers();
    expect(image.close).not.toHaveBeenCalled();
  });

  it("closes the picture on unmount", () => {
    const image = bitmap();
    const { unmount } = renderHook(() => useReleasedImage(image), { wrapper: strict });
    unmount();
    vi.runAllTimers();
    expect(image.close).toHaveBeenCalledTimes(1);
  });

  it("closes the old picture, not the new one, when another arrives", () => {
    const first = bitmap();
    const second = bitmap();
    const { rerender } = renderHook(({ image }) => useReleasedImage(image), {
      wrapper: strict,
      initialProps: { image: first },
    });
    rerender({ image: second });
    vi.runAllTimers();
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(second.close).not.toHaveBeenCalled();
  });
});

describe("useReleasedImages", () => {
  it("keeps the set open through the double effect and closes all of it on unmount", () => {
    const images = [bitmap(), bitmap()];
    const { unmount } = renderHook(() => useReleasedImages(images), { wrapper: strict });
    vi.runAllTimers();
    expect(images.every((image) => image.close.mock.calls.length === 0)).toBe(true);
    unmount();
    vi.runAllTimers();
    expect(images.map((image) => image.close.mock.calls.length)).toEqual([1, 1]);
  });

  it("closes the old set, not the new one, when another arrives", () => {
    const first = [bitmap()];
    const second = [bitmap()];
    const { rerender } = renderHook(({ set }) => useReleasedImages(set), {
      initialProps: { set: first },
      wrapper: strict,
    });
    rerender({ set: second });
    vi.runAllTimers();
    expect(first[0]?.close).toHaveBeenCalledTimes(1);
    expect(second[0]?.close).not.toHaveBeenCalled();
  });
});
