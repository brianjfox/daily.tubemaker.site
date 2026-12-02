// Putting the video together with ffmpeg (FR-54, FR-58): each clip composed on its own (room, keyed
// presenter, story graphic already on the room picture, lower third), then all clips joined and the
// ticker laid across the whole video in one final pass, so it never restarts at a cut (FR-56).
// The stand-in ("fake") version writes small description files instead of video, for tests and for
// trying the dashboard on a computer without ffmpeg.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { config } from "../config";
import { ffprobe, MediaError, runFfmpeg, type Probe } from "./ffmpeg";
import type { Size } from "./layout";

export const FPS = 30;
/** The green HeyGen films the presenter on; the key removes this colour. */
export const KEY_GREEN = "#00B140";
export type KeySettings = { similarity: number; blend: number; despill: number };
/** Chosen from the phase 1 grid (scripts/proof/key-grid.ts); an avatar type can have its own. */
export const DEFAULT_KEY: KeySettings = { similarity: 0.14, blend: 0.08, despill: 0.6 };

export type ClipSpec = {
  key: string;
  out: string;
  /** The room at the clip's camera setting with the story graphic drawn on, as a PNG. */
  plate: string;
  /** HeyGen's presenter clip as downloaded. */
  raw: string;
  mode: "transparent" | "green";
  size: Size;
  /** The presenter's size and top-left corner in output pixels. */
  place: { w: number; h: number; x: number; y: number };
  durationSec: number;
  hasAudio: boolean;
  rawCodec?: string;
  lowerThird?: { png: string; x: number; y: number; from: number; to: number };
  /**
   * A stock video clip that fills the picture from `from` to `to` seconds, fading in and out, while
   * the presenter's sound goes on; the clip's own sound is not used. The lower third stays on top.
   */
  cutaway?: { file: string; from: number; to: number; fade: number };
  keySettings?: KeySettings;
};

export type JoinSpec = {
  out: string;
  clips: string[];
  /** A text file listing the clips for ffmpeg's joiner; written next to the output. */
  listFile: string;
  size: Size;
  ticker?: { strip: string; loopWidth: number; y: number; speed: number; from: number; to: number; tag?: { png: string; width: number } };
};

const hex = (c: string) => `0x${c.replace("#", "")}`;
const even = (n: number) => Math.round(n / 2) * 2;

/** ffmpeg's arguments for one clip. */
export function clipArgs(s: ClipSpec): string[] {
  const D = s.durationSec.toFixed(3);
  const W = s.size.width;
  const H = s.size.height;
  const args = ["-loop", "1", "-framerate", String(FPS), "-t", D, "-i", s.plate];
  // See-through WebM keeps its alpha only through the libvpx decoders.
  if (s.mode === "transparent" && s.rawCodec === "vp9") args.push("-c:v", "libvpx-vp9");
  if (s.mode === "transparent" && s.rawCodec === "vp8") args.push("-c:v", "libvpx");
  args.push("-i", s.raw);
  let next = 2;
  let lowerIn = -1;
  if (s.lowerThird) {
    args.push("-loop", "1", "-framerate", String(FPS), "-t", D, "-i", s.lowerThird.png);
    lowerIn = next++;
  }
  let cutIn = -1;
  if (s.cutaway) {
    args.push("-an", "-t", (s.cutaway.to - s.cutaway.from).toFixed(3), "-i", s.cutaway.file);
    cutIn = next++;
  }
  let audioIn = "1:a";
  if (!s.hasAudio) {
    args.push("-f", "lavfi", "-t", D, "-i", "anullsrc=r=48000:cl=stereo");
    audioIn = `${next++}:a`;
  }
  const k = s.keySettings ?? DEFAULT_KEY;
  const key = s.mode === "green" ? `chromakey=${hex(KEY_GREEN)}:${k.similarity}:${k.blend},despill=type=green:mix=${k.despill}:expand=0,` : "";
  const f: string[] = [
    `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,format=yuv420p[bg]`,
    `[1:v]fps=${FPS},scale=${even(s.place.w)}:${even(s.place.h)},setsar=1,${key}format=yuva420p[p]`,
    `[bg][p]overlay=x=${s.place.x}:y=${s.place.y}:format=yuv420[v0]`,
  ];
  let last = "v0";
  if (s.cutaway) {
    const c = s.cutaway;
    const len = c.to - c.from;
    const fade = Math.min(c.fade, len / 3).toFixed(2);
    // Scaled to fill the frame, faded in and out through its transparency, and moved to its place in time.
    f.push(
      `[${cutIn}:v]fps=${FPS},scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,format=yuva420p,` +
        `fade=t=in:st=0:d=${fade}:alpha=1,fade=t=out:st=${(len - Number(fade)).toFixed(2)}:d=${fade}:alpha=1,setpts=PTS-STARTPTS+${c.from.toFixed(2)}/TB[cut]`,
    );
    f.push(`[${last}][cut]overlay=x=0:y=0:format=yuv420:eof_action=pass:enable='between(t,${c.from.toFixed(2)},${c.to.toFixed(2)})'[vc]`);
    last = "vc";
  }
  if (s.lowerThird) {
    const lt = s.lowerThird;
    f.push(`[${last}][${lowerIn}:v]overlay=x=${lt.x}:y=${lt.y}:enable='between(t,${lt.from.toFixed(2)},${lt.to.toFixed(2)})'[v1]`);
    last = "v1";
  }
  const fadeOut = Math.max(0, s.durationSec - 0.03).toFixed(3);
  f.push(`[${audioIn}]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=0:${D},afade=t=in:st=0:d=0.02,afade=t=out:st=${fadeOut}:d=0.03[a]`);
  return [
    ...args,
    "-filter_complex", f.join(";"),
    "-map", `[${last}]`, "-map", "[a]",
    "-t", D, "-r", String(FPS),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-g", String(FPS * 2),
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-movflags", "+faststart", s.out,
  ];
}

/** ffmpeg's arguments to join the clips and lay the ticker over the whole video in one pass. */
export function joinArgs(s: JoinSpec): string[] {
  const args = ["-f", "concat", "-safe", "0", "-i", s.listFile];
  const f: string[] = [`[0:v]fps=${FPS},setsar=1[base]`];
  let last = "base";
  if (s.ticker) {
    const t = s.ticker;
    const when = `enable='between(t,${t.from.toFixed(2)},${t.to.toFixed(2)})'`;
    args.push("-loop", "1", "-framerate", String(FPS), "-i", t.strip);
    // n is the frame number of the whole video, so the strip moves the same whole pixels every frame, across every cut.
    f.push(`[${last}][1:v]overlay=x='-mod(n*${t.speed},${t.loopWidth})':y=${t.y}:eval=frame:shortest=1:${when}[tk]`);
    last = "tk";
    if (t.tag) {
      args.push("-loop", "1", "-framerate", String(FPS), "-i", t.tag.png);
      f.push(`[${last}][2:v]overlay=x=${s.size.width - t.tag.width}:y=${t.y}:shortest=1:${when}[tg]`);
      last = "tg";
    }
  }
  return [
    ...args,
    "-filter_complex", f.join(";"),
    "-map", `[${last}]`, "-map", "0:a",
    "-r", String(FPS),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-g", String(FPS * 2),
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-movflags", "+faststart", s.out,
  ];
}

/** Cutting a part out of a found video so it can be shown in a story: which part, and whether the video is upright. */
export type CutSpec = { file: string; out: string; from: number; seconds: number; portrait?: boolean };

/**
 * ffmpeg's arguments to cut a part out of a video as a silent MP4 no larger than full HD. An upright
 * video (a "short") is set in the middle of a 16:9 frame over a blurred, enlarged copy of itself,
 * so none of it is cropped away when it fills the picture.
 */
export function cutArgs(s: CutSpec): string[] {
  const head = ["-ss", s.from.toFixed(2), "-t", s.seconds.toFixed(2), "-i", s.file, "-an"];
  const video = s.portrait
    ? ["-filter_complex", "[0:v]split[a][b];[a]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,boxblur=24:4[bg];[b]scale=-2:1080[fg];[bg][fg]overlay=(W-w)/2:0,setsar=1[v]", "-map", "[v]"]
    : ["-vf", "scale='min(1920,iw)':-2,setsar=1"];
  return [...head, ...video, "-r", String(FPS), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", s.out];
}

/** Test switches: clips whose composing fails (by key), to prove one clip is retried alone (FR-59). */
export const mediaFaults = { failClips: new Set<string>(), failOnce: true, delayMs: 0, log: [] as { out: string; start: number; end: number }[] };

function faultFor(key: string) {
  if (!mediaFaults.failClips.has(key)) return;
  if (mediaFaults.failOnce) mediaFaults.failClips.delete(key);
  throw new MediaError(`ffmpeg could not make the video: clip ${key} failed (test switch).`);
}

export interface Media {
  probe(path: string): Promise<Probe>;
  composeClip(spec: ClipSpec, onProgress?: (sec: number) => void): Promise<void>;
  join(spec: JoinSpec, onProgress?: (sec: number) => void): Promise<void>;
  /** A stand-in presenter clip, for the stand-in HeyGen. */
  standInPresenter(path: string, seconds: number, mode: "transparent" | "green", width?: number, height?: number): Promise<void>;
  /** One small JPEG of the video at each of the given times, written into dir; returns their paths in order. */
  frames(file: string, times: number[], dir: string): Promise<string[]>;
  /** Cut a part out of a video (see cutArgs). */
  cut(spec: CutSpec): Promise<void>;
}

const listText = (clips: string[]) => clips.map((c) => `file '${c.replace(/'/g, "'\\''")}'`).join("\n") + "\n";

export const realMedia: Media = {
  probe: ffprobe,
  async composeClip(spec, onProgress) {
    faultFor(spec.key);
    await runFfmpeg(clipArgs(spec), { onProgress, timeoutMs: 30 * 60_000 });
  },
  async join(spec, onProgress) {
    writeFileSync(spec.listFile, listText(spec.clips));
    await runFfmpeg(joinArgs(spec), { onProgress, timeoutMs: 90 * 60_000 });
  },
  async standInPresenter(path, seconds, mode, width, height) {
    await runFfmpeg(standInPresenterArgs(path, seconds, mode, width, height), { nice: false });
  },
  async frames(file, times, dir) {
    const out: string[] = [];
    for (const [i, t] of times.entries()) {
      const p = `${dir}/frame-${i + 1}.jpg`;
      await runFfmpeg(["-ss", t.toFixed(2), "-i", file, "-frames:v", "1", "-vf", "scale=512:-2", "-q:v", "6", p], { nice: false, timeoutMs: 30_000 });
      out.push(p);
    }
    return out;
  },
  async cut(spec) {
    await runFfmpeg(cutArgs(spec), { timeoutMs: 5 * 60_000 });
  },
};

/**
 * A made-up presenter: a body and a head with soft edges, on green or on a see-through background,
 * talking with a steady tone. Small, so tests take seconds.
 */
export function standInPresenterArgs(path: string, seconds: number, mode: "transparent" | "green", w = 640, h = 360): string[] {
  const d = seconds.toFixed(2);
  const bg = mode === "green" ? `color=c=${hex(KEY_GREEN)}:s=${w}x${h}:r=${FPS}:d=${d},format=yuva420p` : `color=c=black:s=${w}x${h}:r=${FPS}:d=${d},format=rgba`;
  // Head inside the expected head zone (src/video/presets.ts HEAD_ZONE), body below it.
  const head = `drawbox=x=${Math.round(w * 0.455)}:y=${Math.round(h * 0.17)}:w=${Math.round(w * 0.09)}:h=${Math.round(h * 0.2)}:color=0xe020e0@1:t=fill`;
  const body = `drawbox=x=${Math.round(w * 0.39)}:y=${Math.round(h * 0.4)}:w=${Math.round(w * 0.22)}:h=${h - Math.round(h * 0.4)}:color=0x2b3a55@1:t=fill`;
  const vf = `${bg},${body},${head}`;
  const audio = ["-f", "lavfi", "-i", `sine=frequency=330:sample_rate=48000:duration=${d}`];
  if (mode === "green")
    return ["-f", "lavfi", "-i", `${vf},gblur=sigma=1.2,format=yuv420p`, ...audio, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path];
  return ["-f", "lavfi", "-i", `${vf},colorkey=0x000000:0.05:0.02,format=yuva420p`, ...audio, "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-auto-alt-ref", "0", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "500k", "-c:a", "libopus", "-shortest", path];
}

// ---------- the stand-in ----------

type FakeFile = { fake: string; durationSec: number; width?: number; height?: number; mode?: string; clips?: number; ticker?: boolean };
const readFake = (path: string): FakeFile | undefined => {
  if (!existsSync(path)) return undefined;
  const text = readFileSync(path, "utf8");
  if (!text.startsWith("{")) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export const fakeMedia: Media = {
  async probe(path) {
    const f = readFake(path);
    if (!f) throw new MediaError(`ffprobe could not read ${path.split("/").pop()}.`);
    return { durationSec: f.durationSec, width: f.width ?? 1920, height: f.height ?? 1080, hasAudio: true, hasVideo: true, videoCodec: f.mode === "transparent" ? "vp9" : "h264" };
  },
  async composeClip(spec, onProgress) {
    const start = Date.now();
    if (mediaFaults.delayMs) await new Promise((r) => setTimeout(r, mediaFaults.delayMs));
    mediaFaults.log.push({ out: spec.out, start, end: Date.now() });
    faultFor(spec.key);
    for (const p of [spec.plate, spec.raw, ...(spec.cutaway ? [spec.cutaway.file] : [])]) if (!existsSync(p)) throw new MediaError(`ffmpeg could not make the video: ${p.split("/").pop()} is missing.`);
    onProgress?.(spec.durationSec);
    writeFileSync(spec.out, JSON.stringify({ fake: "clip", durationSec: spec.durationSec, width: spec.size.width, height: spec.size.height, mode: spec.mode, lowerThird: Boolean(spec.lowerThird), ...(spec.cutaway ? { cutaway: { from: spec.cutaway.from, to: spec.cutaway.to } } : {}) }));
  },
  async join(spec, onProgress) {
    writeFileSync(spec.listFile, listText(spec.clips));
    let total = 0;
    for (const c of spec.clips) {
      const f = readFake(c);
      if (!f) throw new MediaError(`ffmpeg could not join the clips: ${c.split("/").pop()} is missing.`);
      total += f.durationSec;
    }
    onProgress?.(total);
    writeFileSync(spec.out, JSON.stringify({ fake: "final", durationSec: total, width: spec.size.width, height: spec.size.height, clips: spec.clips.length, ticker: Boolean(spec.ticker) }));
  },
  async standInPresenter(path, seconds, mode) {
    writeFileSync(path, JSON.stringify({ fake: "presenter", durationSec: seconds, width: 1920, height: 1080, mode }));
  },
  async frames(file, times, dir) {
    if (!readFake(file)) throw new MediaError(`ffmpeg could not read ${file.split("/").pop()}.`);
    return times.map((t, i) => {
      const p = `${dir}/frame-${i + 1}.jpg`;
      writeFileSync(p, `frame at ${t.toFixed(2)}`);
      return p;
    });
  },
  async cut(spec) {
    if (!readFake(spec.file)) throw new MediaError(`ffmpeg could not read ${spec.file.split("/").pop()}.`);
    writeFileSync(spec.out, JSON.stringify({ fake: "footage", durationSec: spec.seconds, width: 1920, height: 1080, cut: { from: spec.from, seconds: spec.seconds, portrait: Boolean(spec.portrait) } }));
  },
};

export const media = (): Media => (config.media === "fake" ? fakeMedia : realMedia);
