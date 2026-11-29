// Turns scene SVGs into PNG pictures with a small renderer written in plain JavaScript (src/video/raster),
// so the Cloudflare worker is one JavaScript module: no WebAssembly, no browser service, no video
// software. The one bundled font is the only font used.
import { Buffer } from "node:buffer";
import { FONT_BASE64 } from "./assets/font";
import { Canvas } from "./raster/canvas";
import { encodePng } from "./raster/png";
import { INITIAL, parseSvg, SvgRenderer } from "./raster/svg";
import { Font } from "./raster/ttf";

let font: Font | undefined;

export const FONT_FAMILY = "Roboto";

/** Draw an SVG to a PNG of the given width; the height keeps the SVG's proportions. */
export async function svgToPng(svg: string, width: number): Promise<Uint8Array> {
  font ??= new Font(new Uint8Array(Buffer.from(FONT_BASE64, "base64")));
  const root = parseSvg(svg);
  const vb = (root.attrs.viewBox ?? "").trim().split(/[\s,]+/).map(Number);
  const w = parseFloat(root.attrs.width ?? "") || vb[2] || width;
  const h = parseFloat(root.attrs.height ?? "") || vb[3] || w;
  const scale = width / w;
  const canvas = new Canvas(Math.round(width), Math.max(1, Math.round(h * scale)));
  const ctx = { m: [scale, 0, 0, scale, 0, 0] as [number, number, number, number, number, number], clip: canvas.full, opacity: 1, inh: INITIAL };
  await new SvgRenderer(canvas, font).drawRoot(root, 0, 0, w, h, ctx);
  return encodePng({ width: canvas.width, height: canvas.height, data: canvas.data });
}

/** The width of a line of text in the bundled font, in pixels at the given size. */
export function measureText(text: string, size: number): number {
  font ??= new Font(new Uint8Array(Buffer.from(FONT_BASE64, "base64")));
  const f = font;
  let units = 0;
  for (const ch of text) units += f.glyph(f.glyphIndex(ch.codePointAt(0)!)).advance;
  return (units * size) / f.unitsPerEm;
}

export type ImageInfo = { type: "png" | "jpeg"; width: number; height: number };

/** The kind and pixel size of a PNG or JPEG, read from its header; undefined for anything else. */
export function imageInfo(bytes: Uint8Array): ImageInfo | undefined {
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { type: "png", width: v.getUint32(16), height: v.getUint32(20) };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = bytes[i + 1]!;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = (bytes[i + 2]! << 8) | bytes[i + 3]!;
      // Start-of-frame markers carry the size; C4, C8 and CC are other tables.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = (bytes[i + 5]! << 8) | bytes[i + 6]!;
        const width = (bytes[i + 7]! << 8) | bytes[i + 8]!;
        return { type: "jpeg", width, height };
      }
      i += 2 + len;
    }
  }
  return undefined;
}

export const dataUri = (bytes: Uint8Array, type: "png" | "jpeg") => `data:image/${type};base64,${Buffer.from(bytes).toString("base64")}`;
