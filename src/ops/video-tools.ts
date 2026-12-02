// The video tools: ffmpeg and ffprobe, which put the videos together, and the font they write with.
// Nothing is installed on the server: the app downloads prebuilt static copies of ffmpeg 6.0 for this
// machine (linux x64, or arm64) over HTTPS into its data folder, checks each against a pinned SHA-256
// checksum, unpacks it and marks it runnable. It does this by itself on first start and again with
// "Download video tools" on the Server page, which shows the progress. The font is the open-licence
// Roboto Bold the app already carries (Apache 2.0), written out as a TTF file and given to ffmpeg by
// its full path. Order of use: FFMPEG_PATH when set, then the downloaded copies, then the system's.
// A one-second self-test proves the tools really make a video.
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { checkFfmpeg } from "../compose/ffmpeg";
import { BUNDLED_TOOLS, bundledTool, clock, config, log } from "../config";
import { composeAvailable } from "../pipeline/run";
import { store } from "../store";
import { FONT_BASE64 } from "../video/assets/font";
import { getJob, startJob, system, type Job } from "./system";

const BASE = "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.0";
/** The pinned downloads, per processor type: gzip files and the SHA-256 of each, checked before use. */
export const RELEASES: Record<string, { name: "ffmpeg" | "ffprobe"; url: string; sha256: string; size: number }[]> = {
  x64: [
    { name: "ffmpeg", url: `${BASE}/ffmpeg-linux-x64.gz`, sha256: "17c1ae10b52ac499180679fe6ba77e17642390c4eedb0f1e3b0ac045da55128f", size: 28928723 },
    { name: "ffprobe", url: `${BASE}/ffprobe-linux-x64.gz`, sha256: "88ca6818d82a70e87de2bb6166026ad411528c72eda0e4e11ed25d185116ee17", size: 28861806 },
  ],
  arm64: [
    { name: "ffmpeg", url: `${BASE}/ffmpeg-linux-arm64.gz`, sha256: "2b708b2d15041d2a192c1db24c7a8a1d24f645a8242dce1c744ff2392b86ada1", size: 25131803 },
    { name: "ffprobe", url: `${BASE}/ffprobe-linux-arm64.gz`, sha256: "dede9087c8ac8dfe48457f1aa33eab560a1c66c91a6a6a540c3bd6cfc5f9abc4", size: 25072326 },
  ],
};

/** Stand-ins for tests: the release list, the processor type and the check of the tools. */
export const videoToolsControl = {
  check: checkFfmpeg,
  releases: RELEASES as typeof RELEASES,
  arch: () => (process.platform === "linux" ? process.arch : `${process.platform}-${process.arch}`),
  selfTest: realSelfTest as () => Promise<{ ok: boolean; message: string }>,
};

export const toolsDir = () => resolve(config.dataDir, BUNDLED_TOOLS);
export const fontPath = () => resolve(config.dataDir, "tools", "fonts", "Roboto-Bold.ttf");

/** Writes the carried font out as a file (once) and returns its full path. */
export function ensureFont(): string {
  const p = fontPath();
  if (!existsSync(p)) {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, Buffer.from(FONT_BASE64, "base64"));
  }
  return p;
}

export type ToolSource = "custom" | "bundled" | "system" | "none";
export type VideoToolsView = {
  ready: boolean;
  source: ToolSource;
  message: string;
  font: string;
  canDownload: boolean;
  downloaded: boolean;
  arch: string;
  lastTest?: { at: string; ok: boolean; message: string };
  job?: Job;
};

/** Makes episodes use ffmpeg, or fall back, according to the latest check. */
function apply(ff: { ok: boolean; message: string }) {
  composeAvailable.ok = ff.ok;
  composeAvailable.why = ff.ok ? "" : `${ff.message} Until then, episodes use HeyGen's own background picture.`;
}

function source(ok: boolean): ToolSource {
  if (!ok) return "none";
  if (process.env.FFMPEG_PATH) return "custom";
  return bundledTool("ffmpeg") && bundledTool("ffprobe") ? "bundled" : "system";
}

export async function checkVideoTools(): Promise<{ ffmpeg: { ok: boolean; message: string }; source: ToolSource }> {
  if (config.media === "fake") return { ffmpeg: { ok: true, message: "Stand-in for ffmpeg (trial mode)." }, source: "bundled" };
  const ffmpeg = await videoToolsControl.check();
  apply(ffmpeg);
  return { ffmpeg, source: source(ffmpeg.ok) };
}

export async function videoToolsView(): Promise<VideoToolsView> {
  const tools = await checkVideoTools();
  const arch = videoToolsControl.arch();
  let font = "";
  try {
    font = ensureFont();
  } catch {}
  const where = { custom: "the copy named in FFMPEG_PATH", bundled: "the copy the app downloaded into its data folder", system: "the server's own copy", none: "" }[tools.source];
  return {
    ready: tools.ffmpeg.ok,
    source: tools.source,
    message: tools.ffmpeg.ok ? `${tools.ffmpeg.message.replace(/\.$/, "")}, using ${where}.` : tools.ffmpeg.message,
    font,
    canDownload: Boolean(videoToolsControl.releases[arch]),
    downloaded: Boolean(bundledTool("ffmpeg") && bundledTool("ffprobe")),
    arch,
    lastTest: (await store.state()).videoToolsTest,
    job: getJob("video-tools"),
  };
}

const mb = (n: number) => (n / 1_000_000).toFixed(1);

/** Downloads one file, checking its SHA-256 as it comes; reports progress about every 10%. */
async function download(item: { name: string; url: string; sha256: string; size: number }, say: (t: string) => void): Promise<Uint8Array> {
  const res = await system.fetch(item.url, { signal: AbortSignal.timeout(15 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`the download of ${item.name} answered ${res.status}`);
  const total = Number(res.headers.get("content-length")) || item.size;
  const hash = new Bun.CryptoHasher("sha256");
  const parts: Uint8Array[] = [];
  let got = 0;
  let nextReport = 0.1;
  const reader = res.body.getReader();
  say(`Downloading ${item.name} (${mb(total)} MB)…\n`);
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parts.push(value);
    hash.update(value);
    got += value.length;
    if (total && got / total >= nextReport) {
      say(`${item.name}: ${mb(got)} of ${mb(total)} MB (${Math.min(100, Math.floor((got / total) * 100))}%)\n`);
      while (got / total >= nextReport) nextReport += 0.1;
    }
  }
  const digest = hash.digest("hex");
  if (digest !== item.sha256) throw new Error(`the downloaded ${item.name} is not the expected file (its checksum differs), so it was not used`);
  say(`${item.name}: checksum verified.\n`);
  return Buffer.concat(parts);
}

/** Starts the download (or returns the one already running). */
export function downloadVideoTools(): { job?: Job; problem?: string } {
  const arch = videoToolsControl.arch();
  const items = videoToolsControl.releases[arch];
  if (!items) return { problem: `There is no ready-made copy of the video tools for this kind of server (${arch}); only standard 64-bit Linux servers are covered.` };
  const job = startJob("video-tools", async (_job, say) => {
    const dir = toolsDir();
    mkdirSync(dir, { recursive: true });
    for (const item of items) {
      let gz: Uint8Array;
      try {
        gz = await download(item, say);
      } catch (e) {
        return { ok: false, message: `The video tools could not be downloaded: ${plainDownloadProblem((e as Error).message)}` };
      }
      const tmp = resolve(dir, `${item.name}.part`);
      try {
        writeFileSync(tmp, gunzipSync(gz));
        chmodSync(tmp, 0o755);
        renameSync(tmp, resolve(dir, item.name));
      } catch (e) {
        rmSync(tmp, { force: true });
        return { ok: false, message: `The video tools could not be saved in the data folder: ${plainDownloadProblem((e as Error).message)}` };
      }
      say(`${item.name} saved and made runnable.\n`);
    }
    ensureFont();
    const after = await checkVideoTools();
    say(`${after.ffmpeg.message}\nRunning the one-second self-test…\n`);
    const test = await runSelfTest();
    say(`${test.message}\n`);
    return test.ok
      ? { ok: true, message: `Video tools ready: ${after.ffmpeg.message} The self-test made a one-second video. Episodes now put the video together with them; no restart needed.` }
      : { ok: false, message: `The video tools were downloaded, but the self-test failed: ${test.message}` };
  });
  return { job };
}

function plainDownloadProblem(m: string): string {
  if (/ENOSPC|No space left/i.test(m)) return "the server's disk is full.";
  if (/EACCES|permission denied|EROFS/i.test(m)) return "the data folder cannot be written.";
  if (/ENOTFOUND|EAI_AGAIN|ConnectionRefused|ECONNREFUSED|Unable to connect|timed out|timeout/i.test(m)) return `the server could not reach the download site (${m}). Check its internet connection and try again.`;
  return `${m}.`;
}

/** Makes a one-second video with a line of text in the carried font, then reads it back with ffprobe. */
async function realSelfTest(): Promise<{ ok: boolean; message: string }> {
  const dir = resolve(config.dataDir, "tools", "selftest");
  mkdirSync(dir, { recursive: true });
  const out = resolve(dir, "test.mp4");
  rmSync(out, { force: true });
  const font = ensureFont().replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
  const run = async (cmd: string[]) => system.run(cmd, { timeoutMs: 60_000 });
  const made = await run([
    config.ffmpeg, "-hide_banner", "-nostdin", "-y", "-loglevel", "error",
    "-f", "lavfi", "-i", "color=c=0x1f4fd1:s=320x180:r=30:d=1",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
    "-vf", `drawtext=fontfile='${font}':text='Daily AI News':fontcolor=white:fontsize=28:x=16:y=70`,
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", out,
  ]);
  if (made.code !== 0) return { ok: false, message: `ffmpeg could not make the test video (${made.timedOut ? "it took too long" : made.output.trim().split("\n").slice(-2).join(" ").slice(0, 300) || `exit code ${made.code}`}).` };
  const probed = await run([config.ffprobe, "-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", out]);
  if (probed.code !== 0) return { ok: false, message: `ffprobe could not read the test video (${probed.output.trim().slice(0, 300)}).` };
  let j: any = {};
  try {
    j = JSON.parse(probed.output.slice(probed.output.indexOf("{")));
  } catch {}
  const secs = Number(j.format?.duration ?? 0);
  const kinds = (j.streams ?? []).map((s: any) => s.codec_type);
  rmSync(out, { force: true });
  if (!(secs > 0.8 && secs < 1.3) || !kinds.includes("video") || !kinds.includes("audio")) return { ok: false, message: `The test video came out wrong (${secs.toFixed(2)} seconds, ${kinds.join(" and ") || "no"} streams).` };
  return { ok: true, message: `Self-test passed: a ${secs.toFixed(1)}-second video with sound and text in the bundled font was made and read back.` };
}

export async function runSelfTest(): Promise<{ ok: boolean; message: string }> {
  const r = config.media === "fake" ? { ok: true, message: "Self-test passed (trial mode stand-in)." } : await videoToolsControl.selfTest().catch((e) => ({ ok: false, message: (e as Error).message }));
  await store.saveState({ videoToolsTest: { at: clock.now().toISOString(), ...r } });
  return r;
}

/**
 * On start: when no ffmpeg can be run, download the tools once by itself. Not again at the next
 * start when that try failed less than a day ago. VIDEO_TOOLS_AUTO_INSTALL=0 turns this off.
 */
export async function autoInstallVideoTools(): Promise<"present" | "started" | "tried-before" | "skipped" | "unsupported"> {
  if (config.media === "fake") return "skipped";
  try {
    ensureFont();
  } catch {}
  const { ffmpeg } = await checkVideoTools();
  log.info(ffmpeg.ok ? ffmpeg.message : `WARNING: ${ffmpeg.message}`);
  if (ffmpeg.ok) return "present";
  if (process.env.VIDEO_TOOLS_AUTO_INSTALL === "0") return "skipped";
  const last = (await store.state()).videoToolsAuto;
  if (last && !last.ok && clock.now().getTime() - Date.parse(last.at) < 86400_000) return "tried-before";
  const r = downloadVideoTools();
  if (r.problem) {
    log.info(r.problem);
    return "unsupported";
  }
  log.info("ffmpeg is missing: downloading the video tools into the data folder (see Settings, Server tab).");
  await store.saveState({ videoToolsAuto: { at: clock.now().toISOString(), ok: false } });
  void r.job?.done?.then(() => store.saveState({ videoToolsAuto: { at: clock.now().toISOString(), ok: r.job!.status === "ok" } }));
  return "started";
}
