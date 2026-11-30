import { StrictMode, type ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReleasedImage } from "./use-released-image";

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
