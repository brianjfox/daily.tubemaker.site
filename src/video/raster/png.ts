// PNG reading and writing in plain JavaScript. The zlib part uses the runtime's own
// CompressionStream and DecompressionStream, which both Bun and Cloudflare Workers have.

export type Pixels = { width: number; height: number; data: Uint8ClampedArray };

async function through(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const body = new Blob([bytes as BlobPart]).stream().pipeThrough(stream as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(body).arrayBuffer());
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array, start: number, end: number) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** Write RGBA pixels as a PNG (8-bit RGBA, Paeth filter on every row). */
export async function encodePng(img: Pixels): Promise<Uint8Array> {
  const { width, height, data } = img;
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1);
    const row = y * stride;
    raw[o] = 4;
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? data[row + x - 4]! : 0;
      const b = y > 0 ? data[row - stride + x]! : 0;
      const c = x >= 4 && y > 0 ? data[row - stride + x - 4]! : 0;
      raw[o + 1 + x] = (data[row + x]! - paeth(a, b, c)) & 0xff;
    }
  }
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = await through(raw, new CompressionStream("deflate"));
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** Read a PNG of any standard kind (grey, colour, palette, with or without alpha, 1 to 16 bits, interlaced or not) into RGBA pixels. */
export async function decodePng(bytes: Uint8Array): Promise<Pixels> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let width = 0, height = 0, depth = 8, colorType = 6, interlace = 0;
  let palette: Uint8Array | undefined;
  let trns: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  while (at + 8 <= bytes.length) {
    const len = v.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!);
    const body = bytes.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") {
      width = v.getUint32(at + 8);
      height = v.getUint32(at + 12);
      depth = body[8]!;
      colorType = body[9]!;
      interlace = body[12]!;
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") trns = body;
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    at += 12 + len;
  }
  const channels = CHANNELS[colorType];
  if (!width || !height || !channels || !idat.length) throw new Error("not a readable PNG");
  const joined = new Uint8Array(idat.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of idat) {
    joined.set(p, o);
    o += p.length;
  }
  const raw = await through(joined, new DecompressionStream("deflate"));
  const bpp = Math.max(1, (channels * depth) >> 3);
  const out = new Uint8ClampedArray(width * height * 4);
  const max = (1 << depth) - 1;
  const trnsGrey = trns && colorType === 0 ? (trns[0]! << 8) | trns[1]! : -1;
  const trnsRgb = trns && colorType === 2 ? [(trns[0]! << 8) | trns[1]!, (trns[2]! << 8) | trns[3]!, (trns[4]! << 8) | trns[5]!] : undefined;

  let pos = 0;
  /** Unfilter one (sub)image of w by h and write its pixels at (x0 + i*dx, y0 + j*dy). */
  const pass = (w: number, h: number, x0: number, y0: number, dx: number, dy: number) => {
    if (!w || !h) return;
    const stride = Math.ceil((w * channels * depth) / 8);
    let prev = new Uint8Array(stride);
    for (let j = 0; j < h; j++) {
      const filter = raw[pos++]!;
      const line = raw.slice(pos, pos + stride);
      pos += stride;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? line[i - bpp]! : 0;
        const b = prev[i]!;
        const c = i >= bpp ? prev[i - bpp]! : 0;
        const x = line[i]!;
        line[i] = filter === 1 ? x + a : filter === 2 ? x + b : filter === 3 ? x + ((a + b) >> 1) : filter === 4 ? x + paeth(a, b, c) : x;
      }
      prev = line;
      const sample = (k: number) => {
        if (depth === 8) return line[k]!;
        if (depth === 16) return (line[k * 2]! << 8) | line[k * 2 + 1]!;
        const bit = k * depth;
        return (line[bit >> 3]! >> (8 - depth - (bit & 7))) & max;
      };
      const to8 = (s: number) => (depth === 16 ? s >> 8 : depth === 8 ? s : Math.round((s * 255) / max));
      for (let i = 0; i < w; i++) {
        const d = ((y0 + j * dy) * width + x0 + i * dx) * 4;
        const k = i * channels;
        if (colorType === 3) {
          const idx = sample(k);
          out[d] = palette?.[idx * 3] ?? 0;
          out[d + 1] = palette?.[idx * 3 + 1] ?? 0;
          out[d + 2] = palette?.[idx * 3 + 2] ?? 0;
          out[d + 3] = trns && idx < trns.length ? trns[idx]! : 255;
        } else if (colorType === 0 || colorType === 4) {
          const g = sample(k);
          out[d] = out[d + 1] = out[d + 2] = to8(g);
          out[d + 3] = colorType === 4 ? to8(sample(k + 1)) : g === trnsGrey ? 0 : 255;
        } else {
          const r = sample(k), g = sample(k + 1), b = sample(k + 2);
          out[d] = to8(r);
          out[d + 1] = to8(g);
          out[d + 2] = to8(b);
          out[d + 3] = colorType === 6 ? to8(sample(k + 3)) : trnsRgb && r === trnsRgb[0] && g === trnsRgb[1] && b === trnsRgb[2] ? 0 : 255;
        }
      }
    }
  };
  if (interlace) {
    for (const [sx, sy, dx, dy] of [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const)
      pass(Math.ceil((width - sx) / dx), Math.ceil((height - sy) / dy), sx, sy, dx, dy);
  } else pass(width, height, 0, 0, 1, 1);
  return { width, height, data: out };
}
