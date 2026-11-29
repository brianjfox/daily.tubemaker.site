// Draws the part of SVG the scene pictures use: nested svg with viewBox, g, rect (rounded), circle,
// ellipse, line, polyline, polygon, path (M L H V Q T C S Z), text with the bundled font, image (PNG,
// JPEG or SVG data addresses), linear gradients, fill, stroke, dashes and opacity.
import decodeJpeg from "jpeg-js/lib/decoder.js";
import { Buffer } from "node:buffer";
import { apply, Canvas, IDENTITY, multiply, invert, type Matrix, type Paint, type Pt, type Rect } from "./canvas";
import { decodePng, type Pixels } from "./png";
import type { Font } from "./ttf";

export type Node = { tag: string; attrs: Record<string, string>; children: Node[]; text: string };

const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    const l = e.toLowerCase();
    if (l[0] === "#") return String.fromCodePoint(l[1] === "x" ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10));
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[l]!;
  });

/** Parse SVG text into elements. */
export function parseSvg(src: string): Node {
  const root: Node = { tag: "#root", attrs: {}, children: [], text: "" };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1]!;
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) {
      if (stack.length > 1) stack.pop();
    } else if (m[3]) {
      const attrs: Record<string, string> = {};
      for (const a of m[4]!.matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]!] = decodeEntities(a[2] ?? a[3] ?? "");
      const node: Node = { tag: m[3], attrs, children: [], text: "" };
      top.children.push(node);
      if (!m[5]) stack.push(node);
    } else if (m[6] !== undefined) top.text += decodeEntities(m[6]);
  }
  const svg = root.children.find((c) => c.tag === "svg");
  if (!svg) throw new Error("no <svg> element");
  return svg;
}

const NAMED: Record<string, string> = { white: "#ffffff", black: "#000000", red: "#ff0000", green: "#008000", blue: "#0000ff", grey: "#808080", gray: "#808080", yellow: "#ffff00", orange: "#ffa500" };

/** A colour as [r, g, b, a] with alpha 0..1, or undefined for none. */
export function parseColor(v: string | undefined): [number, number, number, number] | undefined {
  if (!v) return undefined;
  let s = v.trim().toLowerCase();
  if (s === "none" || s === "transparent") return undefined;
  s = NAMED[s] ?? s;
  if (s[0] === "#") {
    const h = s.slice(1);
    if (h.length === 3 || h.length === 4) {
      const n = [...h].map((c) => parseInt(c + c, 16));
      return [n[0]!, n[1]!, n[2]!, h.length === 4 ? n[3]! / 255 : 1];
    }
    if (h.length === 6 || h.length === 8) return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
  }
  const fn = /^rgba?\(([^)]*)\)$/.exec(s);
  if (fn) {
    const p = fn[1]!.split(/[\s,/]+/).filter(Boolean).map((x) => (x.endsWith("%") ? (parseFloat(x) * 255) / 100 : parseFloat(x)));
    return [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] === undefined ? 1 : p[3] > 1 ? p[3] / 255 : p[3]];
  }
  return [0, 0, 0, 1];
}

const num = (v: string | undefined, d = 0) => {
  const n = parseFloat(v ?? "");
  return Number.isFinite(n) ? n : d;
};
const nums = (v: string | undefined) => (v ?? "").match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi)?.map(Number) ?? [];

/** Read the style="" attribute into plain attributes, which win over the element's own. */
function attrsOf(n: Node) {
  if (!n.attrs.style) return n.attrs;
  const out = { ...n.attrs };
  for (const decl of n.attrs.style.split(";")) {
    const i = decl.indexOf(":");
    if (i > 0) out[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
  }
  return out;
}

/** What children take from their parents. */
type Inherited = {
  fill: string;
  stroke: string;
  strokeWidth: number;
  fillOpacity: number;
  strokeOpacity: number;
  dash: string;
  fontSize: number;
  anchor: string;
};

type Ctx = { m: Matrix; clip: Rect; opacity: number; inh: Inherited };

export type Images = (href: string) => Promise<Pixels | Node | undefined>;

/** Load a data: address as pixels (PNG or JPEG) or as a parsed SVG. */
export async function loadDataImage(href: string): Promise<Pixels | Node | undefined> {
  const m = /^data:([^;,]+)((?:;[^;,]+)*?)(;base64)?,(.*)$/s.exec(href.trim());
  if (!m) return undefined;
  const bytes = m[3] ? new Uint8Array(Buffer.from(m[4]!, "base64")) : new TextEncoder().encode(decodeURIComponent(m[4]!));
  return decodeImage(bytes, m[1]!);
}

export async function decodeImage(bytes: Uint8Array, mime = ""): Promise<Pixels | Node | undefined> {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return decodePng(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const j = decodeJpeg(bytes, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 256 });
    return { width: j.width, height: j.height, data: new Uint8ClampedArray(j.data.buffer, j.data.byteOffset, j.data.byteLength) };
  }
  if (mime.includes("svg") || /^\s*(<\?xml|<svg)/.test(new TextDecoder().decode(bytes.subarray(0, 200)))) return parseSvg(new TextDecoder().decode(bytes));
  return undefined;
}

const scaleOf = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;

/** A path flattened to device points: subpaths with whether each is closed. */
type Flat = { pts: Pt[]; closed: boolean }[];

class PathBuilder {
  out: Flat = [];
  private cur: Pt[] | undefined;
  private x = 0;
  private y = 0;
  private sx = 0;
  private sy = 0;
  private lastCtrl: [number, number, string] | undefined;
  constructor(private m: Matrix) {}
  private dev = (x: number, y: number) => apply(this.m, x, y);
  move(x: number, y: number) {
    this.cur = [this.dev(x, y)];
    this.out.push({ pts: this.cur, closed: false });
    this.x = this.sx = x;
    this.y = this.sy = y;
    this.lastCtrl = undefined;
  }
  line(x: number, y: number) {
    if (!this.cur) this.move(this.x, this.y);
    this.cur!.push(this.dev(x, y));
    this.x = x;
    this.y = y;
    this.lastCtrl = undefined;
  }
  private steps(pts: Pt[]) {
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
    return Math.max(1, Math.min(200, Math.ceil(Math.sqrt(len) * 1.5)));
  }
  quad(cx: number, cy: number, x: number, y: number) {
    if (!this.cur) this.move(this.x, this.y);
    const p0 = this.dev(this.x, this.y), p1 = this.dev(cx, cy), p2 = this.dev(x, y);
    const n = this.steps([p0, p1, p2]);
    for (let i = 1; i <= n; i++) {
      const t = i / n, u = 1 - t;
      this.cur!.push([u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]]);
    }
    this.x = x;
    this.y = y;
    this.lastCtrl = [cx, cy, "q"];
  }
  cubic(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number) {
    if (!this.cur) this.move(this.x, this.y);
    const p0 = this.dev(this.x, this.y), p1 = this.dev(c1x, c1y), p2 = this.dev(c2x, c2y), p3 = this.dev(x, y);
    const n = this.steps([p0, p1, p2, p3]);
    for (let i = 1; i <= n; i++) {
      const t = i / n, u = 1 - t;
      const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
      this.cur!.push([a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]]);
    }
    this.x = x;
    this.y = y;
    this.lastCtrl = [c2x, c2y, "c"];
  }
  reflected(kind: string): [number, number] {
    return this.lastCtrl && this.lastCtrl[2] === kind ? [2 * this.x - this.lastCtrl[0], 2 * this.y - this.lastCtrl[1]] : [this.x, this.y];
  }
  close() {
    if (this.out.length) this.out[this.out.length - 1]!.closed = true;
    this.x = this.sx;
    this.y = this.sy;
    this.cur = undefined;
    this.lastCtrl = undefined;
  }
  get pos(): [number, number] {
    return [this.x, this.y];
  }
  ellipse(cx: number, cy: number, rx: number, ry: number) {
    const n = Math.max(24, Math.min(720, Math.ceil(Math.PI * (rx + ry) * scaleOf(this.m) / 3)));
    const pts: Pt[] = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      pts.push(this.dev(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry));
    }
    this.out.push({ pts, closed: true });
  }
}

function pathData(d: string, b: PathBuilder) {
  const tokens = d.match(/[a-z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? [];
  let i = 0;
  let cmd = "";
  const n = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/[a-z]/i.test(tokens[i]!)) cmd = tokens[i++]!;
    else if (!cmd) break;
    const rel = cmd === cmd.toLowerCase();
    const [px, py] = b.pos;
    const ox = rel ? px : 0, oy = rel ? py : 0;
    switch (cmd.toUpperCase()) {
      case "M":
        b.move(n() + ox, n() + oy);
        cmd = rel ? "l" : "L";
        break;
      case "L":
        b.line(n() + ox, n() + oy);
        break;
      case "H":
        b.line(n() + ox, py);
        break;
      case "V":
        b.line(px, n() + oy);
        break;
      case "Q": {
        const cx = n() + ox, cy = n() + oy;
        b.quad(cx, cy, n() + ox, n() + oy);
        break;
      }
      case "T": {
        const [cx, cy] = b.reflected("q");
        b.quad(cx, cy, n() + ox, n() + oy);
        break;
      }
      case "C": {
        const a = n() + ox, bb = n() + oy, c = n() + ox, dd = n() + oy;
        b.cubic(a, bb, c, dd, n() + ox, n() + oy);
        break;
      }
      case "S": {
        const [a, bb] = b.reflected("c");
        const c = n() + ox, dd = n() + oy;
        b.cubic(a, bb, c, dd, n() + ox, n() + oy);
        break;
      }
      case "Z":
        b.close();
        break;
      default:
        // Arcs and anything else are not drawn; skip to the next command.
        while (i < tokens.length && !/[a-z]/i.test(tokens[i]!)) i++;
    }
  }
}

const signedArea = (p: Pt[]) => {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[i]!, r = p[(i + 1) % p.length]!;
    a += q[0] * r[1] - r[0] * q[1];
  }
  return a;
};
const positive = (p: Pt[]) => (signedArea(p) < 0 ? p.reverse() : p);

function disc(x: number, y: number, r: number): Pt[] {
  const n = Math.max(8, Math.min(64, Math.ceil(r * 2)));
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) out.push([x + Math.cos((i / n) * Math.PI * 2) * r, y + Math.sin((i / n) * Math.PI * 2) * r]);
  return out;
}

/** Split a polyline into dashes by device length. */
function dashes(pts: Pt[], pattern: number[]): Pt[][] {
  if (!pattern.length || pattern.every((d) => d <= 0)) return [pts];
  const pat = pattern.length % 2 ? [...pattern, ...pattern] : pattern;
  const out: Pt[][] = [];
  let k = 0, left = pat[0]!, on = true;
  let cur: Pt[] = [pts[0]!];
  for (let i = 1; i < pts.length; i++) {
    let [ax, ay] = pts[i - 1]!;
    const [bx, by] = pts[i]!;
    let seg = Math.hypot(bx - ax, by - ay);
    while (seg > left) {
      const t = left / seg;
      ax += (bx - ax) * t;
      ay += (by - ay) * t;
      seg -= left;
      if (on) {
        cur.push([ax, ay]);
        out.push(cur);
      }
      on = !on;
      cur = [[ax, ay]];
      k = (k + 1) % pat.length;
      left = pat[k]!;
    }
    left -= seg;
    cur.push([bx, by]);
  }
  if (on && cur.length > 1) out.push(cur);
  return out;
}

/** The outline of a stroke as positive polygons: a band per segment and a round join at each corner. */
function strokePolys(flat: Flat, width: number, dash: number[]): Pt[][] {
  const r = width / 2;
  const polys: Pt[][] = [];
  for (const sp of flat) {
    const pts = sp.closed && sp.pts.length > 2 ? [...sp.pts, sp.pts[0]!] : sp.pts;
    for (const part of dashes(pts, dash)) {
      for (let i = 1; i < part.length; i++) {
        const [ax, ay] = part[i - 1]!, [bx, by] = part[i]!;
        const len = Math.hypot(bx - ax, by - ay);
        if (len < 1e-6) continue;
        const nx = (-(by - ay) / len) * r, ny = ((bx - ax) / len) * r;
        polys.push(positive([[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]]));
        const interior = i < part.length - 1 || (sp.closed && !dash.length);
        if (interior && r > 0.75) polys.push(positive(disc(bx, by, r)));
      }
    }
  }
  return polys;
}

export class SvgRenderer {
  private defs = new Map<string, Node>();
  constructor(
    private canvas: Canvas,
    private font: Font,
    private images: Images = loadDataImage,
  ) {}

  /** Draw a whole <svg> into the given device rectangle. */
  async drawRoot(svg: Node, x: number, y: number, w: number, h: number, ctx: Ctx) {
    this.collectDefs(svg);
    await this.viewport(svg, x, y, w, h, ctx);
  }

  private collectDefs(n: Node) {
    if (n.attrs.id) this.defs.set(n.attrs.id, n);
    for (const c of n.children) this.collectDefs(c);
  }

  /** An <svg> (root or nested) placed at x, y, w, h in the parent's user space. */
  private async viewport(n: Node, x: number, y: number, w: number, h: number, ctx: Ctx) {
    const a = attrsOf(n);
    const vb = nums(a.viewBox);
    let m = multiply(ctx.m, [1, 0, 0, 1, x, y]);
    if (vb.length === 4 && vb[2]! > 0 && vb[3]! > 0) {
      let sx = w / vb[2]!, sy = h / vb[3]!;
      let tx = 0, ty = 0;
      if ((a.preserveAspectRatio ?? "").trim() !== "none") {
        const s = (a.preserveAspectRatio ?? "").includes("slice") ? Math.max(sx, sy) : Math.min(sx, sy);
        tx = (w - vb[2]! * s) / 2;
        ty = (h - vb[3]! * s) / 2;
        sx = sy = s;
      }
      m = multiply(m, [sx, 0, 0, sy, tx - vb[0]! * sx, ty - vb[1]! * sy]);
    }
    const p0 = apply(ctx.m, x, y), p1 = apply(ctx.m, x + w, y + h);
    const clip: Rect = {
      x0: Math.max(ctx.clip.x0, Math.min(p0[0], p1[0])),
      y0: Math.max(ctx.clip.y0, Math.min(p0[1], p1[1])),
      x1: Math.min(ctx.clip.x1, Math.max(p0[0], p1[0])),
      y1: Math.min(ctx.clip.y1, Math.max(p0[1], p1[1])),
    };
    if (clip.x1 <= clip.x0 || clip.y1 <= clip.y0) return;
    const inner = { ...ctx, m, clip };
    await this.group(n, a, inner);
  }

  private inherit(a: Record<string, string>, ctx: Ctx): Ctx {
    const i = { ...ctx.inh };
    if (a.fill !== undefined) i.fill = a.fill;
    if (a.stroke !== undefined) i.stroke = a.stroke;
    if (a["stroke-width"] !== undefined) i.strokeWidth = num(a["stroke-width"], 1);
    if (a["fill-opacity"] !== undefined) i.fillOpacity = num(a["fill-opacity"], 1);
    if (a["stroke-opacity"] !== undefined) i.strokeOpacity = num(a["stroke-opacity"], 1);
    if (a["stroke-dasharray"] !== undefined) i.dash = a["stroke-dasharray"];
    if (a["font-size"] !== undefined) i.fontSize = num(a["font-size"], 16);
    if (a["text-anchor"] !== undefined) i.anchor = a["text-anchor"];
    let m = ctx.m;
    if (a.transform) m = multiply(m, transformOf(a.transform));
    return { ...ctx, m, inh: i, opacity: ctx.opacity * (a.opacity !== undefined ? num(a.opacity, 1) : 1) };
  }

  private async group(n: Node, a: Record<string, string>, ctx: Ctx) {
    const c = this.inherit(a, ctx);
    for (const child of n.children) await this.element(child, c);
  }

  private async element(n: Node, parent: Ctx) {
    const a = attrsOf(n);
    if (a.display === "none" || a.visibility === "hidden") return;
    switch (n.tag) {
      case "defs":
      case "linearGradient":
      case "radialGradient":
      case "title":
      case "desc":
      case "style":
        return;
      case "g":
        return this.group(n, a, parent);
      case "svg":
        return this.viewport(n, num(a.x), num(a.y), num(a.width, 100), num(a.height, 100), parent);
      case "image":
        return this.image(a, this.inherit(a, parent));
      case "text":
        return this.text(n, a, this.inherit(a, parent));
    }
    const ctx = this.inherit(a, parent);
    const b = new PathBuilder(ctx.m);
    let bbox: [number, number, number, number] | undefined;
    switch (n.tag) {
      case "rect": {
        const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
        if (w <= 0 || h <= 0) return;
        let rx = a.rx !== undefined ? num(a.rx) : a.ry !== undefined ? num(a.ry) : 0;
        let ry = a.ry !== undefined ? num(a.ry) : rx;
        rx = Math.min(rx, w / 2);
        ry = Math.min(ry, h / 2);
        bbox = [x, y, w, h];
        if (rx > 0 && ry > 0) {
          const k = 0.5523;
          b.move(x + rx, y);
          b.line(x + w - rx, y);
          b.cubic(x + w - rx + rx * k, y, x + w, y + ry - ry * k, x + w, y + ry);
          b.line(x + w, y + h - ry);
          b.cubic(x + w, y + h - ry + ry * k, x + w - rx + rx * k, y + h, x + w - rx, y + h);
          b.line(x + rx, y + h);
          b.cubic(x + rx - rx * k, y + h, x, y + h - ry + ry * k, x, y + h - ry);
          b.line(x, y + ry);
          b.cubic(x, y + ry - ry * k, x + rx - rx * k, y, x + rx, y);
        } else {
          b.move(x, y);
          b.line(x + w, y);
          b.line(x + w, y + h);
          b.line(x, y + h);
        }
        b.close();
        break;
      }
      case "circle":
      case "ellipse": {
        const cx = num(a.cx), cy = num(a.cy);
        const rx = n.tag === "circle" ? num(a.r) : num(a.rx);
        const ry = n.tag === "circle" ? num(a.r) : num(a.ry);
        if (rx <= 0 || ry <= 0) return;
        bbox = [cx - rx, cy - ry, rx * 2, ry * 2];
        b.ellipse(cx, cy, rx, ry);
        break;
      }
      case "line":
        b.move(num(a.x1), num(a.y1));
        b.line(num(a.x2), num(a.y2));
        break;
      case "polyline":
      case "polygon": {
        const p = nums(a.points);
        for (let i = 0; i + 1 < p.length; i += 2) (i ? b.line(p[i]!, p[i + 1]!) : b.move(p[i]!, p[i + 1]!));
        if (n.tag === "polygon") b.close();
        break;
      }
      case "path":
        pathData(a.d ?? "", b);
        break;
      default:
        return;
    }
    const flat = b.out.filter((s) => s.pts.length > 1);
    if (!flat.length) return;
    const inh = ctx.inh;
    if (n.tag !== "line") {
      const paint = this.paint(inh.fill, flat, bbox, ctx);
      if (paint) this.canvas.fill(flat.map((s) => s.pts), paint, ctx.opacity * inh.fillOpacity, ctx.clip);
    }
    const sw = inh.strokeWidth * scaleOf(ctx.m);
    const strokePaint = sw > 0 ? this.paint(inh.stroke, flat, bbox, ctx) : undefined;
    if (strokePaint) {
      const dash = nums(inh.dash === "none" ? "" : inh.dash).map((d) => d * scaleOf(ctx.m));
      this.canvas.fill(strokePolys(flat, sw, dash), strokePaint, ctx.opacity * inh.strokeOpacity, ctx.clip);
    }
  }

  private paint(spec: string, flat: Flat, bbox: [number, number, number, number] | undefined, ctx: Ctx): Paint | undefined {
    const ref = /^url\(\s*#([^)\s]+)\s*\)/.exec(spec.trim());
    if (!ref) {
      const c = parseColor(spec);
      return c ? { rgba: c } : undefined;
    }
    const g = this.defs.get(ref[1]!);
    if (!g || g.tag !== "linearGradient") return undefined;
    const stops = this.stops(g);
    if (!stops.length) return undefined;
    const lut = new Float32Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      let j = 0;
      while (j < stops.length - 1 && stops[j + 1]!.offset < t) j++;
      const s0 = stops[j]!, s1 = stops[Math.min(j + 1, stops.length - 1)]!;
      const f = s1.offset > s0.offset ? Math.min(1, Math.max(0, (t - s0.offset) / (s1.offset - s0.offset))) : t >= s1.offset ? 1 : 0;
      for (let k = 0; k < 4; k++) lut[i * 4 + k] = s0.c[k]! + (s1.c[k]! - s0.c[k]!) * f;
    }
    const ga = attrsOf(g);
    const frac = (v: string | undefined, d: number) => (v === undefined ? d : v.endsWith("%") ? parseFloat(v) / 100 : num(v, d));
    const x1 = frac(ga.x1, 0), y1 = frac(ga.y1, 0), x2 = frac(ga.x2, 1), y2 = frac(ga.y2, 0);
    let space: Matrix;
    if (ga.gradientUnits === "userSpaceOnUse") space = ctx.m;
    else {
      let box = bbox;
      if (!box) {
        const inv = invert(ctx.m);
        let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity;
        for (const s of flat)
          for (const p of s.pts) {
            const [u, v] = apply(inv, p[0], p[1]);
            a0 = Math.min(a0, u);
            b0 = Math.min(b0, v);
            a1 = Math.max(a1, u);
            b1 = Math.max(b1, v);
          }
        box = [a0, b0, a1 - a0, b1 - b0];
      }
      space = multiply(ctx.m, [box[2] || 1, 0, 0, box[3] || 1, box[0], box[1]]);
    }
    const inv = invert(space);
    const dx = x2 - x1, dy = y2 - y1;
    const len2 = dx * dx + dy * dy || 1;
    return {
      lut,
      t: (x, y) => {
        const u = inv[0] * x + inv[2] * y + inv[4];
        const v = inv[1] * x + inv[3] * y + inv[5];
        return ((u - x1) * dx + (v - y1) * dy) / len2;
      },
    };
  }

  private stops(g: Node): { offset: number; c: [number, number, number, number] }[] {
    let node = g;
    for (let hops = 0; !node.children.some((c) => c.tag === "stop") && hops < 4; hops++) {
      const href = (node.attrs.href ?? node.attrs["xlink:href"] ?? "").replace(/^#/, "");
      const next = this.defs.get(href);
      if (!next) break;
      node = next;
    }
    let last = 0;
    return node.children
      .filter((c) => c.tag === "stop")
      .map((s) => {
        const a = attrsOf(s);
        const o = a.offset ?? "0";
        last = Math.max(last, Math.min(1, Math.max(0, o.endsWith("%") ? parseFloat(o) / 100 : num(o))));
        const c = parseColor(a["stop-color"] ?? "#000") ?? [0, 0, 0, 0];
        return { offset: last, c: [c[0], c[1], c[2], c[3] * num(a["stop-opacity"], 1)] as [number, number, number, number] };
      });
  }

  private text(n: Node, a: Record<string, string>, ctx: Ctx) {
    const content = (n.text + n.children.map((c) => c.text).join("")).replace(/\s+/g, " ").trim();
    if (!content) return;
    const paint = this.paint(ctx.inh.fill, [], undefined, ctx);
    if (!paint) return;
    const size = ctx.inh.fontSize;
    const k = size / this.font.unitsPerEm;
    const glyphs = [...content].map((ch) => this.font.glyph(this.font.glyphIndex(ch.codePointAt(0)!)));
    const total = glyphs.reduce((s, g) => s + g.advance * k, 0);
    let x = num(a.x) - (ctx.inh.anchor === "end" ? total : ctx.inh.anchor === "middle" ? total / 2 : 0);
    const y = num(a.y);
    const polys: Pt[][] = [];
    for (const g of glyphs) {
      const b = new PathBuilder(ctx.m);
      for (const c of g.contours) {
        if (!c.length) continue;
        const P = (p: { x: number; y: number }): [number, number] => [x + p.x * k, y - p.y * k];
        // Start on an on-curve point, or between two off-curve points.
        let start = c.findIndex((p) => p.on);
        let first: [number, number];
        if (start < 0) {
          const a0 = c[0]!, a1 = c[1] ?? c[0]!;
          first = P({ x: (a0.x + a1.x) / 2, y: (a0.y + a1.y) / 2 });
          start = 0;
        } else first = P(c[start]!);
        b.move(first[0], first[1]);
        let ctrl: [number, number] | undefined;
        for (let i = 1; i <= c.length; i++) {
          const p = c[(start + i) % c.length]!;
          const q = P(p);
          if (p.on) {
            if (ctrl) b.quad(ctrl[0], ctrl[1], q[0], q[1]);
            else b.line(q[0], q[1]);
            ctrl = undefined;
          } else {
            if (ctrl) {
              const mx = (ctrl[0] + q[0]) / 2, my = (ctrl[1] + q[1]) / 2;
              b.quad(ctrl[0], ctrl[1], mx, my);
            }
            ctrl = q;
          }
        }
        if (ctrl) b.quad(ctrl[0], ctrl[1], first[0], first[1]);
        b.close();
      }
      for (const s of b.out) if (s.pts.length > 2) polys.push(s.pts);
      x += g.advance * k;
    }
    if (polys.length) this.canvas.fill(polys, paint, ctx.opacity * ctx.inh.fillOpacity, ctx.clip);
  }

  private async image(a: Record<string, string>, ctx: Ctx) {
    const href = a.href ?? a["xlink:href"];
    if (!href) return;
    const img = await this.images(href);
    if (!img) return;
    const x = num(a.x), y = num(a.y);
    if ("tag" in img) {
      const ia = attrsOf(img);
      const vb = nums(ia.viewBox);
      const iw = num(ia.width, vb[2] ?? 100), ih = num(ia.height, vb[3] ?? 100);
      const node: Node = vb.length === 4 ? img : { ...img, attrs: { ...img.attrs, viewBox: `0 0 ${iw} ${ih}` } };
      if (a.preserveAspectRatio) node.attrs = { ...node.attrs, preserveAspectRatio: a.preserveAspectRatio };
      this.collectDefs(node);
      return this.viewport(node, x, y, num(a.width, iw), num(a.height, ih), ctx);
    }
    const w = num(a.width, img.width), h = num(a.height, img.height);
    let sx = w / img.width, sy = h / img.height, tx = x, ty = y;
    if ((a.preserveAspectRatio ?? "").trim() !== "none") {
      const s = Math.min(sx, sy);
      tx += (w - img.width * s) / 2;
      ty += (h - img.height * s) / 2;
      sx = sy = s;
    }
    this.canvas.drawImage(img, multiply(ctx.m, [sx, 0, 0, sy, tx, ty]), ctx.opacity, ctx.clip);
  }
}

function transformOf(t: string): Matrix {
  let m: Matrix = IDENTITY;
  for (const [, fn, args] of t.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const p = nums(args);
    let n: Matrix = IDENTITY;
    if (fn === "translate") n = [1, 0, 0, 1, p[0] ?? 0, p[1] ?? 0];
    else if (fn === "scale") n = [p[0] ?? 1, 0, 0, p[1] ?? p[0] ?? 1, 0, 0];
    else if (fn === "matrix" && p.length === 6) n = p as Matrix;
    else if (fn === "rotate") {
      const r = ((p[0] ?? 0) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      const [cx, cy] = [p[1] ?? 0, p[2] ?? 0];
      n = multiply(multiply([1, 0, 0, 1, cx, cy], [c, s, -s, c, 0, 0]), [1, 0, 0, 1, -cx, -cy]);
    }
    m = multiply(m, n);
  }
  return m;
}

export const INITIAL: Inherited = { fill: "#000", stroke: "none", strokeWidth: 1, fillOpacity: 1, strokeOpacity: 1, dash: "", fontSize: 16, anchor: "start" };
export type { Ctx };
