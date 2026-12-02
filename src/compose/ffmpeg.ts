// Running ffmpeg and ffprobe. Heavy work runs under `nice` so the dashboard stays responsive (NFR-20);
// progress is read from ffmpeg's own progress output; every run has a time limit.
import { existsSync } from "node:fs";
import { config, log } from "../config";

export class MediaError extends Error {}

export type Probe = { durationSec: number; width?: number; height?: number; hasAudio: boolean; hasVideo: boolean; videoCodec?: string; pixFmt?: string };

const niceAvailable = () => existsSync("/usr/bin/nice") || existsSync("/bin/nice");

/** Run ffmpeg with the given arguments; onProgress gets seconds of output written so far. */
export async function runFfmpeg(args: string[], opts: { timeoutMs?: number; onProgress?: (sec: number) => void; nice?: boolean } = {}) {
  const base = [config.ffmpeg, "-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-progress", "pipe:1", ...args];
  const cmd = opts.nice !== false && niceAvailable() ? ["nice", "-n", "10", ...base] : base;
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  } catch (e) {
    throw new MediaError(`ffmpeg could not be started (${(e as Error).message}). Press Download video tools on the Server tab in Settings.`);
  }
  const timer = setTimeout(() => proc.kill(), opts.timeoutMs ?? 60 * 60_000);
  const readOut = (async () => {
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m && opts.onProgress) opts.onProgress(Number(m[1]) / 1e6);
      }
    }
  })();
  const errText = new Response(proc.stderr as ReadableStream).text();
  const code = await proc.exited;
  clearTimeout(timer);
  await readOut.catch(() => {});
  const err = (await errText).trim();
  if (code !== 0) {
    const tail = err.split("\n").slice(-6).join(" ").slice(0, 600);
    log.info(`ffmpeg failed (${code}): ${tail}`);
    throw new MediaError(code === null || proc.signalCode ? "ffmpeg was stopped: it ran past its time limit." : `ffmpeg could not make the video: ${tail || `exit code ${code}`}`);
  }
}

/** Length, size and streams of a media file. */
export async function ffprobe(path: string): Promise<Probe> {
  let out: string;
  try {
    const proc = Bun.spawn([config.ffprobe, "-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,pix_fmt,duration", "-of", "json", path], { stdout: "pipe", stderr: "pipe" });
    out = await new Response(proc.stdout).text();
    if ((await proc.exited) !== 0) throw new MediaError(`ffprobe could not read ${path.split("/").pop()}: ${(await new Response(proc.stderr).text()).trim().slice(0, 300)}`);
  } catch (e) {
    if (e instanceof MediaError) throw e;
    throw new MediaError(`ffprobe could not be started (${(e as Error).message}). Press Download video tools on the Server tab in Settings.`);
  }
  const j = JSON.parse(out || "{}");
  const streams: any[] = j.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video");
  const dur = Number(j.format?.duration ?? v?.duration ?? 0);
  return {
    durationSec: Number.isFinite(dur) ? dur : 0,
    ...(v ? { width: Number(v.width), height: Number(v.height), videoCodec: String(v.codec_name), pixFmt: String(v.pix_fmt) } : {}),
    hasAudio: streams.some((s) => s.codec_type === "audio"),
    hasVideo: Boolean(v),
  };
}

/** Whether ffmpeg and ffprobe can be run, with their version, for the startup check and Settings. */
export async function checkFfmpeg(): Promise<{ ok: boolean; message: string }> {
  try {
    const p = Bun.spawn([config.ffmpeg, "-version"], { stdout: "pipe", stderr: "pipe" });
    const text = await new Response(p.stdout).text();
    if ((await p.exited) !== 0) throw new Error("ffmpeg -version failed");
    const q = Bun.spawn([config.ffprobe, "-version"], { stdout: "pipe", stderr: "pipe" });
    await new Response(q.stdout).text();
    if ((await q.exited) !== 0) throw new Error("ffprobe -version failed");
    const version = /ffmpeg version (\S+)/.exec(text)?.[1] ?? "unknown";
    const missing = ["libx264", "libvpx-vp9"].filter((c) => !text.includes(`--enable-${c.replace("-vp9", "")}`));
    return { ok: true, message: `ffmpeg ${version} is ready${missing.length ? ` (may lack ${missing.join(", ")})` : ""}.` };
  } catch {
    return { ok: false, message: "Video tools not ready: videos cannot be put together until the app has ffmpeg. Press Download video tools on the Server tab in Settings (the app also downloads them by itself on first start)." };
  }
}
