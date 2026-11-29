// The story graphics: a headline card, and a stock chart for a listed company's financial story.
// Each is an SVG fragment drawn on a solid panel inside GRAPHIC_BOX (the upper-left quarter), with
// every line of text at least MIN_TEXT_SHARE of the picture height.
import { FRAME, GRAPHIC_BOX, MIN_TEXT_SHARE } from "./presets";

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The panel in picture pixels. */
export const panel = () => ({
  x: Math.round(GRAPHIC_BOX.x * FRAME.width),
  y: Math.round(GRAPHIC_BOX.y * FRAME.height),
  w: Math.round(GRAPHIC_BOX.w * FRAME.width),
  h: Math.round(GRAPHIC_BOX.h * FRAME.height),
});
export const PAD = 34;
export const ACCENT = "#f2a23a";
export const PANEL_FILL = "#0e1a2b";
/** Smallest text size allowed, in picture pixels. */
export const MIN_FONT = Math.ceil(MIN_TEXT_SHARE * FRAME.height);

/** A rough width of bold sans-serif text, erring wide so lines never run past the panel. */
export function textWidth(text: string, size: number) {
  let w = 0;
  for (const ch of text) {
    if (" ".includes(ch)) w += 0.26;
    else if ("il.,:;'|!Ijtf()[]".includes(ch)) w += 0.3;
    else if ("MWmw@%".includes(ch)) w += 0.88;
    else if (/[A-Z]/.test(ch)) w += 0.66;
    else if (/[0-9$]/.test(ch)) w += 0.57;
    else w += 0.56;
  }
  return w * size;
}

/** Break text into lines that fit the width; the last allowed line ends with "..." when cut. */
export function wrap(text: string, size: number, width: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const next = line ? `${line} ${word}` : word;
    if (textWidth(next, size) <= width) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    if (lines.length === maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  const used = lines.join(" ").split(/\s+/).length;
  if (used < words.length && lines.length) {
    let last = lines[lines.length - 1]!;
    while (last && textWidth(`${last}...`, size) > width) last = last.split(" ").slice(0, -1).join(" ");
    lines[lines.length - 1] = `${last || lines[lines.length - 1]!.slice(0, 10)}...`;
  }
  return lines.slice(0, maxLines);
}

export const panelRect = () => {
  const p = panel();
  return (
    `<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="18" fill="${PANEL_FILL}" fill-opacity="0.95"/>` +
    `<rect x="${p.x}" y="${p.y}" width="12" height="${p.h}" rx="6" fill="${ACCENT}"/>`
  );
};

export const textEl = (x: number, y: number, size: number, fill: string, text: string, weight = 700) =>
  `<text x="${x}" y="${y}" font-family="Roboto" font-weight="${weight}" font-size="${size}" fill="${fill}">${esc(text)}</text>`;

/** Every text size used, so a test can check none is under the minimum. */
export const CARD_SIZES = { label: MIN_FONT, headline: 54, smallHeadline: 46 };

/** A headline card: a short label (the outlet) and the story's headline. */
export function cardSvg(headline: string, label: string): string {
  const p = panel();
  const left = p.x + PAD + 10;
  const width = p.w - PAD * 2 - 10;
  let size = CARD_SIZES.headline;
  let lines = wrap(headline, size, width, 4);
  if (lines.some((l) => l.endsWith("..."))) {
    size = CARD_SIZES.smallHeadline;
    lines = wrap(headline, size, width, 5);
  }
  const labelText = wrap(label.toUpperCase(), CARD_SIZES.label, width, 1)[0] ?? "";
  let y = p.y + PAD + CARD_SIZES.label;
  let out = panelRect() + textEl(left, y, CARD_SIZES.label, ACCENT, labelText);
  y += 22;
  for (const l of lines) {
    y += size * 1.12;
    out += textEl(left, Math.round(y), size, "#ffffff", l);
  }
  return out;
}
