// One still picture per scene: the room at the scene's camera setting, with the story's graphic
// (stock chart or headline card) on a panel in the upper-left quarter. HeyGen shows it behind the
// presenter. A chart that cannot be made falls back to the card, a card to the room alone (FR-31).
import type { PriceSeries } from "../services/types";
import type { GraphicKind } from "../types";
import { cardSvg } from "./card";
import { chartSvg } from "./chart";
import type { LoadedBackground } from "./background";
import { cropFor, FRAME, HEAD_ZONE, PRESETS, validatePreset, type PresetName } from "./presets";
import { svgToPng } from "./render";

/**
 * Test switches: cards makes card drawing fail, to prove the room-alone fallback (AC-28); cutOff
 * stands in for the host stopping a request part-way through drawing (Cloudflare does this when a
 * request uses more processing time than the plan allows), so nothing after it runs.
 */
export const pictureFaults = { cards: false, cutOff: false };

/** Thrown only by the cutOff test switch: the request ends here, as if the host had stopped it. */
export class HostCutOff extends Error {}

/** The room at a camera setting plus anything drawn on top, as one SVG at video size. */
export function sceneSvg(bg: LoadedBackground, presetName: PresetName, overlay = ""): string {
  const preset = validatePreset(PRESETS[presetName], bg.sourceWidth, bg.sourceHeight);
  const c = cropFor(preset, bg.width, bg.height);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${FRAME.width}" height="${FRAME.height}" viewBox="0 0 ${FRAME.width} ${FRAME.height}">` +
    `<svg x="0" y="0" width="${FRAME.width}" height="${FRAME.height}" viewBox="${c.x.toFixed(1)} ${c.y.toFixed(1)} ${c.w.toFixed(1)} ${c.h.toFixed(1)}" preserveAspectRatio="none">` +
    `<image href="${bg.href}" x="0" y="0" width="${bg.width}" height="${bg.height}" preserveAspectRatio="none"/></svg>` +
    overlay +
    `</svg>`
  );
}

export type GraphicInput = {
  headline: string;
  label: string;
  /** Prices for a chart, when the story qualifies and the price service confirmed the ticker. */
  series?: PriceSeries;
  /** Why a chart was wanted but is not possible, if so. */
  chartProblem?: string;
};

/** Pick and draw the graphic, falling back step by step; says what was drawn and any warning. */
export function graphicFor(g: GraphicInput): { kind: GraphicKind; svg: string; warning?: string } {
  const warnings: string[] = [];
  if (g.chartProblem) warnings.push(g.chartProblem);
  if (g.series) {
    try {
      return { kind: "chart", svg: chartSvg(g.series) };
    } catch {
      warnings.push(`The ${g.series.ticker} chart could not be drawn, so the headline card was used.`);
    }
  }
  try {
    if (pictureFaults.cards) throw new Error("card drawing switched off for a test");
    return { kind: "card", svg: cardSvg(g.headline, g.label), ...(warnings.length ? { warning: warnings.join(" ") } : {}) };
  } catch {
    warnings.push("The headline card could not be made, so the scene shows the background alone.");
    return { kind: "none", svg: "", warning: warnings.join(" ") };
  }
}

export async function scenePng(bg: LoadedBackground, preset: PresetName, overlay = "") {
  return svgToPng(sceneSvg(bg, preset, overlay), FRAME.width);
}

/** An outline of where HeyGen puts a presenter's head, for Check framing. */
export function presenterOutline() {
  const z = HEAD_ZONE;
  const x = z.x * FRAME.width;
  const y = z.y * FRAME.height;
  const w = z.w * FRAME.width;
  const h = z.h * FRAME.height;
  const cx = x + w / 2;
  return (
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="#ffffff" stroke-width="4" stroke-dasharray="18 12"/>` +
    `<ellipse cx="${cx}" cy="${y + h * 0.42}" rx="${w * 0.32}" ry="${h * 0.3}" fill="#ffffff" fill-opacity="0.25" stroke="#ffffff" stroke-width="3"/>` +
    `<path d="M ${cx - w * 1.1} ${FRAME.height} Q ${cx - w * 0.9} ${y + h * 0.95} ${cx} ${y + h * 0.92} Q ${cx + w * 0.9} ${y + h * 0.95} ${cx + w * 1.1} ${FRAME.height} Z" fill="#ffffff" fill-opacity="0.18" stroke="#ffffff" stroke-width="3"/>`
  );
}
