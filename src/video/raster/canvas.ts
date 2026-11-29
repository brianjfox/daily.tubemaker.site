// A small anti-aliased rasterizer in plain JavaScript: fills polygons (by accumulated signed area, the
// way font renderers do) with a colour or gradient, and draws scaled pictures with smooth sampling.
import type { Pixels } from "./png";

export type Pt = [number, number];
/** x' = a*x + c*y + e, y' = b*x + d*y + f */
export type Matrix = [number, number, number, number, number, number];
export type Rect = { x0: number; y0: number; x1: number; y1: number };
/** Solid RGBA (0 to 255, alpha 0 to 1), or a lookup table of 256 RGBA colours indexed by t(x, y) in 0..1. */
export type Paint = { rgba: [number, number, number, number] } | { lut: Float32Array; t: (x: number, y: number) => number };

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
export const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
export const apply = (m: Matrix, x: number, y: number): Pt => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export function invert(m: Matrix): Matrix {
  const det = m[0] * m[3] - m[1] * m[2] || 1e-12;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

let acc = new Float32Array(0);

export class Canvas {
  readonly data: Uint8ClampedArray;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.data = new Uint8ClampedArray(width * height * 4);
  }

  get full(): Rect {
    return { x0: 0, y0: 0, x1: this.width, y1: this.height };
  }

  private blend(i: number, r: number, g: number, b: number, a: number) {
    const d = this.data;
    if (a >= 0.999) {
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
      d[i + 3] = 255;
      return;
    }
    const da = d[i + 3]! / 255;
    const oa = a + da * (1 - a);
    if (oa <= 0) return;
    const k = (da * (1 - a)) / oa;
    const s = a / oa;
    d[i] = r * s + d[i]! * k;
    d[i + 1] = g * s + d[i + 1]! * k;
    d[i + 2] = b * s + d[i + 2]! * k;
    d[i + 3] = oa * 255;
  }

  /** Fill the polygons (each implicitly closed) inside clip, nonzero-like: overlapping parts are filled once. */
  fill(polys: Pt[][], paint: Paint, opacity: number, clip: Rect) {
    if (opacity <= 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of polys)
      for (const [x, y] of p) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    const ix0 = Math.max(Math.floor(minX), Math.floor(clip.x0), 0);
    const iy0 = Math.max(Math.floor(minY), Math.floor(clip.y0), 0);
    const ix1 = Math.min(Math.ceil(maxX), Math.ceil(clip.x1), this.width);
    const iy1 = Math.min(Math.ceil(maxY), Math.ceil(clip.y1), this.height);
    const W = ix1 - ix0;
    const H = iy1 - iy0;
    if (W <= 0 || H <= 0) return;
    const stride = W + 2;
    if (acc.length < stride * H) acc = new Float32Array(stride * H);
    else acc.fill(0, 0, stride * H);
    for (const p of polys) {
      const n = p.length;
      if (n < 2) continue;
      for (let i = 0; i < n; i++) {
        const a = p[i]!;
        const b = p[(i + 1) % n]!;
        clipLine(a[0] - ix0, a[1] - iy0, b[0] - ix0, b[1] - iy0, W, H, stride);
      }
    }
    const solid = "rgba" in paint ? paint.rgba : undefined;
    const lut = "lut" in paint ? paint.lut : undefined;
    for (let y = 0; y < H; y++) {
      let sum = 0;
      const row = y * stride;
      for (let x = 0; x < W; x++) {
        sum += acc[row + x]!;
        let cov = sum < 0 ? -sum : sum;
        if (cov < 0.002) continue;
        if (cov > 1) cov = 1;
        const i = ((iy0 + y) * this.width + ix0 + x) * 4;
        if (solid) this.blend(i, solid[0], solid[1], solid[2], solid[3] * cov * opacity);
        else {
          let t = (paint as { t: (x: number, y: number) => number }).t(ix0 + x + 0.5, iy0 + y + 0.5);
          t = t < 0 ? 0 : t > 1 ? 255 : Math.round(t * 255);
          const k = t * 4;
          this.blend(i, lut![k]!, lut![k + 1]!, lut![k + 2]!, lut![k + 3]! * cov * opacity);
        }
      }
    }
  }

  /** Draw a picture; m maps the picture's pixel coordinates to the canvas. Only scale and move are expected. */
  drawImage(src: Pixels, m: Matrix, opacity: number, clip: Rect) {
    let img = src;
    let mm = m;
    // Shrinking a lot: average blocks first so the result is smooth, not speckled.
    const shrink = Math.floor(1 / Math.max(Math.abs(m[0]), Math.abs(m[3]), 1e-6));
    if (shrink >= 2) {
      img = boxShrink(src, shrink);
      mm = multiply(m, [src.width / img.width, 0, 0, src.height / img.height, 0, 0]);
    }
    const corners = [apply(mm, 0, 0), apply(mm, img.width, img.height)];
    const x0 = Math.max(Math.round(Math.min(corners[0]![0], corners[1]![0])), Math.floor(clip.x0), 0);
    const x1 = Math.min(Math.round(Math.max(corners[0]![0], corners[1]![0])), Math.ceil(clip.x1), this.width);
    const y0 = Math.max(Math.round(Math.min(corners[0]![1], corners[1]![1])), Math.floor(clip.y0), 0);
    const y1 = Math.min(Math.round(Math.max(corners[0]![1], corners[1]![1])), Math.ceil(clip.y1), this.height);
    const inv = invert(mm);
    const s = img.data;
    const w = img.width;
    const h = img.height;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const sx = inv[0] * (x + 0.5) + inv[2] * (y + 0.5) + inv[4] - 0.5;
        const sy = inv[1] * (x + 0.5) + inv[3] * (y + 0.5) + inv[5] - 0.5;
        let fx = Math.floor(sx), fy = Math.floor(sy);
        let tx = sx - fx, ty = sy - fy;
        if (fx < 0) (fx = 0), (tx = 0);
        if (fy < 0) (fy = 0), (ty = 0);
        if (fx >= w - 1) (fx = w - 1), (tx = 0);
        if (fy >= h - 1) (fy = h - 1), (ty = 0);
        const fx1 = fx + (tx > 0 ? 1 : 0);
        const fy1 = fy + (ty > 0 ? 1 : 0);
        const i00 = (fy * w + fx) * 4, i10 = (fy * w + fx1) * 4, i01 = (fy1 * w + fx) * 4, i11 = (fy1 * w + fx1) * 4;
        const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
        const a = (s[i00 + 3]! * w00 + s[i10 + 3]! * w10 + s[i01 + 3]! * w01 + s[i11 + 3]! * w11) / 255;
        if (a <= 0) continue;
        // Colours weighted by alpha so transparent edges do not darken.
        const pr = (s[i00]! * s[i00 + 3]! * w00 + s[i10]! * s[i10 + 3]! * w10 + s[i01]! * s[i01 + 3]! * w01 + s[i11]! * s[i11 + 3]! * w11) / 255 / a;
        const pg = (s[i00 + 1]! * s[i00 + 3]! * w00 + s[i10 + 1]! * s[i10 + 3]! * w10 + s[i01 + 1]! * s[i01 + 3]! * w01 + s[i11 + 1]! * s[i11 + 3]! * w11) / 255 / a;
        const pb = (s[i00 + 2]! * s[i00 + 3]! * w00 + s[i10 + 2]! * s[i10 + 3]! * w10 + s[i01 + 2]! * s[i01 + 3]! * w01 + s[i11 + 2]! * s[i11 + 3]! * w11) / 255 / a;
        this.blend((y * this.width + x) * 4, pr, pg, pb, a * opacity);
      }
    }
  }
}

function boxShrink(src: Pixels, k: number): Pixels {
  const w = Math.max(1, Math.floor(src.width / k));
  const h = Math.max(1, Math.floor(src.height / k));
  const out = new Uint8ClampedArray(w * h * 4);
  const s = src.data;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let j = 0; j < k; j++) {
        let i = ((y * k + j) * src.width + x * k) * 4;
        for (let q = 0; q < k; q++, i += 4) {
          const al = s[i + 3]!;
          r += s[i]! * al;
          g += s[i + 1]! * al;
          b += s[i + 2]! * al;
          a += al;
        }
      }
      const o = (y * w + x) * 4;
      if (a > 0) {
        out[o] = r / a;
        out[o + 1] = g / a;
        out[o + 2] = b / a;
      }
      out[o + 3] = a / (k * k);
    }
  return { width: w, height: h, data: out };
}

/** Split a line at the left and right edges; a part outside is kept as a vertical line on the edge. */
function clipLine(x0: number, y0: number, x1: number, y1: number, W: number, H: number, stride: number) {
  if (y0 === y1) return;
  for (const edge of [0, W]) {
    if ((x0 < edge && x1 > edge) || (x0 > edge && x1 < edge)) {
      const ym = y0 + ((edge - x0) * (y1 - y0)) / (x1 - x0);
      clipLine(x0, y0, edge, ym, W, H, stride);
      clipLine(edge, ym, x1, y1, W, H, stride);
      return;
    }
  }
  const cx = (x: number) => (x < 0 ? 0 : x > W ? W : x);
  line(cx(x0), y0, cx(x1), y1, H, stride);
}

/** Add one edge's signed area to the accumulation buffer (after font-rs by Raph Levien). */
function line(px0: number, py0: number, px1: number, py1: number, H: number, stride: number) {
  let dir = 1;
  let ax = px0, ay = py0, bx = px1, by = py1;
  if (ay > by) {
    dir = -1;
    [ax, ay, bx, by] = [px1, py1, px0, py0];
  }
  const dxdy = (bx - ax) / (by - ay);
  let x = ax;
  if (ay < 0) x -= ay * dxdy;
  const yStart = Math.max(0, Math.floor(ay));
  const yEnd = Math.min(H, Math.ceil(by));
  if (ay < 0) ay = 0;
  for (let y = yStart; y < yEnd; y++) {
    const ls = y * stride;
    const dy = Math.min(y + 1, by) - Math.max(y, ay);
    const xnext = x + dxdy * dy;
    const d = dy * dir;
    const x0 = x < xnext ? x : xnext;
    const x1 = x < xnext ? xnext : x;
    const x0floor = Math.floor(x0);
    const x0i = x0floor;
    const x1ceil = Math.ceil(x1);
    const x1i = x1ceil;
    if (x1i <= x0i + 1) {
      const xmf = 0.5 * (x + xnext) - x0floor;
      acc[ls + x0i] = acc[ls + x0i]! + d - d * xmf;
      acc[ls + x0i + 1] = acc[ls + x0i + 1]! + d * xmf;
    } else {
      const s = 1 / (x1 - x0);
      const x0f = x0 - x0floor;
      const a0 = 0.5 * s * (1 - x0f) * (1 - x0f);
      const x1f = x1 - x1ceil + 1;
      const am = 0.5 * s * x1f * x1f;
      acc[ls + x0i] = acc[ls + x0i]! + d * a0;
      if (x1i === x0i + 2) acc[ls + x0i + 1] = acc[ls + x0i + 1]! + d * (1 - a0 - am);
      else {
        const a1 = s * (1.5 - x0f);
        acc[ls + x0i + 1] = acc[ls + x0i + 1]! + d * (a1 - a0);
        for (let xi = x0i + 2; xi < x1i - 1; xi++) acc[ls + xi] = acc[ls + xi]! + d * s;
        const a2 = a1 + (x1i - x0i - 3) * s;
        acc[ls + x1i - 1] = acc[ls + x1i - 1]! + d * (1 - a2 - am);
      }
      acc[ls + x1i] = acc[ls + x1i]! + d * am;
    }
    x = xnext;
  }
}
