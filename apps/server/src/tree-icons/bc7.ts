/**
 * Decoding of the BC7 (BPTC) textures that Path of Building ships its node frames in.
 *
 * Ported from Pillow's BcnDecode.c (public domain, CC0), which follows
 * ARB_texture_compression_bptc. Only the top mip level of one slice is decoded.
 */

const BLOCK_BYTES = 16;

interface ModeInfo {
  /** Subsets. */
  ns: number;
  /** Partition bits. */
  pb: number;
  /** Rotation bits. */
  rb: number;
  /** Index selection bit. */
  isb: number;
  /** Colour and alpha bits per endpoint channel. */
  cb: number;
  ab: number;
  /** P-bit per endpoint / per subset. */
  epb: number;
  spb: number;
  /** Primary and secondary index bits. */
  ib: number;
  ib2: number;
}

// prettier-ignore
const MODES: readonly ModeInfo[] = [
  { ns: 3, pb: 4, rb: 0, isb: 0, cb: 4, ab: 0, epb: 1, spb: 0, ib: 3, ib2: 0 },
  { ns: 2, pb: 6, rb: 0, isb: 0, cb: 6, ab: 0, epb: 0, spb: 1, ib: 3, ib2: 0 },
  { ns: 3, pb: 6, rb: 0, isb: 0, cb: 5, ab: 0, epb: 0, spb: 0, ib: 2, ib2: 0 },
  { ns: 2, pb: 6, rb: 0, isb: 0, cb: 7, ab: 0, epb: 1, spb: 0, ib: 2, ib2: 0 },
  { ns: 1, pb: 0, rb: 2, isb: 1, cb: 5, ab: 6, epb: 0, spb: 0, ib: 2, ib2: 3 },
  { ns: 1, pb: 0, rb: 2, isb: 0, cb: 7, ab: 8, epb: 0, spb: 0, ib: 2, ib2: 2 },
  { ns: 1, pb: 0, rb: 0, isb: 0, cb: 7, ab: 7, epb: 1, spb: 0, ib: 4, ib2: 0 },
  { ns: 2, pb: 6, rb: 0, isb: 0, cb: 5, ab: 5, epb: 1, spb: 0, ib: 2, ib2: 0 },
];

/** Subset of each texel for two subsets (Table.P2), one bit per texel. */
// prettier-ignore
const SUBSETS_2 = [
  0xcccc, 0x8888, 0xeeee, 0xecc8, 0xc880, 0xfeec, 0xfec8, 0xec80, 0xc800, 0xffec,
  0xfe80, 0xe800, 0xffe8, 0xff00, 0xfff0, 0xf000, 0xf710, 0x008e, 0x7100, 0x08ce,
  0x008c, 0x7310, 0x3100, 0x8cce, 0x088c, 0x3110, 0x6666, 0x366c, 0x17e8, 0x0ff0,
  0x718e, 0x399c, 0xaaaa, 0xf0f0, 0x5a5a, 0x33cc, 0x3c3c, 0x55aa, 0x9696, 0xa55a,
  0x73ce, 0x13c8, 0x324c, 0x3bdc, 0x6996, 0xc33c, 0x9966, 0x0660, 0x0272, 0x04e4,
  0x4e40, 0x2720, 0xc936, 0x936c, 0x39c6, 0x639c, 0x9336, 0x9cc6, 0x817e, 0xe718,
  0xccf0, 0x0fcc, 0x7744, 0xee22,
];

/** Subset of each texel for three subsets (Table.P3), two bits per texel. */
// prettier-ignore
const SUBSETS_3 = [
  0xaa685050, 0x6a5a5040, 0x5a5a4200, 0x5450a0a8, 0xa5a50000, 0xa0a05050, 0x5555a0a0,
  0x5a5a5050, 0xaa550000, 0xaa555500, 0xaaaa5500, 0x90909090, 0x94949494, 0xa4a4a4a4,
  0xa9a59450, 0x2a0a4250, 0xa5945040, 0x0a425054, 0xa5a5a500, 0x55a0a0a0, 0xa8a85454,
  0x6a6a4040, 0xa4a45000, 0x1a1a0500, 0x0050a4a4, 0xaaa59090, 0x14696914, 0x69691400,
  0xa08585a0, 0xaa821414, 0x50a4a450, 0x6a5a0200, 0xa9a58000, 0x5090a0a8, 0xa8a09050,
  0x24242424, 0x00aa5500, 0x24924924, 0x24499224, 0x50a50a50, 0x500aa550, 0xaaaa4444,
  0x66660000, 0xa5a0a5a0, 0x50a050a0, 0x69286928, 0x44aaaa44, 0x66666600, 0xaa444444,
  0x54a854a8, 0x95809580, 0x96969600, 0xa85454a8, 0x80959580, 0xaa141414, 0x96960000,
  0xaaaa1414, 0xa05050a0, 0xa0a5a5a0, 0x96000000, 0x40804080, 0xa9a8a9a8, 0xaaaaaa44,
  0x2a4a5254,
];

/** Anchor texel of subset 1 with two subsets (Table.A2). */
// prettier-ignore
const ANCHOR_2 = [
  15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2, 8, 2, 2, 8, 8, 15, 2, 8,
  2, 2, 8, 8, 2, 2, 15, 15, 6, 8, 2, 8, 15, 15, 2, 8, 2, 2, 2, 15, 15, 6, 6, 2, 6, 8, 15, 15, 2,
  2, 15, 15, 15, 15, 15, 2, 2, 15,
];
/** Anchor texels of subsets 1 and 2 with three subsets (Table.A3a, Table.A3b). */
// prettier-ignore
const ANCHOR_3A = [
  3, 3, 15, 15, 8, 3, 15, 15, 8, 8, 6, 6, 6, 5, 3, 3, 3, 3, 8, 15, 3, 3, 6, 10, 5, 8, 8, 6, 8, 5,
  15, 15, 8, 15, 3, 5, 6, 10, 8, 15, 15, 3, 15, 5, 15, 15, 15, 15, 3, 15, 5, 5, 5, 8, 5, 10, 5,
  10, 8, 13, 15, 12, 3, 3,
];
// prettier-ignore
const ANCHOR_3B = [
  15, 8, 8, 3, 15, 15, 3, 8, 15, 15, 15, 15, 15, 15, 15, 8, 15, 8, 15, 3, 15, 8, 15, 8, 3, 15, 6,
  10, 15, 15, 10, 8, 15, 3, 15, 10, 10, 8, 9, 10, 6, 15, 8, 15, 3, 6, 6, 8, 15, 3, 15, 15, 15,
  15, 15, 15, 15, 15, 15, 15, 3, 15, 15, 8,
];

const WEIGHTS: Readonly<Record<number, readonly number[]>> = {
  2: [0, 21, 43, 64],
  3: [0, 9, 18, 27, 37, 46, 55, 64],
  4: [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64],
};

function weights(bits: number): readonly number[] {
  const table = WEIGHTS[bits];
  if (table === undefined) throw new Error(`BC7 has no ${bits}-bit index weights`);
  return table;
}

function subsetOf(subsets: number, partition: number, texel: number): number {
  if (subsets === 2) return ((SUBSETS_2[partition] ?? 0) >> texel) & 1;
  if (subsets === 3) return ((SUBSETS_3[partition] ?? 0) >>> (2 * texel)) & 3;
  return 0;
}

function isAnchor(subsets: number, partition: number, texel: number): boolean {
  if (texel === 0) return true;
  if (subsets === 2) return texel === ANCHOR_2[partition];
  if (subsets === 3) return texel === ANCHOR_3A[partition] || texel === ANCHOR_3B[partition];
  return false;
}

/** Decodes one 16-byte block into 16 RGBA texels (row-major) at `out`. */
function decodeBlock(src: Uint8Array, at: number, out: Uint8Array): void {
  let bit = 0;
  const read = (count: number): number => {
    let value = 0;
    for (let i = 0; i < count; i++) {
      const position = bit + i;
      value |= (((src[at + (position >> 3)] ?? 0) >> (position & 7)) & 1) << i;
    }
    bit += count;
    return value;
  };

  const first = src[at] ?? 0;
  if (first === 0) {
    // reserved mode: transparent black per the specification
    out.fill(0);
    return;
  }
  let mode = 0;
  while (((first >> mode) & 1) === 0) mode++;
  const info = MODES[mode];
  if (info === undefined) throw new Error(`BC7 mode ${mode} is unknown`);
  bit = mode + 1;

  const partition = read(info.pb);
  const rotation = read(info.rb);
  const indexSelection = read(info.isb);
  const endpoints = info.ns * 2;
  // endpoint e, channel c at [e * 4 + c]
  const ep = new Array<number>(endpoints * 4).fill(0);
  for (let channel = 0; channel < 3; channel++) {
    for (let e = 0; e < endpoints; e++) ep[e * 4 + channel] = read(info.cb);
  }
  for (let e = 0; e < endpoints; e++) ep[e * 4 + 3] = info.ab > 0 ? read(info.ab) : 255;

  let cb = info.cb;
  let ab = info.ab;
  const addP = (e: number, p: number) => {
    for (let channel = 0; channel < (ab > 0 ? 4 : 3); channel++) {
      ep[e * 4 + channel] = ((ep[e * 4 + channel] ?? 0) << 1) | p;
    }
  };
  if (info.epb) {
    cb++;
    if (ab > 0) ab++;
    for (let e = 0; e < endpoints; e++) addP(e, read(1));
  }
  if (info.spb) {
    cb++;
    if (ab > 0) ab++;
    for (let e = 0; e < endpoints; e += 2) {
      const p = read(1);
      addP(e, p);
      addP(e + 1, p);
    }
  }
  const expand = (value: number, bits: number) => {
    const shifted = (value << (8 - bits)) & 0xff;
    return shifted | (shifted >> bits);
  };
  for (let e = 0; e < endpoints; e++) {
    for (let channel = 0; channel < 3; channel++) {
      ep[e * 4 + channel] = expand(ep[e * 4 + channel] ?? 0, cb);
    }
    if (ab > 0) ep[e * 4 + 3] = expand(ep[e * 4 + 3] ?? 0, ab);
  }

  const colourWeights = weights(info.ib);
  const alphaWeights = weights(ab > 0 && info.ib2 > 0 ? info.ib2 : info.ib);
  let colourBit = bit;
  let alphaBit = colourBit + 16 * info.ib - info.ns;
  for (let texel = 0; texel < 16; texel++) {
    const subset = subsetOf(info.ns, partition, texel) * 2;
    const ibits = isAnchor(info.ns, partition, texel) ? info.ib - 1 : info.ib;
    bit = colourBit;
    const i0 = read(ibits);
    colourBit = bit;
    let colourWeight = colourWeights[i0] ?? 0;
    let alphaWeight = colourWeight;
    if (ab > 0 && info.ib2 > 0) {
      bit = alphaBit;
      const i1 = read(texel === 0 ? info.ib2 - 1 : info.ib2);
      alphaBit = bit;
      if (indexSelection) {
        colourWeight = alphaWeights[i1] ?? 0;
        alphaWeight = colourWeights[i0] ?? 0;
      } else {
        alphaWeight = alphaWeights[i1] ?? 0;
      }
    }
    const lerp = (channel: number, w: number) =>
      ((64 - w) * (ep[subset * 4 + channel] ?? 0) +
        w * (ep[(subset + 1) * 4 + channel] ?? 0) +
        32) >>
      6;
    const px = texel * 4;
    out[px] = lerp(0, colourWeight);
    out[px + 1] = lerp(1, colourWeight);
    out[px + 2] = lerp(2, colourWeight);
    out[px + 3] = lerp(3, alphaWeight);
    if (rotation > 0) {
      const swap = px + rotation - 1;
      const alpha = out[px + 3] ?? 0;
      out[px + 3] = out[swap] ?? 0;
      out[swap] = alpha;
    }
  }
}

/** Decodes the top mip level of one BC7 slice (`width` x `height`, both multiples of 4) to RGBA8. */
export function decodeBc7(
  data: Uint8Array,
  offset: number,
  width: number,
  height: number,
): Uint8Array {
  if (width % 4 !== 0 || height % 4 !== 0) {
    throw new Error(`BC7 size ${width}x${height} is not a multiple of 4`);
  }
  const blocksX = width / 4;
  const blocksY = height / 4;
  if (offset + blocksX * blocksY * BLOCK_BYTES > data.length) {
    throw new Error("BC7 slice reaches past the end of the texture");
  }
  const out = new Uint8Array(width * height * 4);
  const block = new Uint8Array(64);
  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      decodeBlock(data, offset + (by * blocksX + bx) * BLOCK_BYTES, block);
      for (let row = 0; row < 4; row++) {
        out.set(block.subarray(row * 16, row * 16 + 16), ((by * 4 + row) * width + bx * 4) * 4);
      }
    }
  }
  return out;
}
