// The pictures laid over the video by ffmpeg: the lower-third headline (FR-55), the ticker strip
// (FR-56) and its "Not investment advice" tag (FR-57). Each is drawn with the app's own renderer and
// bundled font, on a solid panel, so ffmpeg needs no fonts. Text sizes follow NFR-12: at least 4% of
// the picture height for the lower third and 3% for the ticker.
import { esc } from "../video/card";
import { measureText, svgToPng } from "../video/render";
import { NOT_ADVICE, type TickerItem } from "../ticker/build";
import { LOWER_THIRD, TICKER_BAR, type Size } from "./layout";

export const LOWER_THIRD_TEXT_SHARE = 0.045;
export const LOWER_THIRD_MIN_SHARE = 0.04;
export const TICKER_TEXT_SHARE = 0.034;
const PANEL = "#0e1a2b";
const ACCENT = "#f2a23a";

const svgOpen = (w: number, h: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`;
const text = (x: number, y: number, size: number, fill: string, t: string) =>
  `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="Roboto" font-weight="700" font-size="${size}" fill="${fill}">${esc(t)}</text>`;

/** Shorten text to fit a width, ending with "..." when cut. */
export function fitText(t: string, size: number, width: number): string {
  if (measureText(t, size) <= width) return t;
  const words = t.split(/\s+/);
  while (words.length > 1 && measureText(`${words.join(" ")}...`, size) > width) words.pop();
  return `${words.join(" ")}...`;
}

/** The lower third's box in pixels, and its text size. */
export function lowerThirdBox(size: Size) {
  return {
    x: Math.round(LOWER_THIRD.x * size.width),
    y: Math.round(LOWER_THIRD.y * size.height),
    w: Math.round(LOWER_THIRD.w * size.width),
    h: Math.round(LOWER_THIRD.h * size.height),
  };
}

/** The lower-third headline: one line on a solid panel, shrunk to no less than 4% of the height before it is shortened. */
export async function lowerThirdPng(headline: string, size: Size): Promise<{ png: Uint8Array; box: ReturnType<typeof lowerThirdBox>; fontPx: number }> {
  const box = lowerThirdBox(size);
  const pad = Math.round(box.h * 0.22);
  const room = box.w - pad * 2 - 10;
  let fontPx = Math.round(LOWER_THIRD_TEXT_SHARE * size.height);
  const min = Math.ceil(LOWER_THIRD_MIN_SHARE * size.height);
  while (fontPx > min && measureText(headline, fontPx) > room) fontPx--;
  const line = fitText(headline, fontPx, room);
  const svg =
    svgOpen(box.w, box.h) +
    `<rect x="0" y="0" width="${box.w}" height="${box.h}" rx="${Math.round(box.h * 0.12)}" fill="${PANEL}" fill-opacity="0.94"/>` +
    `<rect x="0" y="0" width="${Math.max(6, Math.round(box.h * 0.08))}" height="${box.h}" fill="${ACCENT}"/>` +
    text(pad + 10, box.h / 2 + fontPx * 0.36, fontPx, "#ffffff", line) +
    `</svg>`;
  return { png: await svgToPng(svg, box.w), box, fontPx };
}

/** The ticker bar's place in pixels and its text size. */
export function tickerBar(size: Size) {
  const h = Math.round(TICKER_BAR.h * size.height);
  return { y: size.height - h, h, fontPx: Math.max(Math.ceil(0.03 * size.height), Math.round(TICKER_TEXT_SHARE * size.height)) };
}

/** Whole pixels per frame at 30 frames a second, an even number: the overlay places pictures on even pixels, so an odd step would judder. */
export const tickerSpeed = (_size: Size) => 4;

const COLORS = { headline: "#ffffff", up: "#4ade80", down: "#f87171", flat: "#e5e7eb", note: "#f2c46d" };

/**
 * The ticker strip: the items once round (repeated until at least a frame wide), then the same again,
 * so sliding it left by up to one round's width always fills the bar. Returns the PNG and the width
 * of one round, which the scroll repeats on.
 */
export async function tickerStripPng(items: TickerItem[], size: Size): Promise<{ png: Uint8Array; loopWidth: number; height: number }> {
  const bar = tickerBar(size);
  const gap = Math.round(bar.fontPx * 1.6);
  const one = items.map((i) => ({ i, w: measureText(i.text, bar.fontPx) }));
  let round = one.reduce((s, x) => s + x.w + gap, 0);
  let list = one;
  while (round < size.width) {
    list = [...list, ...one];
    round += one.reduce((s, x) => s + x.w + gap, 0);
  }
  // An even whole number, so each round starts on the same even pixel the overlay places pictures on.
  const loopWidth = Math.ceil(round / 2) * 2;
  const total = loopWidth * 2;
  const baseline = bar.h / 2 + bar.fontPx * 0.36;
  let body = "";
  for (const copy of [0, 1]) {
    let x = copy * loopWidth;
    for (const { i, w } of list) {
      const fill = i.kind === "headline" ? COLORS.headline : i.kind === "note" ? COLORS.note : COLORS[i.change];
      body += text(x + gap / 2, baseline, bar.fontPx, fill, i.text);
      // A small square between items.
      const s = Math.round(bar.fontPx * 0.22);
      body += `<rect x="${(x + w + gap - s / 2).toFixed(1)}" y="${(bar.h / 2 - s / 2).toFixed(1)}" width="${s}" height="${s}" fill="${ACCENT}"/>`;
      x += w + gap;
    }
  }
  const svg = svgOpen(total, bar.h) + `<rect x="0" y="0" width="${total}" height="${bar.h}" fill="${PANEL}"/>` + body + `</svg>`;
  return { png: await svgToPng(svg, total), loopWidth, height: bar.h };
}

/** The fixed "Not investment advice" tag at the right end of the bar, shown whenever prices scroll by. */
export async function adviceTagPng(size: Size): Promise<{ png: Uint8Array; width: number; height: number }> {
  const bar = tickerBar(size);
  const label = NOT_ADVICE.toUpperCase();
  const fontPx = bar.fontPx;
  const w = Math.ceil(measureText(label, fontPx) + fontPx * 1.4);
  const svg = svgOpen(w, bar.h) + `<rect x="0" y="0" width="${w}" height="${bar.h}" fill="${ACCENT}"/>` + text(fontPx * 0.7, bar.h / 2 + fontPx * 0.36, fontPx, "#0e1a2b", label) + `</svg>`;
  return { png: await svgToPng(svg, w), width: w, height: bar.h };
}
