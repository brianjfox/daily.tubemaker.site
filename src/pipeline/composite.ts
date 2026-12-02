// The composite steps of a run (FR-8 to FR-10, FR-24 to FR-27, FR-54 to FR-60): plan the clips,
// ask HeyGen for one presenter-only clip each (reusing unchanged sign-on and sign-off clips),
// download them, compose each clip on its own over the room, then join them and lay the ticker
// across the whole video. Each step saves as it goes, so a restart or Retry carries on where it was.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clock, log } from "../config";
import { files } from "../files/store";
import { cachedClip, capabilityOf, clipHash, keepClip, saveCapability } from "../heygen/presenter";
import { tryStartComposing } from "../jobs/composeQueue";
import { diskStopReason } from "../ops/disk";
import { tickerQuotes } from "../prices/cache";
import { PlainError, withRetry } from "../retry";
import { services } from "../services";
import type { ShowSnapshot } from "../show-types";
import { store } from "../store";
import { buildTicker, DEFAULT_TICKER_SYMBOLS } from "../ticker/build";
import type { Clip, Picture, Run } from "../types";
import { chooseAngles } from "../video/angles";
import { adviceTagPng, lowerThirdPng, tickerBar, tickerSpeed, tickerStripPng } from "../compose/layers";
import { placeInPixels, PRESENTER, SIZES, usablePresets } from "../compose/layout";
import { media } from "../compose/media";
import { MediaError } from "../compose/ffmpeg";
import type { PresetName } from "../video/presets";
import { spokenText } from "./script";
import { deliveryKey, heygenVoiceSettings, sayAs } from "../heygen/voice";
import type { Delivery } from "../services/types";
import { CUTAWAY_FADE, cutawayWindow, footageFor } from "./footage";

/** The lower third shows from this many seconds into a story for LOWER_THIRD_SECONDS (FR-55). */
export const LOWER_THIRD_FROM = 0.5;
export const LOWER_THIRD_SECONDS = 6;
/** Composing a clip that failed this many times stops the run with a plain message. */
export const MAX_COMPOSE_TRIES = 2;

const touch = (run: Run, what: string) => {
  run.activityAt = clock.now().toISOString();
  run.activity = what;
};

export const clipName = (c: Clip, all: Clip[]) =>
  c.kind === "sign_on" ? "the sign-on" : c.kind === "sign_off" ? "the sign-off" : `story ${all.filter((x) => x.kind === "story").indexOf(c) + 1}`;

/** Plan the clips and their pictures from the script (kept on the run, so Retry makes the same video). */
export async function planComposite(run: Run, sh: ShowSnapshot, mode: "transparent" | "green") {
  const cap = await capabilityOf(sh.avatarId);
  const usable = usablePresets(cap?.validatedPresets);
  const parts = run.parts!;
  const angles = chooseAngles(parts.map((p) => p.storyId), run.date, usable);
  const pictures: Picture[] = [{ key: "room", preset: "wide" }];
  const clips: Clip[] = [{ key: "sign-on", kind: "sign_on", text: spokenText(run.signOn ?? sh.signOn), preset: "wide", picture: "room" }];
  parts.forEach((part, i) => {
    const key = `story-${i + 1}`;
    pictures.push({ key, storyId: part.storyId, preset: angles[i]! });
    clips.push({ key, kind: "story", storyId: part.storyId, text: spokenText(part.text).replace(/\s+/g, " "), headline: part.headline, preset: angles[i]!, picture: key });
  });
  clips.push({ key: "sign-off", kind: "sign_off", text: spokenText(run.signOff ?? sh.signOff), preset: "wide", picture: "room" });
  for (const c of clips) if (c.kind !== "story") c.hash = clipHash({ kind: c.kind, text: c.text, avatarId: sh.avatarId, voiceId: sh.voiceId, engine: sh.engine, mode, delivery: deliveryKey(sh) });
  run.mode = "composite";
  run.presenterMode = mode;
  run.clips = clips;
  run.pictures = pictures;
  run.scenes = [];
  run.lookUsed = "straight-on fallback";
  run.warnings = [];
  if (usable.length === 1 && parts.length >= 3)
    run.warnings.push("Only the wide camera setting was used: the closer camera settings have not been checked for this presenter. Use Check framing on the show's page, then mark the framing as checked.");
}

/**
 * How this run's words are spoken: the show's voice settings and, when the show uses it, the HeyGen
 * workspace's pronunciation glossary. A glossary that cannot be found is said on the episode and the
 * video is made without it, since the show's own pronunciations do not depend on it.
 */
export async function deliveryOf(run: Run, sh: ShowSnapshot): Promise<Delivery> {
  const out: Delivery = {};
  const voiceSettings = heygenVoiceSettings(sh.voice);
  if (voiceSettings) out.voiceSettings = voiceSettings;
  if (sh.heygenGlossary) {
    let why = "";
    try {
      const id = await services().heygen.glossaryId?.();
      if (id) out.brandGlossaryId = id;
      else why = "the HeyGen workspace has no glossary yet (make one in HeyGen, under Brand)";
    } catch (e) {
      why = `HeyGen could not list it (${e instanceof Error ? e.message.replace(/\.$/, "") : "no answer"})`;
    }
    if (why) {
      const warning = `The HeyGen workspace glossary was not used: ${why}. This show's own pronunciations were still applied.`;
      if (!run.warnings?.includes(warning)) run.warnings = [...(run.warnings ?? []), warning];
    }
  }
  return out;
}

/** Ask HeyGen for every clip not yet asked for or saved (FR-8), reusing saved sign-on and sign-off clips (FR-60). */
export async function requestClips(run: Run, sh: ShowSnapshot): Promise<"fallback" | void> {
  const clips = run.clips!;
  const delivery = await deliveryOf(run, sh);
  for (const c of clips) {
    if (c.raw || c.heygenId) continue;
    if (c.hash) {
      const kept = await cachedClip(c.hash);
      if (kept) {
        c.raw = kept.path;
        c.rawSeconds = kept.seconds;
        c.reused = true;
        c.heygenState = "reused";
        touch(run, `Reused the saved ${clipName(c, clips)} clip (words, presenter and voice unchanged)`);
        await store.saveRun(run);
        continue;
      }
    }
    const attempt = run.history.filter((h) => h.status === "rendering").length;
    try {
      c.heygenId = await withRetry("HeyGen", () =>
        services().heygen.createClip({ ...delivery, avatarId: sh.avatarId, voiceId: sh.voiceId, engine: sh.engine, script: sayAs(c.text, sh.pronunciations), title: `${run.title ?? run.id} (${c.key})`, requestKey: `${run.id}-${c.key}-${attempt}`, mode: run.presenterMode! }),
      );
    } catch (e) {
      if (e instanceof PlainError && e.code === "heygen_cutout") return switchMode(run, sh, e.message);
      throw e;
    }
    c.heygenState = "requested";
    c.error = undefined;
    touch(run, `Asked HeyGen for ${clipName(c, clips)} (${clips.filter((x) => x.heygenId || x.raw).length} of ${clips.length})`);
    await store.saveRun(run);
  }
  run.avatarId = sh.avatarId;
  run.voiceId = sh.voiceId;
  await store.saveRun(run);
}

/**
 * HeyGen cannot film this avatar the way asked: see-through falls back to green, and green to
 * HeyGen's own background (the earlier method, no camera moves). The avatar's mode is remembered.
 */
async function switchMode(run: Run, sh: ShowSnapshot, why: string): Promise<"fallback" | void> {
  const next = run.presenterMode === "transparent" ? "green" : "fallback";
  await saveCapability(sh.avatarId, { mode: next, reason: why });
  const note =
    next === "green"
      ? "HeyGen cannot film this presenter see-through, so it is filmed on green and the green is removed by the app."
      : "HeyGen cannot film this presenter see-through or on green, so this episode uses HeyGen's own background picture with no camera moves. Choose a presenter trained with background removal for the full look.";
  log.info(`run ${run.id}: ${note}`);
  if (next === "green") {
    run.presenterMode = "green";
    for (const c of run.clips!) {
      if (c.reused) continue;
      c.heygenId = undefined;
      c.raw = undefined;
      c.hash = c.hash ? clipHash({ kind: c.kind, text: c.text, avatarId: sh.avatarId, voiceId: sh.voiceId, engine: sh.engine, mode: "green", delivery: deliveryKey(sh) }) : undefined;
    }
    run.warnings = [...(run.warnings ?? []), note];
    await store.saveRun(run);
    return;
  }
  run.mode = "fallback";
  run.clips = undefined;
  run.scenes = undefined;
  run.pictures = undefined;
  run.fallbackNote = note;
  await store.saveRun(run);
  return "fallback";
}

/** One look at HeyGen for each clip still rendering; finished clips are downloaded (FR-9). */
export async function waitClips(run: Run): Promise<"later" | void> {
  const clips = run.clips!;
  const dir = files.ensure(files.rawDir(run.id));
  for (const c of clips) {
    if (c.raw || !c.heygenId) continue;
    const v = await withRetry("HeyGen", () => services().heygen.status(c.heygenId!));
    c.heygenState = v.status;
    if (v.status === "failed") {
      const why = v.failure || "no reason given";
      c.heygenId = undefined; // Retry asks for this clip again; the others are kept.
      c.error = `HeyGen could not make this clip: ${why}.`;
      await store.saveRun(run);
      throw new PlainError(`HeyGen could not make ${clipName(c, clips)}'s presenter clip: ${why}. Press Retry to ask for that clip again; the finished clips are kept.`, "render_failed");
    }
    if (v.status === "completed" && v.url) {
      const ext = run.presenterMode === "transparent" ? "webm" : "mp4";
      const path = join(dir, `${c.key}.${ext}`);
      await services().heygen.download(v.url, path);
      const probe = await media().probe(path);
      c.raw = path;
      c.rawSeconds = Math.round(probe.durationSec * 100) / 100;
      c.error = undefined;
      if (c.hash) await keepClip(c.hash, path, c.rawSeconds, run.presenterMode!);
    }
    await store.saveRun(run);
  }
  const done = clips.filter((c) => c.raw).length;
  touch(run, `Rendering presenter: ${done} of ${clips.length} clips done`);
  await store.saveRun(run);
  return done < clips.length ? "later" : undefined;
}

/** When no clip of this episode is composed yet: about this many seconds of work for each second of video (a 1 CPU server at 1080p takes about 5). */
export const COMPOSE_RATE_GUESS = 4;
/** Joining takes about this share of the composing rate. */
export const JOIN_RATE_SHARE = 0.55;

export type ComposeProgress = {
  /** What is being worked on now, in words. */
  now: string;
  /** Seconds the current piece has been worked on. */
  elapsedSec?: number;
  /** About how many seconds are left until the video is composed, when it can be told. */
  leftSec?: number;
  /** Seconds of work for each second of video, measured on this episode's finished clips. */
  rate?: number;
};

/**
 * Where composing stands, for the episode page: the clip or join being worked on, how long it has
 * taken, and about how long is left, worked out from how fast this episode's finished clips went.
 */
export function composeProgress(run: Run, nowMs: number): ComposeProgress | undefined {
  const clips = run.clips;
  if (!clips?.length || run.video) return undefined;
  const done = clips.filter((c) => c.composed && c.composeSeconds && c.rawSeconds);
  const measured = done.length ? done.reduce((s, c) => s + c.composeSeconds!, 0) / done.reduce((s, c) => s + c.rawSeconds!, 0) : undefined;
  const rate = measured ?? COMPOSE_RATE_GUESS;
  const total = clips.reduce((s, c) => s + (c.rawSeconds ?? 0), 0);
  const joinAll = total * rate * JOIN_RATE_SHARE;
  const round = (n: number) => Math.max(0, Math.round(n));
  if (run.join && !run.join.seconds) {
    const elapsed = (nowMs - new Date(run.join.startedAt).getTime()) / 1000;
    const p = run.join.percent;
    return { now: `Joining the ${clips.length} clips and adding the ticker, ${p}% done`, elapsedSec: round(elapsed), leftSec: round(p >= 5 ? (elapsed * (100 - p)) / p : joinAll - elapsed), ...(measured ? { rate: measured } : {}) };
  }
  const waiting = clips.filter((c) => !c.composed);
  if (!waiting.length) return { now: "All clips are composed; joining them is next", leftSec: round(joinAll), ...(measured ? { rate: measured } : {}) };
  const current = waiting.find((c) => c.composeStartedAt);
  let left = joinAll;
  for (const c of waiting) left += (c.rawSeconds ?? 0) * rate * (c === current ? 1 - (c.composePercent ?? 0) / 100 : 1);
  if (!current) return { now: `${clips.length - waiting.length} of ${clips.length} clips composed`, leftSec: round(left), ...(measured ? { rate: measured } : {}) };
  const name = clipName(current, clips);
  return {
    now: `Composing clip ${clips.indexOf(current) + 1} of ${clips.length} (${name}, ${Math.round(current.rawSeconds ?? 0)} seconds long), ${current.composePercent ?? 0}% done`,
    elapsedSec: round((nowMs - new Date(current.composeStartedAt!).getTime()) / 1000),
    leftSec: round(left),
    ...(measured ? { rate: measured } : {}),
  };
}

/** Output size of the finished video (NFR-14). */
const sizeOf = async () => SIZES[(await store.settings()).videoSize];

/** Write a scene picture to the work folder, as the room for a clip. */
async function plateFor(run: Run, key: string): Promise<string> {
  const pic = run.pictures!.find((p) => p.key === key);
  const img = pic?.imageId ? await store.image(pic.imageId) : undefined;
  if (!pic || !img) {
    if (pic) pic.imageId = undefined; // removed meanwhile: made again
    throw new PlainError("A scene picture was missing and is being made again. Press Retry if the episode stops here.", "picture_missing");
  }
  const path = join(files.ensure(files.workDir(run.id)), `plate-${key}.png`);
  if (!existsSync(path)) writeFileSync(path, img.bytes);
  return path;
}

/** Compose the next clip (one per turn, one video at a time over all runs). */
export async function composeNext(run: Run): Promise<"later" | "again" | void> {
  const clips = run.clips!;
  const c = clips.find((x) => !x.composed || !existsSync(x.composed));
  if (!c) return;
  const stop = diskStopReason();
  if (stop) throw new PlainError(stop, "disk_full");
  const release = tryStartComposing(run.id);
  if (!release) {
    touch(run, "Waiting for another episode to finish composing");
    await store.saveRun(run);
    return "later";
  }
  const n = clips.indexOf(c) + 1;
  const started = Date.now();
  const stock = c.kind === "story" ? footageFor(run, c.storyId, "video") : undefined;
  let withStock = false;
  try {
    const size = await sizeOf();
    const plate = await plateFor(run, c.picture);
    if (!c.raw || !existsSync(c.raw)) {
      c.raw = undefined;
      c.heygenId = undefined;
      throw new PlainError(`${clipName(c, clips)}'s presenter clip is missing from the disk. Press Retry to ask HeyGen for it again.`, "clip_missing");
    }
    const probe = await media().probe(c.raw);
    const dur = probe.durationSec || c.rawSeconds || 1;
    let lowerThird;
    if (c.kind === "story" && c.headline) {
      const lt = await lowerThirdPng(c.headline, size);
      const png = join(files.workDir(run.id), `lower-${c.key}.png`);
      writeFileSync(png, lt.png);
      lowerThird = { png, x: lt.box.x, y: lt.box.y, from: Math.min(LOWER_THIRD_FROM, dur / 4), to: Math.min(LOWER_THIRD_FROM + LOWER_THIRD_SECONDS, Math.max(dur - 0.5, LOWER_THIRD_FROM + 1)) };
    }
    // A stock video clip found for this story fills the picture for the middle part of it; the voice goes on.
    let cutaway;
    if (stock?.file) {
      const there = existsSync(stock.file);
      const when = there ? cutawayWindow(dur, stock.seconds ?? 0) : undefined;
      stock.from = when?.from;
      stock.to = when?.to;
      withStock = Boolean(when);
      if (when) cutaway = { file: stock.file, from: when.from, to: when.to, fade: CUTAWAY_FADE };
      else stock.note = there ? "The story is too short for its video clip, so the clip is not shown." : "The video clip's file was no longer on the disk, so the clip is not shown.";
    }
    const out = join(files.workDir(run.id), `clip-${c.key}.mp4`);
    c.composeAttempts = (c.composeAttempts ?? 0) + 1;
    c.composeStartedAt = new Date().toISOString();
    c.composePercent = 0;
    touch(run, `Composing video: clip ${n} of ${clips.length} (${clipName(c, clips)})`);
    await store.saveRun(run);
    log.info(`run ${run.id}: composing clip ${n} of ${clips.length} (${clipName(c, clips)}, ${dur.toFixed(1)} s long${cutaway ? ", with its video clip" : ""})`);
    const preset = (PRESENTER[c.preset as PresetName] ? c.preset : "wide") as PresetName;
    let lastSave = 0;
    await media().composeClip(
      { key: c.key, out, plate, raw: c.raw, mode: run.presenterMode!, size, place: placeInPixels(PRESENTER[preset], size), durationSec: dur, hasAudio: probe.hasAudio, ...(probe.videoCodec ? { rawCodec: probe.videoCodec } : {}), ...(lowerThird ? { lowerThird } : {}), ...(cutaway ? { cutaway } : {}) },
      (sec) => {
        if (Date.now() - lastSave < 5000) return;
        lastSave = Date.now();
        c.composePercent = Math.min(100, Math.round((sec / dur) * 100));
        touch(run, `Composing video: clip ${n} of ${clips.length}, ${c.composePercent}%`);
        void store.saveRun(run);
      },
    );
    c.composed = out;
    c.composeSeconds = Math.round((Date.now() - started) / 100) / 10;
    c.composeStartedAt = undefined;
    c.composePercent = undefined;
    c.error = undefined;
    touch(run, `Composed clip ${n} of ${clips.length}`);
    await store.saveRun(run);
    log.info(`run ${run.id}: composed clip ${n} of ${clips.length} in ${c.composeSeconds} s (${(c.composeSeconds / dur).toFixed(1)} s of work for each second of video)`);
  } catch (e) {
    c.error = e instanceof Error ? e.message : String(e);
    c.composeStartedAt = undefined;
    c.composePercent = undefined;
    log.info(`run ${run.id}: composing clip ${n} of ${clips.length} failed after ${Math.round((Date.now() - started) / 1000)} s: ${c.error}`);
    if (e instanceof MediaError && withStock && stock) {
      // The stock clip may be what ffmpeg could not read: the story is composed again without it, and that try is not counted.
      Object.assign(stock, { kind: "none", from: undefined, to: undefined, note: "The video clip could not be put into the story, so the story is shown without it." });
      run.warnings = [...(run.warnings ?? []), `${clipName(c, clips).replace(/^s/, "S")}: its video clip could not be put into the video, so it is shown without one.`];
      c.composeAttempts = Math.max(0, (c.composeAttempts ?? 1) - 1);
      await store.saveRun(run);
      return "again";
    }
    await store.saveRun(run);
    if (e instanceof MediaError) {
      if ((c.composeAttempts ?? 0) < MAX_COMPOSE_TRIES) return "again";
      throw new PlainError(`Composing ${clipName(c, clips)} failed: ${e.message} Press Retry to compose that clip again; the other clips are kept.`, "compose");
    }
    throw e;
  } finally {
    release();
  }
  return clips.some((x) => !x.composed) ? "again" : undefined;
}

/**
 * Join the clips into one video and lay the ticker across it in one pass (FR-56, FR-58), then check
 * the real length (FR-10). Returns a problem message when the length is outside 1 to 5 minutes.
 */
export async function joinFinal(run: Run, sh: ShowSnapshot, costPerMinute: number): Promise<"later" | void> {
  const stop = diskStopReason();
  if (stop) throw new PlainError(stop, "disk_full");
  const release = tryStartComposing(run.id);
  if (!release) {
    touch(run, "Waiting for another episode to finish composing");
    await store.saveRun(run);
    return "later";
  }
  try {
    const clips = run.clips!;
    const size = await sizeOf();
    const work = files.ensure(files.workDir(run.id));
    const lengths: number[] = [];
    for (const c of clips) lengths.push((await media().probe(c.composed!)).durationSec);
    const total = lengths.reduce((a, b) => a + b, 0);
    const symbols = sh.tickerSymbols ?? DEFAULT_TICKER_SYMBOLS;
    const { quotes, problems } = symbols.length ? await tickerQuotes(symbols) : { quotes: [], problems: [] };
    if (problems.length) run.warnings = [...(run.warnings ?? []), `Ticker: ${problems.join(" ")}`];
    const items = buildTicker((run.parts ?? []).map((p) => p.headline), quotes);
    let ticker;
    if (items.length) {
      const bar = tickerBar(size);
      const strip = await tickerStripPng(items, size);
      writeFileSync(join(work, "ticker.png"), strip.png);
      let tag;
      if (quotes.length) {
        const t = await adviceTagPng(size);
        writeFileSync(join(work, "advice.png"), t.png);
        tag = { png: join(work, "advice.png"), width: t.width };
      }
      // Hidden during the sign-on and sign-off.
      ticker = { strip: join(work, "ticker.png"), loopWidth: strip.loopWidth, y: bar.y, speed: tickerSpeed(size), from: lengths[0]!, to: total - lengths.at(-1)!, ...(tag ? { tag } : {}) };
    }
    const out = files.finalPath(run.id);
    const joinStarted = Date.now();
    run.join = { startedAt: new Date(joinStarted).toISOString(), percent: 0 };
    touch(run, "Composing video: joining the clips and adding the ticker");
    await store.saveRun(run);
    log.info(`run ${run.id}: joining ${clips.length} clips (${total.toFixed(1)} s of video)${ticker ? " and adding the ticker" : ""}`);
    let lastSave = 0;
    await media().join({ out, clips: clips.map((c) => c.composed!), listFile: join(work, "clips.txt"), size, ...(ticker ? { ticker } : {}) }, (sec) => {
      if (Date.now() - lastSave < 5000) return;
      lastSave = Date.now();
      run.join!.percent = Math.min(100, Math.round((sec / total) * 100));
      touch(run, `Composing video: joining, ${run.join!.percent}%`);
      void store.saveRun(run);
    });
    run.join = { ...run.join, percent: 100, seconds: Math.round((Date.now() - joinStarted) / 100) / 10 };
    log.info(`run ${run.id}: joined in ${run.join.seconds} s`);
    const p = await media().probe(out);
    const madeSeconds = clips.filter((c) => !c.reused).reduce((s, c) => s + (c.rawSeconds ?? 0), 0);
    run.video = {
      url: `/api/episodes/${encodeURIComponent(run.id)}/video`,
      filePath: out,
      durationSec: Math.round(p.durationSec * 10) / 10,
      size: `${p.width ?? size.width}x${p.height ?? size.height}`,
      estimatedCost: Math.round((madeSeconds / 60) * costPerMinute * 100) / 100,
    };
    touch(run, "Video composed");
    await store.saveRun(run);
  } catch (e) {
    run.join = undefined;
    if (e instanceof MediaError) throw new PlainError(`Joining the clips failed: ${e.message} Press Retry to try again; the composed clips are kept.`, "compose");
    throw e;
  } finally {
    release();
  }
}
