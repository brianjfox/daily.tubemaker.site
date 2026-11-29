// Phase 1, render speed on this server: composes a 5-minute video (ten 30-second clips with the room,
// a keyed presenter, a story graphic and a lower third, then the join with the ticker) at 1080p and
// at 720p, and reports wall time and peak memory. Rule: 1080p only if it finishes in under 30
// minutes and stays under about 3 GB. Give a real HeyGen clip to time the real thing.
//   bun run proof:render-time [path/to/presenter.webm|mp4]
import { writeFileSync } from "node:fs";
import { ffprobe } from "../../src/compose/ffmpeg";
import { placeInPixels, PRESENTER, SIZES } from "../../src/compose/layout";
import { adviceTagPng, lowerThirdPng, tickerBar, tickerSpeed, tickerStripPng } from "../../src/compose/layers";
import { clipArgs, joinArgs } from "../../src/compose/media";
import { buildTicker } from "../../src/ticker/build";
import { cardSvg } from "../../src/video/card";
import { scenePng } from "../../src/video/pictures";
import { DEFAULT_BACKGROUND_SIZE, DEFAULT_BACKGROUND_SVG } from "../../src/video/assets/default-background";
import { config } from "../../src/config";
import { realMedia } from "../../src/compose/media";
import { measure, out, table } from "./lib";

let raw = process.argv[2];
if (!raw) {
  raw = out("standin-presenter-30s.webm");
  await realMedia.standInPresenter(raw, 30, "transparent", 1920, 1080);
  console.log("No clip given: timing with a made-up 1080p see-through presenter (a real HeyGen clip is heavier to read).");
}
const probe = await ffprobe(raw);
const mode = probe.pixFmt?.includes("a") || probe.videoCodec === "vp9" ? "transparent" : "green";
const bg = { href: `data:image/svg+xml;base64,${Buffer.from(DEFAULT_BACKGROUND_SVG).toString("base64")}`, ...DEFAULT_BACKGROUND_SIZE, sourceWidth: 99999, sourceHeight: 99999, kind: "default" as const };
const plate = out("plate-close.png");
writeFileSync(plate, await scenePng(bg, "close", cardSvg("Chip maker reports a record quarter as demand for AI grows", "TEST")));
const results: Record<string, unknown>[] = [];
for (const name of ["1080p", "720p"] as const) {
  const size = SIZES[name];
  const lt = await lowerThirdPng("Chip maker reports a record quarter", size);
  writeFileSync(out(`lower-${name}.png`), lt.png);
  const seconds = Math.min(30, probe.durationSec);
  const count = Math.ceil(Number(process.env.PROOF_VIDEO_SECONDS || 300) / seconds);
  const t0 = Date.now();
  let peak = 0;
  const clips: string[] = [];
  for (let i = 0; i < count; i++) {
    const clip = out(`time-${name}-${i}.mp4`);
    const m = await measure(["nice", "-n", "10", config.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", ...clipArgs({ key: `c${i}`, out: clip, plate, raw, mode, size, place: placeInPixels(PRESENTER.close, size), durationSec: seconds, hasAudio: probe.hasAudio, rawCodec: probe.videoCodec, lowerThird: { png: out(`lower-${name}.png`), x: lt.box.x, y: lt.box.y, from: 0.5, to: 6.5 } })]);
    if (m.code !== 0) throw new Error(`composing clip ${i} failed`);
    peak = Math.max(peak, m.peakMb);
    clips.push(clip);
  }
  const composeMin = (Date.now() - t0) / 60000;
  const strip = await tickerStripPng(buildTicker(["First headline of the day about AI", "Second headline", "Third headline"], [{ symbol: "NVDA", close: 181.2, previous: 179.1, asOf: "2026-11-26", basis: "previous close" }]), size);
  writeFileSync(out(`strip-${name}.png`), strip.png);
  const tag = await adviceTagPng(size);
  writeFileSync(out(`tag-${name}.png`), tag.png);
  const list = out(`list-${name}.txt`);
  writeFileSync(list, clips.map((c) => `file '${c}'`).join("\n"));
  const bar = tickerBar(size);
  const final = out(`final-${name}.mp4`);
  const j = await measure(["nice", "-n", "10", config.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", ...joinArgs({ out: final, clips, listFile: list, size, ticker: { strip: out(`strip-${name}.png`), loopWidth: strip.loopWidth, y: bar.y, speed: tickerSpeed(size), from: 0, to: 9999, tag: { png: out(`tag-${name}.png`), width: tag.width } } })]);
  peak = Math.max(peak, j.peakMb);
  const total = (Date.now() - t0) / 60000;
  const len = (await ffprobe(final)).durationSec;
  results.push({ size: name, videoMinutes: (len / 60).toFixed(1), composeMinutes: composeMin.toFixed(1), joinMinutes: (j.seconds / 60).toFixed(1), totalMinutes: total.toFixed(1), peakMemoryMb: peak, verdict: total < 30 && peak < 3000 ? "OK" : "too slow or too big" });
}
table(results);
console.log(`Videos: ${out("final-1080p.mp4")} and ${out("final-720p.mp4")}. Pick 1080p in Settings only if its verdict is OK.`);
