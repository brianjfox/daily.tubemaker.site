// Where the presenter stands in each camera setting, in fractions of the frame (FR-25, FR-27). The
// presenter clip from HeyGen is 16:9 with the person in it; it is scaled by `scale` and placed with
// its top at `top` and its middle at `centerX`. Only these combinations exist; nothing sets raw values.
import { GRAPHIC_BOX, HEAD_ZONE, overlaps, type Box, type PresetName } from "../video/presets";

export type Placement = { scale: number; centerX: number; top: number };

export const PRESENTER: Record<PresetName, Placement> = {
  wide: { scale: 0.8, centerX: 0.64, top: 0.2 },
  medium: { scale: 0.95, centerX: 0.62, top: 0.09 },
  close: { scale: 1.12, centerX: 0.6, top: 0.02 },
};

/** The whole head keeps at least this much of the picture height above it, inside the frame (FR-27). */
export const HEAD_MARGIN_TOP = 0.05;

/** The lower-third headline panel and the ticker bar, as fractions of the frame (FR-55, FR-56). */
export const LOWER_THIRD: Box = { x: 0.03, y: 0.74, w: 0.56, h: 0.13 };
export const TICKER_BAR: Box = { x: 0, y: 0.925, w: 1, h: 0.075 };

export type Size = { width: number; height: number };
export const SIZES: Record<"1080p" | "720p", Size> = { "1080p": { width: 1920, height: 1080 }, "720p": { width: 1280, height: 720 } };

/** The presenter's place in output pixels: the scaled clip's size and its top-left corner (may be off-frame). */
export function placeInPixels(p: Placement, size: Size) {
  const w = Math.round((size.width * p.scale) / 2) * 2;
  const h = Math.round((size.height * p.scale) / 2) * 2;
  const x = Math.round(p.centerX * size.width - w / 2);
  const y = Math.round(p.top * size.height);
  return { w, h, x, y };
}

/** Where the head is in the frame at a placement, given where it sits inside the presenter clip. */
export function headInFrame(p: Placement, head: Box = HEAD_ZONE): Box {
  const left = p.centerX - p.scale / 2;
  return { x: left + head.x * p.scale, y: p.top + head.y * p.scale, w: head.w * p.scale, h: head.h * p.scale };
}

/** Why a placement is not safe for a head position, or undefined when it is. */
export function placementProblem(p: Placement, head: Box = HEAD_ZONE): string | undefined {
  const h = headInFrame(p, head);
  if (h.y < HEAD_MARGIN_TOP) return "the top of the head comes within 5% of the top of the picture";
  if (h.x < 0 || h.x + h.w > 1) return "the head runs off the side of the picture";
  if (overlaps(h, GRAPHIC_BOX)) return "the head overlaps the story graphic";
  if (overlaps(h, LOWER_THIRD)) return "the head overlaps the lower-third headline";
  if (overlaps(h, TICKER_BAR)) return "the head overlaps the ticker";
  if (p.top + p.scale < 1) return "the presenter does not reach the bottom of the picture";
  return undefined;
}

/**
 * The camera settings a show may use with its avatar: the ones the owner checked with Check framing
 * that are also safe for the head position; with none checked, only the widest (FR-27).
 */
export function usablePresets(validated: string[] | undefined, head: Box = HEAD_ZONE): PresetName[] {
  const safe = (Object.keys(PRESENTER) as PresetName[]).filter((n) => !placementProblem(PRESENTER[n], head));
  const checked = safe.filter((n) => validated?.includes(n));
  return checked.length ? (checked.includes("wide") ? checked : ["wide", ...checked]) : ["wide"];
}
