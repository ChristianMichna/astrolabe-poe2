import decode, { init } from "@jsquash/webp/decode.js";
import { WEBP_DECODER_WASM_BASE64 } from "./webp-wasm.js";
import type { DecodedPicture } from "./dds.js";

// Node provides WebAssembly; the server compiles without the DOM typings that declare it.
declare const WebAssembly: { compile(bytes: Uint8Array): Promise<unknown> };

/** Largest picture the tree data may hold: the real sheets are up to about 3000 x 2000 pixels. */
const MAX_PIXELS = 64 * 1024 * 1024;

let ready: Promise<void> | undefined;
function initDecoder(): Promise<void> {
  ready ??= (async () => {
    const module = await WebAssembly.compile(Buffer.from(WEBP_DECODER_WASM_BASE64, "base64"));
    await init(module as Parameters<typeof init>[0]);
  })();
  return ready;
}

/** RGBA pixels of a WebP picture (the tree art of Path of Building 0.25 and later). */
export async function decodeWebp(bytes: Uint8Array, label: string): Promise<DecodedPicture> {
  // a RIFF container with a WEBP form type; anything else is not decoded
  const isWebp =
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP";
  if (!isWebp) throw new Error(`${label} is not a WebP picture`);
  await initDecoder();
  let image;
  try {
    image = await decode(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
  } catch (cause) {
    throw new Error(`Could not decode ${label}`, { cause });
  }
  if (image.width * image.height > MAX_PIXELS) throw new Error(`${label} is larger than expected`);
  return {
    width: image.width,
    height: image.height,
    rgba: new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength),
  };
}

/** Halves a picture's size (averaging 2 x 2 pixels, alpha-weighted) until its longer edge is at most `maxEdge`. */
export function shrinkTo(picture: DecodedPicture, maxEdge: number): DecodedPicture {
  let current = picture;
  while (
    Math.max(current.width, current.height) > maxEdge &&
    current.width > 1 &&
    current.height > 1
  ) {
    const width = Math.max(1, current.width >> 1);
    const height = Math.max(1, current.height >> 1);
    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let dy = 0; dy < 2; dy++) {
          for (let dx = 0; dx < 2; dx++) {
            const at = ((y * 2 + dy) * current.width + x * 2 + dx) * 4;
            const alpha = current.rgba[at + 3] ?? 0;
            r += (current.rgba[at] ?? 0) * alpha;
            g += (current.rgba[at + 1] ?? 0) * alpha;
            b += (current.rgba[at + 2] ?? 0) * alpha;
            a += alpha;
          }
        }
        const out = (y * width + x) * 4;
        if (a > 0) {
          rgba[out] = Math.round(r / a);
          rgba[out + 1] = Math.round(g / a);
          rgba[out + 2] = Math.round(b / a);
        }
        rgba[out + 3] = Math.round(a / 4);
      }
    }
    current = { width, height, rgba };
  }
  return current;
}
