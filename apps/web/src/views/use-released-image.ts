import { useEffect, useRef } from "react";

/**
 * Closes an `ImageBitmap` once the component stops showing it: on unmount or when another picture
 * replaces it. React's development mode runs every effect's cleanup once right after mounting and
 * then the effect again; closing at once would leave the canvas a closed (black) picture. The
 * cleanup therefore waits a tick and closes only if no effect has taken the same picture again.
 */
export function useReleasedImage(
  image: ImageBitmap | HTMLImageElement | HTMLCanvasElement | undefined,
): void {
  const shown = useRef<typeof image>(undefined);
  useEffect(() => {
    shown.current = image;
    return () => {
      shown.current = undefined;
      setTimeout(() => {
        if (shown.current === image) return;
        if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) image.close();
      }, 0);
    };
  }, [image]);
}
