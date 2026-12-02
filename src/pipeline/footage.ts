// Stock video and photos for an episode's stories. About footagePercent of the stories (a show
// setting, 60 unless changed) get a stock video clip that fills the picture for the middle part of
// the story while the presenter's voice goes on and the ticker keeps scrolling; when no fitting
// clip is found, a stock photo goes in the story's graphic box instead. Pexels is searched first,
// then Pixabay. The writing service turns each story into a short search phrase and then picks
// among the results from their preview pictures, preferring ones with no words on them.
//
// Nothing here can fail an episode: every problem becomes a note on the story and a warning on
// the episode, and the story is shown the usual way. One search is made per turn and saved, so a
// restart carries on where it was.
import { readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { clock, log } from "../config";
import { files } from "../files/store";
import { media } from "../compose/media";
import { services } from "../services";
import { MIN_CLIP_SECONDS } from "../services/footage";
import type { FootageCandidate, FootageSource, WebClipMode } from "../services/types";
import { DEFAULT_FOOTAGE_PERCENT, type AiChoice, type ShowSnapshot, type WebClips } from "../show-types";
import { store } from "../store";
import type { Footage, Run, StoryPart } from "../types";
import { panel } from "../video/card";
import { dataUri, imageInfo, svgToPng } from "../video/render";

/** The clip starts this far into a story and ends this long before the story does, at the least. */
export const CUTAWAY_LEAD = 4;
export const CUTAWAY_TAIL = 2.5;
/** The longest and shortest time a clip is shown; a story too short for the shortest gets none. */
export const CUTAWAY_MAX = 14;
export const CUTAWAY_MIN = 3;
/** The clip fades in and out over this long. */
export const CUTAWAY_FADE = 0.3;
/** The part cut out of a video found on the web is at most this long: a little more than is ever shown. */
export const WEB_PART_SECONDS = CUTAWAY_MAX + 1;
/** How many frames of a web video are looked at to find its best part. */
export const WEB_FRAMES = 6;

/** Where a clip or photo is from, by name: the library, or the site a web video is on. */
export const sourceName = (f: { provider?: FootageSource; site?: string }) => (f.provider === "web" ? f.site || "the web" : f.provider === "pexels" ? "Pexels" : "Pixabay");
/** A story's headline as a web search: its words without quotation marks and the like, at most 100 characters. */
export const webPhrase = (headline: string) => headline.replace(/[^\p{L}\p{N} '&.-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 100) || "news";
/** The show's choice for web video when it is switched on, else undefined. */
export const webMode = (w?: WebClips): WebClipMode | undefined => (w === "reuse" || w === "any" ? w : undefined);

/** How many of n stories get a clip or photo at a percentage. */
export const footageTarget = (percent: number, stories: number) => Math.min(stories, Math.max(0, Math.round((percent / 100) * stories)));

/** A fixed pseudo-random order of the stories for a day, so a retry tries them in the same order. */
export function footageOrder(storyIds: string[], seed: string): number[] {
  let h = 2166136261;
  for (const ch of `${seed}|${storyIds.join("|")}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const rnd = () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
  const order = storyIds.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

const STOP = new Set("a an the and or but of in on at to for from with by as is are was were be been it its this that these those says said say new will after over into about than more".split(" "));
/** A search phrase from a headline alone, for when the writing service cannot be asked. */
export function fallbackTerm(headline: string): string {
  const words = headline
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));
  return words.slice(0, 2).join(" ") || "technology";
}

/**
 * When the clip shows within a story of this length: after the story has started, ending before it
 * ends, no longer than the clip itself. Undefined when the story is too short for one.
 */
export function cutawayWindow(storySeconds: number, clipSeconds: number): { from: number; to: number } | undefined {
  const from = Math.min(CUTAWAY_LEAD, Math.max(1.5, storySeconds * 0.25));
  const tail = Math.min(CUTAWAY_TAIL, Math.max(1, storySeconds * 0.15));
  const length = Math.min(CUTAWAY_MAX, clipSeconds - 0.2, storySeconds - from - tail);
  if (!(length >= CUTAWAY_MIN)) return undefined;
  return { from: Math.round(from * 100) / 100, to: Math.round((from + length) * 100) / 100 };
}

const storyNumber = (run: Run, f: Footage) => (run.parts ?? []).findIndex((p) => p.storyId === f.storyId) + 1;
const note = (run: Run, text: string) => {
  run.warnings = [...(run.warnings ?? []), text];
};
const touch = (run: Run, what: string) => {
  run.activityAt = clock.now().toISOString();
  run.activity = what;
};
const plain = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\.$/, "");

/**
 * Search the libraries in order and let the writing service pick; the first library with a fitting
 * result wins and the search stops there. With all, every library is searched, so everything found
 * can be shown (the clip options page); the pick is still the one an episode would get.
 */
export async function searchFootage(
  kind: "video" | "photo",
  term: string,
  part: Pick<StoryPart, "headline" | "text">,
  ai?: AiChoice,
  all = false,
  web?: WebClipMode,
  /** What the web is searched for: the story's own headline unless the owner typed a phrase (a stock library's phrase names no one and nothing in the news). */
  webTerm?: string,
): Promise<{ pick?: FootageCandidate; found: FootageCandidate[]; problems: string[] }> {
  const svc = services();
  const problems: string[] = [];
  const found: FootageCandidate[] = [];
  let pick: FootageCandidate | undefined;
  // A show that searches the web for video does so first; the stock libraries follow.
  const sources: FootageSource[] = await svc.footage.providers();
  if (web && kind === "video" && svc.footage.webSearch) {
    const notReady = (await svc.footage.webReady?.()) ?? "";
    if (notReady) problems.push(plain(notReady));
    else sources.unshift("web");
  }
  for (const provider of sources) {
    let got: FootageCandidate[];
    try {
      if (provider === "web") {
        const r = await svc.footage.webSearch!(webTerm || webPhrase(part.headline), web!);
        got = r.list;
        problems.push(...r.notes);
      } else got = await svc.footage.search(provider, kind, term);
    } catch (e) {
      problems.push(plain(e));
      continue;
    }
    found.push(...got);
    if (!got.length || pick) continue;
    const seen = got.filter((c) => c.preview);
    // Without preview pictures, or without the picker, the library's own first result is used.
    if (!seen.length || !svc.writer.pickFootage) pick = got[0]!;
    else {
      try {
        const i = await svc.writer.pickFootage({ headline: part.headline, text: part.text, kind, previews: seen.map((c) => c.preview!), ai });
        if (i !== undefined && seen[i]) pick = seen[i]!;
      } catch (e) {
        problems.push(`the results could not be looked at (${plain(e)})`);
        pick = got[0]!;
      }
    }
    if (pick && !all) break;
  }
  return { pick, found, problems };
}

/**
 * Where the best part of a web video starts: frames are taken at even steps through it and the AI
 * service picks the one that shows the story's subject best. Without an answer, the middle part.
 */
async function bestStart(file: string, total: number, length: number, dir: string, pick: FootageCandidate, ctx?: { part: Pick<StoryPart, "headline" | "text">; term?: string; ai?: AiChoice }): Promise<number> {
  const room = total - length;
  const starts = Array.from({ length: WEB_FRAMES }, (_, i) => (room * i) / (WEB_FRAMES - 1));
  const middle = room / 2;
  const picker = services().writer.pickMoment;
  if (!picker || !ctx) return middle;
  let frames: string[] = [];
  try {
    frames = await media().frames(file, starts.map((s) => s + length / 2), dir);
    const i = await picker({ headline: ctx.part.headline, text: ctx.part.text, term: ctx.term || pick.title || "", frames: frames.map((p) => new Uint8Array(readFileSync(p))), ai: ctx.ai });
    return i !== undefined && starts[i] !== undefined ? starts[i]! : middle;
  } catch (e) {
    log.info(`the best part of a web video could not be chosen (${plain(e)}); its middle is used`);
    return middle;
  } finally {
    for (const p of frames) rmSync(p, { force: true });
  }
}

/**
 * Download a found video as a story's clip and check it; the story keeps what it had when that
 * fails. A video found on the web is downloaded whole, and the part that fits the story best is cut
 * out of it (an upright one is set in a 16:9 frame); a stock library's clip is used as it comes.
 */
export async function takeVideo(run: Run, f: Footage, pick: FootageCandidate, ctx?: { part: Pick<StoryPart, "headline" | "text">; term?: string; ai?: AiChoice }) {
  const dir = files.ensure(files.workDir(run.id));
  const path = join(dir, `footage-${f.key}.mp4`);
  const fresh = `${path}.new.mp4`;
  const whole = `${path}.web.mp4`;
  let cut: { from: number; to: number } | undefined;
  try {
    if (pick.provider === "web") {
      const svc = services().footage;
      if (!svc.webDownload) throw new Error("web video cannot be downloaded here");
      await svc.webDownload(pick.url, whole);
      const src = await media().probe(whole);
      const total = src.durationSec || pick.seconds || 0;
      if (!src.hasVideo) throw new Error("the file is not a video");
      if (total < MIN_CLIP_SECONDS) throw new Error("the clip is too short");
      const length = Math.min(WEB_PART_SECONDS, total);
      const from = total > length + 1 ? await bestStart(whole, total, length, dir, pick, ctx) : 0;
      await media().cut({ file: whole, out: fresh, from, seconds: length, portrait: Boolean(src.width && src.height && src.height > src.width) });
      cut = { from: Math.round(from * 10) / 10, to: Math.round((from + length) * 10) / 10 };
    } else await services().footage.download(pick.url, fresh);
    const probe = await media().probe(fresh);
    const seconds = probe.durationSec || pick.seconds || 0;
    if (!probe.hasVideo) throw new Error("the file is not a video");
    if (seconds < MIN_CLIP_SECONDS) throw new Error("the clip is too short");
    renameSync(fresh, path);
    const had = f.imageId;
    Object.assign(f, { kind: "video", provider: pick.provider, credit: pick.credit, pageUrl: pick.pageUrl, preview: pick.preview, title: pick.title, site: pick.site, cut, file: path, seconds: Math.round(seconds * 100) / 100, imageId: undefined, from: undefined, to: undefined, note: undefined });
    if (had) await store.deleteImage(had).catch(() => {});
  } finally {
    rmSync(fresh, { force: true });
    rmSync(whole, { force: true });
  }
}

/** Fetch a found photo, cut it to the graphic box and make it the story's photo. */
export async function takeStill(f: Footage, pick: FootageCandidate) {
  const imageId = await saveStill(await services().footage.fetchPhoto(pick.url));
  const had = f.imageId;
  Object.assign(f, { kind: "still", provider: pick.provider, credit: pick.credit, pageUrl: pick.pageUrl, preview: pick.preview, title: undefined, site: undefined, cut: undefined, imageId, file: undefined, seconds: undefined, from: undefined, to: undefined, note: undefined });
  if (had) await store.deleteImage(had).catch(() => {});
}

/** Cut a photo to the graphic box's shape and save it as the app's own copy. */
async function saveStill(bytes: Uint8Array): Promise<string> {
  const info = imageInfo(bytes);
  if (!info) throw new Error("the photo is not a PNG or JPG");
  const box = panel();
  const scale = Math.max(box.w / info.width, box.h / info.height);
  const w = box.w / scale;
  const h = box.h / scale;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${box.w}" height="${box.h}" viewBox="${((info.width - w) / 2).toFixed(1)} ${((info.height - h) / 2).toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}" preserveAspectRatio="none">` +
    `<image href="${dataUri(bytes, info.type)}" x="0" y="0" width="${info.width}" height="${info.height}"/></svg>`;
  return store.saveImage("footage", "image/png", await svgToPng(svg, box.w), clock.now().toISOString());
}

/** A story's photo on its panel, as the graphic drawn on the story's scene picture. */
export async function stillOverlay(imageId: string): Promise<string | undefined> {
  const img = await store.image(imageId);
  if (!img) return undefined;
  const p = panel();
  const b = 6;
  return (
    `<rect x="${p.x - b}" y="${p.y - b}" width="${p.w + b * 2}" height="${p.h + b * 2}" rx="14" fill="#0e1a2b" fill-opacity="0.95"/>` +
    `<image href="${dataUri(img.bytes, "png")}" x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}"/>`
  );
}

/** The story's footage, when it has any of the given kind. */
export const footageFor = (run: Run, storyId: string | undefined, kind: "video" | "still") => run.footage?.find((f) => f.storyId === storyId && f.kind === kind);

/**
 * One piece of the search per turn: plan, then a video for each story in turn until enough are
 * found, then photos for stories without a video until the share is reached. Returns "again" while
 * there is more to do.
 */
export async function findFootage(run: Run, sh: ShowSnapshot): Promise<"again" | void> {
  const done = async () => {
    run.footageDone = true;
    await store.saveRun(run);
  };
  try {
    const parts = run.parts ?? [];
    const target = footageTarget(sh.footagePercent ?? 0, parts.length);
    if (!run.footage) {
      run.footage = [];
      // Scene pictures made before this search existed (an episode already under way) are left as they are.
      // A step-by-step episode lists its stories even when the show asks for no clips, so the owner can choose some.
      if ((!target && !run.stepByStep) || run.pictures?.some((p) => p.storyId && p.imageId)) return done();
      const providers = await services().footage.providers();
      // A show that searches the web for video needs no stock library.
      const webOn = Boolean(webMode(sh.webClips)) && !(await services().footage.webReady?.());
      if (!providers.length && !webOn) {
        if (target) note(run, `No story got a video clip: no Pixabay or Pexels key is saved. Add a free Pixabay key in Settings, or set this show's share of stories with a video clip to 0.`);
        return done();
      }
      let terms: string[] = [];
      try {
        terms = (await services().writer.footageTerms?.(parts.map((p) => ({ headline: p.headline, text: p.text })), sh.ai?.footage)) ?? [];
      } catch (e) {
        log.info(`run ${run.id}: search phrases for stock video could not be written (${plain(e)}); using words from the headlines`);
      }
      run.footage = footageOrder(parts.map((p) => p.storyId), `${run.date}|${run.showId ?? ""}`).map((i) => ({
        key: `story-${i + 1}`,
        storyId: parts[i]!.storyId,
        term: terms[i] || fallbackTerm(parts[i]!.headline),
        kind: "none" as const,
      }));
      touch(run, target ? `Looking for video clips for ${target} of ${parts.length} stories` : "This show asks for no video clips; you can choose some yourself");
      await store.saveRun(run);
      return "again";
    }
    const list = run.footage;
    const have = (kind: Footage["kind"]) => list.filter((f) => f.kind === kind).length;
    const partOf = (f: Footage) => parts.find((p) => p.storyId === f.storyId);

    // Videos first, for as many stories as the share asks.
    const next = have("video") < target ? list.find((f) => f.kind === "none" && !f.triedVideo && partOf(f)) : undefined;
    if (next) {
      const n = storyNumber(run, next);
      next.triedVideo = true;
      touch(run, `Looking for a video clip for story ${n} ("${next.term}")`);
      await store.saveRun(run);
      const { pick, problems } = await searchFootage("video", next.term!, partOf(next)!, sh.ai?.footage, false, webMode(sh.webClips));
      if (pick) {
        try {
          await takeVideo(run, next, pick, { part: partOf(next)!, term: next.term, ai: sh.ai?.footage });
          touch(run, `Found a video clip for story ${n}`);
        } catch (e) {
          next.note = `A video clip was found but could not be used (${plain(e)}).`;
          // A web video that could not be fetched (sites often refuse servers): the stock libraries are tried instead.
          if (pick.provider === "web") {
            const again = await searchFootage("video", next.term!, partOf(next)!, sh.ai?.footage);
            if (again.pick) {
              try {
                await takeVideo(run, next, again.pick);
                touch(run, `Found a video clip for story ${n}`);
              } catch (e2) {
                next.note = `A video clip was found but could not be used (${plain(e2)}).`;
              }
            }
          }
        }
      } else next.note = problems.length ? `No video clip: ${problems.join("; ")}.` : `No fitting video clip was found for "${next.term}".`;
      await store.saveRun(run);
      return "again";
    }

    // Then photos, for stories without a video, until the share is reached. A story that is to get a stock chart keeps it.
    const still =
      have("video") + have("still") < target ? list.find((f) => f.kind === "none" && !f.triedStill && partOf(f) && !(partOf(f)!.ticker && sh.charts)) : undefined;
    if (still) {
      const n = storyNumber(run, still);
      still.triedStill = true;
      touch(run, `Looking for a photo for story ${n} ("${still.term}")`);
      await store.saveRun(run);
      const { pick, problems } = await searchFootage("photo", still.term!, partOf(still)!, sh.ai?.footage);
      if (pick) {
        try {
          await takeStill(still, pick);
          touch(run, `Found a photo for story ${n}`);
        } catch (e) {
          still.note = `A photo was found but could not be used (${plain(e)}).`;
        }
      } else if (problems.length) still.note = `No video clip or photo: ${problems.join("; ")}.`;
      else still.note = `No fitting video clip or photo was found for "${still.term}".`;
      await store.saveRun(run);
      return "again";
    }

    const got = have("video") + have("still");
    if (got < target) {
      const why = [...new Set(list.filter((f) => f.kind === "none" && f.note && /could not|refused|limiting|did not answer|rejected/.test(f.note)).map((f) => f.note!))];
      note(run, `${got} of the ${target} stories meant to get a video clip or photo got one.${why.length ? ` ${why[0]}` : " Nothing fitting was found for the others."}`);
    }
    return done();
  } catch (e) {
    // Never the reason an episode stops.
    log.info(`run ${run.id}: looking for stock video stopped (${plain(e)})`);
    note(run, `Looking for video clips stopped early (${plain(e)}); the stories without one are shown the usual way.`);
    return done();
  }
}

/** The lines added to the video's description: where the stock video and photos came from. */
export function footageCredits(run: Run): string {
  const used = (run.footage ?? []).filter((f) => (f.kind === "video" && f.from !== undefined) || f.kind === "still");
  if (!used.length) return "";
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const f of used) {
    const line = `${f.kind === "video" ? "Video" : "Photo"}${f.provider === "web" && f.title ? ` "${f.title}"` : ""} by ${f.credit} on ${sourceName(f)}: ${f.pageUrl}`;
    if (!seen.has(line)) lines.push(line);
    seen.add(line);
  }
  return `Stock video and photos:\n${lines.join("\n")}`;
}
