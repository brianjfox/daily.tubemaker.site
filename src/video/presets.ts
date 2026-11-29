/*
 * Camera settings ("presets"). HeyGen's multi-scene ("studio") videos place the presenter themselves:
 * a scene takes an avatar, its words and a background picture, but no presenter size or position
 * (see docs/platform-findings.md, part 2). So a camera change here is the room behind the presenter
 * framed wider or closer, and the presenter is never enlarged or moved, which is why the whole head
 * stays in frame. These are the only allowed combinations; nothing in Settings or the API sets raw
 * values.
 */

export type PresetName = "wide" | "medium" | "close";

export type Preset = {
  name: PresetName;
  label: string;
  /** How far the room is zoomed in (1 = the whole stored background). */
  zoom: number;
  /** Which point of the room stays in the middle when zoomed, as fractions of width and height. */
  focusX: number;
  focusY: number;
};

export const PRESETS: Record<PresetName, Preset> = {
  wide: { name: "wide", label: "Wide", zoom: 1, focusX: 0.5, focusY: 0.5 },
  medium: { name: "medium", label: "Medium", zoom: 1.12, focusX: 0.46, focusY: 0.48 },
  close: { name: "close", label: "Close", zoom: 1.25, focusX: 0.54, focusY: 0.46 },
};
export const PRESET_NAMES = Object.keys(PRESETS) as PresetName[];

/** Scene pictures are made at the video's own size. */
export const FRAME = { width: 1920, height: 1080 };

/** Tested limits: a zoom outside these is refused. */
export const ZOOM_LIMITS = { min: 1, max: 1.25 };
/** How much a background may be enlarged past its real pixels before it looks soft. */
export const UPSCALE_ALLOWED = 1.25;

/** The largest zoom a background of this size takes at video size before it turns blurry. */
export function maxZoom(bgWidth: number, bgHeight: number) {
  const native = Math.min(bgWidth / FRAME.width, bgHeight / FRAME.height);
  return Math.max(1, Math.min(ZOOM_LIMITS.max, native * UPSCALE_ALLOWED));
}

/**
 * Check a preset against the tested limits and the background's real size. Returns the preset to
 * use (its zoom lowered to what the background allows) or throws for anything not allowed.
 */
export function validatePreset(p: Preset, bgWidth: number, bgHeight: number): Preset {
  const known = PRESETS[p.name as PresetName];
  if (!known) throw new Error(`Unknown camera setting "${p.name}".`);
  if (!(p.zoom >= ZOOM_LIMITS.min && p.zoom <= ZOOM_LIMITS.max)) throw new Error(`Zoom ${p.zoom} is outside ${ZOOM_LIMITS.min} to ${ZOOM_LIMITS.max}.`);
  for (const f of [p.focusX, p.focusY]) if (!(f >= 0.3 && f <= 0.7)) throw new Error(`Focus point ${f} is outside the tested range.`);
  return { ...p, zoom: Math.min(p.zoom, maxZoom(bgWidth, bgHeight)) };
}

/** The part of the background shown at a preset, in background pixels, kept inside the image. */
export function cropFor(p: Preset, bgWidth: number, bgHeight: number) {
  const w = bgWidth / p.zoom;
  const h = bgHeight / p.zoom;
  const x = Math.min(Math.max(0, p.focusX * bgWidth - w / 2), bgWidth - w);
  const y = Math.min(Math.max(0, p.focusY * bgHeight - h / 2), bgHeight - h);
  return { x, y, w, h };
}

export type Box = { x: number; y: number; w: number; h: number };

/** Where the graphic panel sits, as fractions of the frame: inside the upper-left quarter. */
export const GRAPHIC_BOX: Box = { x: 0.03, y: 0.05, w: 0.36, h: 0.4 };

/**
 * Where a presenter's head can be in HeyGen's own framing, as fractions of the frame, with a margin.
 * HeyGen keeps a presenter's footage framing and centres it; a standard news-desk avatar's head sits
 * in the middle fifth across and in the top half. Check framing shows the real avatar over this.
 */
export const HEAD_ZONE: Box = { x: 0.41, y: 0.04, w: 0.18, h: 0.42 };

/** Smallest gap between the graphic and the head zone, as a fraction of the frame width. */
export const HEAD_MARGIN = 0.01;

export const overlaps = (a: Box, b: Box, margin = 0) =>
  a.x < b.x + b.w + margin && b.x < a.x + a.w + margin && a.y < b.y + b.h + margin && b.y < a.y + a.h + margin;

/** True when the graphic stays in the upper-left quarter and clear of the presenter's head. */
export function graphicIsSafe(box: Box = GRAPHIC_BOX, head: Box = HEAD_ZONE) {
  const inQuarter = box.x >= 0 && box.y >= 0 && box.x + box.w <= 0.5 && box.y + box.h <= 0.5;
  return inQuarter && !overlaps(box, head, HEAD_MARGIN);
}

/** Text in the graphic is at least this share of the picture's height (readable at video size). */
export const MIN_TEXT_SHARE = 0.04;
