// Reads glyph outlines from a TrueType font (the bundled Roboto), so text can be filled like any shape.

export type Contour = { x: number; y: number; on: boolean }[];
export type Glyph = { advance: number; contours: Contour[] };

export class Font {
  readonly unitsPerEm: number;
  private v: DataView;
  private tables = new Map<string, number>();
  private locaLong: boolean;
  private numHMetrics: number;
  private cmap = new Map<number, number>();
  private cache = new Map<number, Glyph>();

  constructor(private bytes: Uint8Array) {
    this.v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const n = this.v.getUint16(4);
    for (let i = 0; i < n; i++) {
      const r = 12 + i * 16;
      this.tables.set(String.fromCharCode(...bytes.subarray(r, r + 4)), this.v.getUint32(r + 8));
    }
    const head = this.table("head");
    this.unitsPerEm = this.v.getUint16(head + 18);
    this.locaLong = this.v.getInt16(head + 50) === 1;
    this.numHMetrics = this.v.getUint16(this.table("hhea") + 34);
    this.readCmap();
  }

  private table(tag: string) {
    const t = this.tables.get(tag);
    if (t === undefined) throw new Error(`font has no ${tag} table`);
    return t;
  }

  private readCmap() {
    const v = this.v;
    const base = this.table("cmap");
    const count = v.getUint16(base + 2);
    let best = -1;
    let bestFormat = 0;
    for (let i = 0; i < count; i++) {
      const r = base + 4 + i * 8;
      const platform = v.getUint16(r);
      const enc = v.getUint16(r + 2);
      const off = base + v.getUint32(r + 4);
      const format = v.getUint16(off);
      if ((platform === 3 && (enc === 1 || enc === 10)) || platform === 0) {
        if (format === 12 || (format === 4 && bestFormat !== 12)) {
          best = off;
          bestFormat = format;
        }
      }
    }
    if (best < 0) throw new Error("font has no Unicode character map");
    if (bestFormat === 12) {
      const groups = v.getUint32(best + 12);
      for (let g = 0; g < groups; g++) {
        const r = best + 16 + g * 12;
        const start = v.getUint32(r), end = v.getUint32(r + 4), glyph = v.getUint32(r + 8);
        for (let c = start; c <= end && c < 0x30000; c++) this.cmap.set(c, glyph + c - start);
      }
      return;
    }
    const segX2 = v.getUint16(best + 6);
    const ends = best + 14;
    const starts = ends + segX2 + 2;
    const deltas = starts + segX2;
    const ranges = deltas + segX2;
    for (let s = 0; s < segX2; s += 2) {
      const end = v.getUint16(ends + s), start = v.getUint16(starts + s), delta = v.getInt16(deltas + s), range = v.getUint16(ranges + s);
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let g: number;
        if (range === 0) g = (c + delta) & 0xffff;
        else {
          g = v.getUint16(ranges + s + range + (c - start) * 2);
          if (g) g = (g + delta) & 0xffff;
        }
        if (g) this.cmap.set(c, g);
      }
    }
  }

  glyphIndex(codePoint: number) {
    return this.cmap.get(codePoint) ?? 0;
  }

  private advance(gid: number) {
    const hmtx = this.table("hmtx");
    return this.v.getUint16(hmtx + Math.min(gid, this.numHMetrics - 1) * 4);
  }

  glyph(gid: number): Glyph {
    let g = this.cache.get(gid);
    if (!g) {
      g = { advance: this.advance(gid), contours: this.outline(gid, 0) };
      this.cache.set(gid, g);
    }
    return g;
  }

  private outline(gid: number, depth: number): Contour[] {
    const v = this.v;
    const loca = this.table("loca");
    const start = this.locaLong ? v.getUint32(loca + gid * 4) : v.getUint16(loca + gid * 2) * 2;
    const end = this.locaLong ? v.getUint32(loca + gid * 4 + 4) : v.getUint16(loca + gid * 2 + 2) * 2;
    if (end <= start) return [];
    let p = this.table("glyf") + start;
    const nContours = v.getInt16(p);
    p += 10;
    if (nContours < 0) return depth > 8 ? [] : this.composite(p, depth);
    const endPts: number[] = [];
    for (let i = 0; i < nContours; i++) endPts.push(v.getUint16(p + i * 2));
    p += nContours * 2;
    p += 2 + v.getUint16(p);
    const n = nContours ? endPts[nContours - 1]! + 1 : 0;
    const flags: number[] = [];
    while (flags.length < n) {
      const f = v.getUint8(p++);
      flags.push(f);
      if (f & 8) {
        const r = this.v.getUint8(p++);
        for (let i = 0; i < r; i++) flags.push(f);
      }
    }
    const xs: number[] = [];
    const ys: number[] = [];
    let x = 0;
    for (const f of flags) {
      if (f & 2) {
        const d = v.getUint8(p++);
        x += f & 16 ? d : -d;
      } else if (!(f & 16)) {
        x += v.getInt16(p);
        p += 2;
      }
      xs.push(x);
    }
    let y = 0;
    for (const f of flags) {
      if (f & 4) {
        const d = v.getUint8(p++);
        y += f & 32 ? d : -d;
      } else if (!(f & 32)) {
        y += v.getInt16(p);
        p += 2;
      }
      ys.push(y);
    }
    const contours: Contour[] = [];
    let s = 0;
    for (const e of endPts) {
      const c: Contour = [];
      for (let i = s; i <= e; i++) c.push({ x: xs[i]!, y: ys[i]!, on: (flags[i]! & 1) === 1 });
      contours.push(c);
      s = e + 1;
    }
    return contours;
  }

  private composite(p: number, depth: number): Contour[] {
    const v = this.v;
    const out: Contour[] = [];
    for (;;) {
      const flags = v.getUint16(p);
      const gid = v.getUint16(p + 2);
      p += 4;
      let dx: number, dy: number;
      if (flags & 1) {
        dx = v.getInt16(p);
        dy = v.getInt16(p + 2);
        p += 4;
      } else {
        dx = v.getInt8(p);
        dy = v.getInt8(p + 1);
        p += 2;
      }
      let a = 1, b = 0, c = 0, d = 1;
      const f2 = (o: number) => v.getInt16(o) / 16384;
      if (flags & 8) {
        a = d = f2(p);
        p += 2;
      } else if (flags & 0x40) {
        a = f2(p);
        d = f2(p + 2);
        p += 4;
      } else if (flags & 0x80) {
        a = f2(p);
        b = f2(p + 2);
        c = f2(p + 4);
        d = f2(p + 6);
        p += 8;
      }
      // Only offsets given as x and y (flag 2) are used by common fonts; point matching is skipped.
      if (!(flags & 2)) dx = dy = 0;
      for (const contour of this.outline(gid, depth + 1)) out.push(contour.map((pt) => ({ x: a * pt.x + c * pt.y + dx, y: b * pt.x + d * pt.y + dy, on: pt.on })));
      if (!(flags & 0x20)) break;
    }
    return out;
  }
}
