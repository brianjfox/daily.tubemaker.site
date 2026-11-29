// The room behind the presenter: the built-in placeholder until the owner uploads a picture or gives
// a web link in Settings. A given picture is checked (PNG or JPG, at most 10 MB, at least 1280 by 720),
// cut to 16:9 around its middle, and saved once as the app's own 1920 by 1080 copy, so a link that later
// disappears does not matter and each scene picture is quick to make.
import { clock } from "../config";
import { store } from "../store";
import { updateShow } from "../shows/store";
import type { Background } from "../types";
import { DEFAULT_BACKGROUND_SIZE, DEFAULT_BACKGROUND_SVG } from "./assets/default-background";
import { FRAME } from "./presets";
import { dataUri, imageInfo, svgToPng } from "./render";
import { Buffer } from "node:buffer";

export const MAX_BYTES = 10 * 1024 * 1024;
export const MIN_SIZE = { width: 1280, height: 720 };

export class BackgroundError extends Error {}

/** Check a picture and say plainly why it is refused. */
export function checkPicture(bytes: Uint8Array) {
  if (bytes.byteLength > MAX_BYTES) throw new BackgroundError(`The picture is ${(bytes.byteLength / 1048576).toFixed(1)} MB; the most allowed is 10 MB.`);
  const info = imageInfo(bytes);
  if (!info) throw new BackgroundError("That file is not a PNG or JPG picture. Use a PNG or JPG.");
  if (info.width < MIN_SIZE.width || info.height < MIN_SIZE.height)
    throw new BackgroundError(`The picture is ${info.width} by ${info.height} pixels; it must be at least ${MIN_SIZE.width} by ${MIN_SIZE.height}.`);
  return info;
}

/** The middle 16:9 part of a picture of this size. */
export function crop169(width: number, height: number) {
  if (width / height > 16 / 9) {
    const w = Math.round((height * 16) / 9);
    return { x: Math.round((width - w) / 2), y: 0, w, h: height };
  }
  const h = Math.round((width * 9) / 16);
  return { x: 0, y: Math.round((height - h) / 2), w: width, h };
}

/** Save a checked picture as the new background, replacing the owner's previous one. */
export async function saveBackground(bytes: Uint8Array, from: { kind: "upload" | "link"; name?: string; url?: string }, showId?: string): Promise<Background> {
  const info = checkPicture(bytes);
  const c = crop169(info.width, info.height);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${FRAME.width}" height="${FRAME.height}" viewBox="${c.x} ${c.y} ${c.w} ${c.h}" preserveAspectRatio="none">` +
    `<image href="${dataUri(bytes, info.type)}" x="0" y="0" width="${info.width}" height="${info.height}"/></svg>`;
  let png: Uint8Array;
  try {
    png = await svgToPng(svg, FRAME.width);
  } catch {
    throw new BackgroundError("The picture could not be read. Try saving it again as a PNG or JPG.");
  }
  const now = clock.now().toISOString();
  const imageId = await store.saveImage("background", "image/png", png, now);
  const bg: Background = { kind: from.kind, imageId, sourceWidth: c.w, sourceHeight: c.h, savedAt: now, ...(from.url ? { url: from.url } : {}), ...(from.name ? { name: from.name } : {}) };
  await setBackground(bg, showId);
  return bg;
}

/** Fetch a picture from a web link once and keep the app's own copy. */
export async function backgroundFromLink(url: string, showId?: string): Promise<Background> {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new BackgroundError("That is not a web address.");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new BackgroundError("The web link must start with https://.");
  let res: Response;
  try {
    res = await fetch(u, { signal: AbortSignal.timeout(20_000), headers: { "user-agent": "DailyAINewsBot/1.0" } });
  } catch {
    throw new BackgroundError("The picture at that link could not be fetched. Check the link and try again.");
  }
  if (!res.ok) throw new BackgroundError(`The link answered ${res.status}, so no picture could be fetched.`);
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > MAX_BYTES) throw new BackgroundError(`The picture is ${(declared / 1048576).toFixed(1)} MB; the most allowed is 10 MB.`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  return saveBackground(bytes, { kind: "link", url: u.toString() }, showId);
}

/**
 * Make bg the global background, or one show's own. A show's earlier picture is kept, since a run
 * already under way may still be using it.
 */
async function setBackground(bg: Background, showId?: string) {
  if (showId) {
    await updateShow(showId, { background: bg });
    return;
  }
  const s = await store.settings();
  const old = s.background.kind !== "default" ? s.background.imageId : undefined;
  await store.saveSettings({ ...s, background: bg });
  if (old && old !== (bg.kind !== "default" ? bg.imageId : undefined)) await store.deleteImage(old);
}

export async function resetBackground() {
  await setBackground({ kind: "default" });
}

/** A show goes back to the global background from Settings. */
export async function resetShowBackground(showId: string) {
  await updateShow(showId, { background: null });
}

export type LoadedBackground = {
  /** The picture as an address the scene SVG can draw from. */
  href: string;
  width: number;
  height: number;
  /** Size of the original picture's 16:9 part, which sets the zoom limit. */
  sourceWidth: number;
  sourceHeight: number;
  kind: Background["kind"];
};

const defaultHref = () => `data:image/svg+xml;base64,${Buffer.from(DEFAULT_BACKGROUND_SVG).toString("base64")}`;

/** The current background ready to draw; the built-in one when the saved copy is missing. */
export async function loadBackground(bg?: Background): Promise<LoadedBackground> {
  const b = bg ?? (await store.settings()).background;
  if (b.kind !== "default") {
    const img = await store.image(b.imageId);
    if (img) return { href: dataUri(img.bytes, "png"), width: FRAME.width, height: FRAME.height, sourceWidth: b.sourceWidth, sourceHeight: b.sourceHeight, kind: b.kind };
  }
  // The drawn room is sharp at any zoom.
  return { href: defaultHref(), ...DEFAULT_BACKGROUND_SIZE, sourceWidth: 99999, sourceHeight: 99999, kind: "default" };
}
