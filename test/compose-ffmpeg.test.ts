// Real ffmpeg runs on tiny made-up clips (a green-screen presenter with soft edges, a see-through
// presenter, the built-in room, a steady tone). They check what can only be seen in real video:
// size and length, green left around the presenter, no head over the graphic or the lower third,
// no black frames or audio jumps at the joins, and a ticker that moves the same whole pixels every
// frame, across every cut. Skipped where ffmpeg is not installed (it is in the server's Docker image).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkFfmpeg, ffprobe, runFfmpeg } from "../src/compose/ffmpeg";
import { headInFrame, placeInPixels, PRESENTER, SIZES } from "../src/compose/layout";
import { adviceTagPng, lowerThirdPng, tickerBar, tickerSpeed, tickerStripPng } from "../src/compose/layers";
import { realMedia, type ClipSpec } from "../src/compose/media";
import { buildTicker } from "../src/ticker/build";
import { cardSvg } from "../src/video/card";
import { scenePng } from "../src/video/pictures";
import type { LoadedBackground } from "../src/video/background";
import { DEFAULT_BACKGROUND_SIZE, DEFAULT_BACKGROUND_SVG } from "../src/video/assets/default-background";
import { GRAPHIC_BOX } from "../src/video/presets";

const have = (await checkFfmpeg()).ok;
const size = SIZES["720p"];
const W = size.width;
const H = size.height;
const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "compose-"));
const bg: LoadedBackground = {
  href: `data:image/svg+xml;base64,${Buffer.from(DEFAULT_BACKGROUND_SVG).toString("base64")}`,
  ...DEFAULT_BACKGROUND_SIZE,
  sourceWidth: 99999,
  sourceHeight: 99999,
  kind: "default",
};

/** One frame as RGB bytes. */
async function frameAt(path: string, t: number): Promise<Uint8Array> {
  const out = join(dir, `f-${Math.random().toString(36).slice(2)}.rgb`);
  await runFfmpeg(["-ss", t.toFixed(3), "-i", path, "-vf", `scale=${W}:${H}`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", out], { nice: false });
  return new Uint8Array(await Bun.file(out).arrayBuffer());
}
/** Frames first..last (by number) of the ticker bar, as gray rows of pixels. */
async function barRows(path: string, first: number, count: number, y: number): Promise<Uint8Array[]> {
  const out = join(dir, `rows-${Math.random().toString(36).slice(2)}.gray`);
  await runFfmpeg(["-i", path, "-vf", `select='between(n,${first},${first + count - 1})',format=gray,crop=${W}:1:0:${y}`, "-vsync", "0", "-f", "rawvideo", "-pix_fmt", "gray", out], { nice: false });
  const all = new Uint8Array(await Bun.file(out).arrayBuffer());
  return Array.from({ length: all.length / W }, (_, i) => all.subarray(i * W, (i + 1) * W));
}
/** The leftward shift (in whole pixels) that best maps row a onto row b. */
function shiftOf(a: Uint8Array, b: Uint8Array, max = 12) {
  let best = 0;
  let bestErr = Infinity;
  for (let s = 0; s <= max; s++) {
    let err = 0;
    for (let x = 200; x < W - 300; x++) err += Math.abs(a[x + s]! - b[x]!);
    if (err < bestErr) {
      bestErr = err;
      best = s;
    }
  }
  return best;
}
const isKeyGreen = (r: number, g: number, b: number) => g > 120 && g > r + 60 && g > b + 40;
const isHead = (r: number, g: number, b: number) => r > 170 && b > 170 && g < 90;
function countIn(rgb: Uint8Array, box: { x: number; y: number; w: number; h: number }, test: (r: number, g: number, b: number) => boolean) {
  let n = 0;
  for (let y = Math.max(0, Math.floor(box.y)); y < Math.min(H, box.y + box.h); y++)
    for (let x = Math.max(0, Math.floor(box.x)); x < Math.min(W, box.x + box.w); x++) {
      const i = (y * W + x) * 3;
      if (test(rgb[i]!, rgb[i + 1]!, rgb[i + 2]!)) n++;
    }
  return n;
}

async function makeClip(key: string, mode: "green" | "transparent", preset: "wide" | "medium" | "close", seconds: number, headline?: string) {
  const raw = join(dir, `${key}-raw.${mode === "green" ? "mp4" : "webm"}`);
  await realMedia.standInPresenter(raw, seconds, mode);
  const probe = await ffprobe(raw);
  const plate = join(dir, `${key}-plate.png`);
  writeFileSync(plate, await scenePng(bg, preset, headline ? cardSvg(headline, "TEST") : ""));
  let lowerThird: ClipSpec["lowerThird"];
  if (headline) {
    const lt = await lowerThirdPng(headline, size);
    const png = join(dir, `${key}-lt.png`);
    writeFileSync(png, lt.png);
    lowerThird = { png, x: lt.box.x, y: lt.box.y, from: 0.3, to: seconds - 0.3 };
  }
  const out = join(dir, `${key}.mp4`);
  await realMedia.composeClip({ key, out, plate, raw, mode, size, place: placeInPixels(PRESENTER[preset], size), durationSec: probe.durationSec, hasAudio: probe.hasAudio, rawCodec: probe.videoCodec, ...(lowerThird ? { lowerThird } : {}) });
  return out;
}

describe.skipIf(!have)("composing with real ffmpeg", () => {
  test("a stock video clip fills the picture for its time, then the presenter is back; the length and the sound are the presenter's", async () => {
    const seconds = 8;
    const raw = join(dir, "cut-raw.mp4");
    await realMedia.standInPresenter(raw, seconds, "green");
    const probe = await ffprobe(raw);
    const plate = join(dir, "cut-plate.png");
    writeFileSync(plate, await scenePng(bg, "wide", cardSvg("Chip maker reports record quarter", "TEST")));
    const lt = await lowerThirdPng("Chip maker reports record quarter", size);
    writeFileSync(join(dir, "cut-lt.png"), lt.png);
    // A made-up stock clip: plain orange, 4:3 (so it must be cut to fill 16:9), longer than needed, with its own loud sound.
    const stock = join(dir, "cut-stock.mp4");
    await runFfmpeg(["-f", "lavfi", "-i", "color=c=0xff8000:s=640x480:r=25:d=6", "-f", "lavfi", "-i", "sine=frequency=1500:duration=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", stock], { nice: false });
    const out = join(dir, "cut.mp4");
    const place = placeInPixels(PRESENTER.wide, size);
    await realMedia.composeClip({
      key: "cut", out, plate, raw, mode: "green", size, place, durationSec: probe.durationSec, hasAudio: probe.hasAudio, rawCodec: probe.videoCodec,
      lowerThird: { png: join(dir, "cut-lt.png"), x: lt.box.x, y: lt.box.y, from: 0.3, to: 7.5 },
      cutaway: { file: stock, from: 3, to: 6, fade: 0.3 },
    });
    const p = await ffprobe(out);
    expect(p.width).toBe(W);
    expect(p.height).toBe(H);
    expect(Math.abs(p.durationSec - seconds)).toBeLessThan(0.15);
    expect(p.hasAudio).toBe(true);
    // The clip's orange, apart from the amber accent on the card and the lower third.
    const isOrange = (r: number, g: number, b: number) => r > 225 && g > 95 && g < 150 && b < 35;
    const whole = { x: 0, y: 0, w: W, h: H };
    const head = headInFrame(PRESENTER.wide);
    const headBox = { x: head.x * W, y: head.y * H, w: head.w * W, h: head.h * H };
    const lowerBox = { x: lt.box.x + 20, y: lt.box.y + 8, w: lt.box.w - 40, h: lt.box.h - 16 };
    // Before the clip: the room and the presenter, no orange.
    const before = await frameAt(out, 1.5);
    expect(countIn(before, whole, isOrange)).toBe(0);
    expect(countIn(before, headBox, isHead)).toBeGreaterThan(100);
    // During it: the clip covers the whole picture, the presenter included, except under the lower third.
    const during = await frameAt(out, 4.5);
    expect(countIn(during, headBox, isHead)).toBe(0);
    expect(countIn(during, whole, isOrange)).toBeGreaterThan(W * H * 0.8);
    expect(countIn(during, lowerBox, isOrange)).toBe(0);
    // Half-way through the fade-in the room still shows through.
    const fading = await frameAt(out, 3.13);
    expect(countIn(fading, whole, isOrange)).toBeLessThan(W * H * 0.5);
    // After it: the presenter again.
    const after = await frameAt(out, 7);
    expect(countIn(after, whole, isOrange)).toBe(0);
    expect(countIn(after, headBox, isHead)).toBeGreaterThan(100);
    // The sound is the presenter's steady 330 Hz tone throughout, not the clip's 1500 Hz.
    const pcm = join(dir, "cut.pcm");
    await runFfmpeg(["-ss", "4", "-t", "1", "-i", out, "-vn", "-ac", "1", "-ar", "48000", "-f", "s16le", pcm], { nice: false });
    const samples = new Int16Array(await Bun.file(pcm).arrayBuffer());
    let crossings = 0;
    for (let i = 1; i < samples.length; i++) if (samples[i - 1]! < 0 !== samples[i]! < 0) crossings++;
    const hz = crossings / 2 / (samples.length / 48000);
    expect(hz).toBeGreaterThan(280);
    expect(hz).toBeLessThan(380);
  }, 120_000);

  test("a green-screen clip: right size and length, green removed around the presenter, head clear of graphic and lower third", async () => {
    const out = await makeClip("green", "green", "close", 2, "Chip maker reports record quarter");
    const p = await ffprobe(out);
    expect(p.width).toBe(W);
    expect(p.height).toBe(H);
    expect(p.hasAudio).toBe(true);
    expect(Math.abs(p.durationSec - 2)).toBeLessThan(0.15);
    const rgb = await frameAt(out, 1);
    const place = placeInPixels(PRESENTER.close, size);
    // Green left anywhere where the presenter clip lies (the room has no key green).
    const left = countIn(rgb, place, isKeyGreen);
    expect(left / (W * H)).toBeLessThan(0.0005);
    // The head is in the picture, and none of it is in the graphic or the lower-third panel.
    expect(countIn(rgb, { x: 0, y: 0, w: W, h: H }, isHead)).toBeGreaterThan(200);
    const g = { x: GRAPHIC_BOX.x * W, y: GRAPHIC_BOX.y * H, w: GRAPHIC_BOX.w * W, h: GRAPHIC_BOX.h * H };
    // Compared with the room picture alone, so warm colours in the room or card do not count.
    const plate = await frameAt(join(dir, "green-plate.png"), 0);
    expect(countIn(rgb, g, isHead)).toBe(countIn(plate, g, isHead));
    const head = headInFrame(PRESENTER.close);
    expect(head.y).toBeGreaterThanOrEqual(0.05);
  }, 60_000);

  test("a see-through clip keeps its transparency: the room shows around the presenter", async () => {
    const out = await makeClip("clear", "transparent", "wide", 1.5);
    const rgb = await frameAt(out, 0.7);
    // Top-left corner of the presenter clip's area is the room, not black.
    const place = placeInPixels(PRESENTER.wide, size);
    const i = ((place.y + 10) * W + (place.x + 10)) * 3;
    expect(rgb[i]! + rgb[i + 1]! + rgb[i + 2]!).toBeGreaterThan(40);
    expect(countIn(rgb, { x: 0, y: 0, w: W, h: H }, isHead)).toBeGreaterThan(100);
  }, 60_000);

  test("joined clips with the ticker: no black frames, steady audio at the joins, ticker moves the same whole pixels every frame across cuts", async () => {
    const clips = [await makeClip("j1", "green", "wide", 1.5), await makeClip("j2", "green", "close", 2, "Second story"), await makeClip("j3", "transparent", "medium", 2, "Third story")];
    const items = buildTicker(["First headline of the day", "Second headline"], [{ symbol: "NVDA", close: 181.2, previous: 179, asOf: "2026-11-26", basis: "previous close" }]);
    const strip = await tickerStripPng(items, size);
    const tag = await adviceTagPng(size);
    writeFileSync(join(dir, "strip.png"), strip.png);
    writeFileSync(join(dir, "tag.png"), tag.png);
    const bar = tickerBar(size);
    const speed = tickerSpeed(size);
    const out = join(dir, "final.mp4");
    await realMedia.join({
      out,
      clips,
      listFile: join(dir, "list.txt"),
      size,
      ticker: { strip: join(dir, "strip.png"), loopWidth: strip.loopWidth, y: bar.y, speed, from: 0, to: 99, tag: { png: join(dir, "tag.png"), width: tag.width } },
    });
    const p = await ffprobe(out);
    expect(Math.abs(p.durationSec - 5.5)).toBeLessThan(0.2);
    expect(p.width).toBe(W);
    // No black frames.
    const proc = Bun.spawn(["ffmpeg", "-hide_banner", "-i", out, "-vf", "blackdetect=d=0.03:pix_th=0.1", "-an", "-f", "null", "-"], { stderr: "pipe" });
    const log = await new Response(proc.stderr).text();
    await proc.exited;
    expect(log).not.toContain("black_start");
    // Ticker: the cut between clip 1 and 2 is at frame 45, between 2 and 3 at frame 105.
    for (const cut of [45, 105]) {
      const rows = await barRows(out, cut - 3, 6, bar.y + Math.round(bar.h / 2));
      const shifts = rows.slice(1).map((r, i) => shiftOf(rows[i]!, r));
      expect(shifts).toEqual(shifts.map(() => speed));
    }
    // Audio: no jump between neighbouring samples anywhere, joins included.
    const pcm = join(dir, "a.raw");
    await runFfmpeg(["-i", out, "-ac", "1", "-f", "f32le", "-ar", "48000", pcm], { nice: false });
    const s = new Float32Array(await Bun.file(pcm).arrayBuffer());
    let jump = 0;
    for (let i = 1; i < s.length; i++) jump = Math.max(jump, Math.abs(s[i]! - s[i - 1]!));
    expect(jump).toBeLessThan(0.05);
  }, 120_000);
});
