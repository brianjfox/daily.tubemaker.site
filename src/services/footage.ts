// Stock video and photos for stories, from Pexels and then Pixabay (free keys, saved in Settings).
// Both libraries license their files for reuse without payment; the video's description credits
// them. Searches ask for landscape results; the choice among the results is made elsewhere
// (src/pipeline/footage.ts), from their preview pictures.
import { renameSync, rmSync } from "node:fs";
import { PlainError, TransientError, withRetry } from "../retry";
import { store } from "../store";
import type { FootageCandidate, FootageProvider, FootageService } from "./types";
import { webDownload, webReady, webSearch } from "./webclips";

const NAMES: Record<FootageProvider, string> = { pexels: "Pexels", pixabay: "Pixabay" };
const KEYS = { pexels: "pexelsKey", pixabay: "pixabayKey" } as const;
/** How many results are looked at per search. */
export const FOOTAGE_RESULTS = 6;
/** Clips shorter than this are no use; longer than MAX_CLIP_SECONDS are skipped (large files, and only a few seconds are shown). */
export const MIN_CLIP_SECONDS = 4;
export const MAX_CLIP_SECONDS = 90;
/** The largest video file downloaded. */
export const MAX_VIDEO_BYTES = 120 * 1024 * 1024;
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

async function key(p: FootageProvider) {
  const k = await store.secret(KEYS[p]);
  if (!k) throw new PlainError(`No ${NAMES[p]} key saved. Add the free key in Settings.`, "auth");
  return k;
}

async function ask(p: FootageProvider, url: string, headers: Record<string, string> = {}): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new TransientError(`${NAMES[p]} did not answer`);
  }
  if (res.status === 429) throw new PlainError(`${NAMES[p]} is limiting requests for now (429).`, "limit");
  if (res.status >= 500) throw new TransientError(`${NAMES[p]} answered ${res.status}`);
  if (res.status === 400 && p === "pixabay" && /key/i.test(await res.clone().text())) throw new PlainError("Pixabay refused the key. Check it in Settings.", "auth");
  if (res.status === 401 || res.status === 403) throw new PlainError(`${NAMES[p]} refused the key. Check it in Settings.`, "auth");
  if (!res.ok) throw new PlainError(`${NAMES[p]} rejected the request (${res.status}).`);
  try {
    return await res.json();
  } catch {
    throw new PlainError(`${NAMES[p]} answered with something unreadable.`);
  }
}

const landscape = (w?: number, h?: number) => !w || !h || w >= h;

/** The MP4 nearest full HD (never over it when a smaller one exists), from Pexels' list of files. */
export function pexelsFile(files: any[]): { link: string; width: number; height: number } | undefined {
  const mp4 = (Array.isArray(files) ? files : []).filter((f) => f?.link && String(f.file_type || "").includes("mp4") && Number(f.width) > 0);
  if (!mp4.length) return undefined;
  const fits = mp4.filter((f) => f.width <= 1920).sort((a, b) => b.width - a.width);
  const f = fits[0] ?? mp4.sort((a, b) => a.width - b.width)[0];
  return { link: String(f.link), width: Number(f.width), height: Number(f.height) };
}

/** Pexels' answers as candidates. */
export function parsePexels(kind: "video" | "photo", body: any): FootageCandidate[] {
  const out: FootageCandidate[] = [];
  if (kind === "video") {
    for (const v of Array.isArray(body?.videos) ? body.videos : []) {
      const f = pexelsFile(v?.video_files);
      const seconds = Number(v?.duration);
      if (!f || !landscape(f.width, f.height) || !(seconds >= MIN_CLIP_SECONDS && seconds <= MAX_CLIP_SECONDS)) continue;
      const preview = v?.image || v?.video_pictures?.[0]?.picture;
      out.push({ provider: "pexels", id: String(v.id), kind, url: f.link, ...(preview ? { preview: String(preview) } : {}), pageUrl: String(v.url || "https://www.pexels.com"), credit: String(v?.user?.name || "Pexels"), seconds, width: f.width, height: f.height });
    }
  } else {
    for (const ph of Array.isArray(body?.photos) ? body.photos : []) {
      const url = ph?.src?.large || ph?.src?.landscape || ph?.src?.medium;
      if (!url || !landscape(Number(ph.width), Number(ph.height))) continue;
      out.push({ provider: "pexels", id: String(ph.id), kind, url: String(url), preview: String(ph?.src?.medium || url), pageUrl: String(ph.url || "https://www.pexels.com"), credit: String(ph.photographer || "Pexels"), width: Number(ph.width), height: Number(ph.height) });
    }
  }
  return out.slice(0, FOOTAGE_RESULTS);
}

/** Pixabay's answers as candidates. */
export function parsePixabay(kind: "video" | "photo", body: any): FootageCandidate[] {
  const out: FootageCandidate[] = [];
  for (const h of Array.isArray(body?.hits) ? body.hits : []) {
    if (kind === "video") {
      // Full HD first, then the smaller ones; "large" is 4K and far bigger than needed.
      const f = [h?.videos?.medium, h?.videos?.small, h?.videos?.tiny].find((x) => x?.url);
      const seconds = Number(h?.duration);
      if (!f || !landscape(Number(f.width), Number(f.height)) || !(seconds >= MIN_CLIP_SECONDS && seconds <= MAX_CLIP_SECONDS)) continue;
      out.push({ provider: "pixabay", id: String(h.id), kind, url: String(f.url), ...(f.thumbnail ? { preview: String(f.thumbnail) } : {}), pageUrl: String(h.pageURL || "https://pixabay.com"), credit: String(h.user || "Pixabay"), seconds, width: Number(f.width), height: Number(f.height) });
    } else {
      const url = h?.largeImageURL || h?.webformatURL;
      if (!url || !landscape(Number(h.imageWidth ?? h.webformatWidth), Number(h.imageHeight ?? h.webformatHeight))) continue;
      out.push({ provider: "pixabay", id: String(h.id), kind, url: String(url), preview: String(h.webformatURL || url), pageUrl: String(h.pageURL || "https://pixabay.com"), credit: String(h.user || "Pixabay") });
    }
  }
  return out.slice(0, FOOTAGE_RESULTS);
}

async function searchOne(p: FootageProvider, kind: "video" | "photo", term: string): Promise<FootageCandidate[]> {
  const k = await key(p);
  const q = term.trim().slice(0, 100);
  if (p === "pexels") {
    const params = new URLSearchParams({ query: q, orientation: "landscape", per_page: "15" });
    const url = kind === "video" ? `https://api.pexels.com/v1/videos/search?${params}&size=medium` : `https://api.pexels.com/v1/search?${params}`;
    return parsePexels(kind, await ask(p, url, { Authorization: k }));
  }
  const params = new URLSearchParams({ key: k, q, safesearch: "true", per_page: "15" });
  if (kind === "photo") {
    params.set("image_type", "photo");
    params.set("orientation", "horizontal");
  }
  return parsePixabay(kind, await ask(p, `https://pixabay.com/api/${kind === "video" ? "videos/" : ""}?${params}`));
}

async function fetchFile(what: string, url: string, maxBytes: number, timeoutMs: number): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
  } catch {
    throw new TransientError(`${what} could not be downloaded`);
  }
  if (res.status >= 500 || res.status === 429) throw new TransientError(`${what} could not be downloaded (${res.status})`);
  if (!res.ok) throw new PlainError(`${what} could not be downloaded (${res.status}).`);
  const length = Number(res.headers.get("content-length") || 0);
  if (length > maxBytes) throw new PlainError(`${what} is ${Math.round(length / 1048576)} MB, more than the ${Math.round(maxBytes / 1048576)} MB allowed.`);
  return res;
}

export const realFootage: FootageService = {
  async providers() {
    const out: FootageProvider[] = [];
    for (const p of ["pexels", "pixabay"] as const) if (await store.secret(KEYS[p])) out.push(p);
    return out;
  },
  search: (provider, kind, term) => withRetry(NAMES[provider], () => searchOne(provider, kind, term), 2),
  async download(url, path) {
    const res = await withRetry("The stock video", () => fetchFile("The stock video", url, MAX_VIDEO_BYTES, 90_000), 2);
    const part = `${path}.part`;
    try {
      const written = await Bun.write(part, res);
      if (written > MAX_VIDEO_BYTES) throw new PlainError(`The stock video is more than the ${Math.round(MAX_VIDEO_BYTES / 1048576)} MB allowed.`);
      if (written < 1000) throw new PlainError("The stock video came back empty.");
      renameSync(part, path);
    } catch (e) {
      rmSync(part, { force: true });
      if (e instanceof PlainError) throw e;
      throw new PlainError(`The stock video could not be saved (${(e as Error)?.message ?? e}).`);
    }
  },
  async fetchPhoto(url) {
    const res = await withRetry("The stock photo", () => fetchFile("The stock photo", url, MAX_PHOTO_BYTES, 30_000), 2);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > MAX_PHOTO_BYTES) throw new PlainError("The stock photo is larger than 10 MB.");
    return bytes;
  },
  webReady,
  webSearch,
  webDownload,
  async test(provider) {
    const found = await searchOne(provider, "video", "city skyline");
    return `${NAMES[provider]} accepted the key (the test search found ${found.length} usable video ${found.length === 1 ? "clip" : "clips"}).`;
  },
};
