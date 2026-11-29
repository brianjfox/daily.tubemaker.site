// Phase 1, the scrolling ticker: makes a video of several clips with the ticker laid over the join,
// then checks every frame that the ticker moved by the same whole number of pixels, cuts included.
// Watch the video too for smoothness.
//   bun run proof:ticker [minutes]     (default 1; 5 for the full test)
import { writeFileSync } from "node:fs";
import { runFfmpeg } from "../../src/compose/ffmpeg";
import { placeInPixels, PRESENTER, SIZES } from "../../src/compose/layout";
import { tickerBar, tickerSpeed, tickerStripPng } from "../../src/compose/layers";
import { joinArgs, realMedia } from "../../src/compose/media";
import { buildTicker } from "../../src/ticker/build";
import { scenePng } from "../../src/video/pictures";
import { DEFAULT_BACKGROUND_SIZE, DEFAULT_BACKGROUND_SVG } from "../../src/video/assets/default-background";
import { out } from "./lib";

const minutes = Number(process.argv[2] || 1);
const size = SIZES[(process.env.SIZE as "720p") || "1080p"];
const bg = { href: `data:image/svg+xml;base64,${Buffer.from(DEFAULT_BACKGROUND_SVG).toString("base64")}`, ...DEFAULT_BACKGROUND_SIZE, sourceWidth: 99999, sourceHeight: 99999, kind: "default" as const };
const clips: string[] = [];
const per = 20;
const raw = out("ticker-presenter.mp4");
await realMedia.standInPresenter(raw, per, "green");
for (let i = 0; i < Math.ceil((minutes * 60) / per); i++) {
  const preset = (["wide", "medium", "close"] as const)[i % 3]!;
  const plate = out(`ticker-plate-${preset}.png`);
  writeFileSync(plate, await scenePng(bg, preset));
  const clip = out(`ticker-clip-${i}.mp4`);
  await realMedia.composeClip({ key: `t${i}`, out: clip, plate, raw, mode: "green", size, place: placeInPixels(PRESENTER[preset], size), durationSec: per, hasAudio: true });
  clips.push(clip);
}
const items = buildTicker(["OpenAI and Microsoft agree new terms", "Chip maker reports record quarter", "EU publishes AI guidance", "Startup raises money for robots"], ["NVDA", "MSFT", "GOOG", "AAPL", "AMZN", "META", "TSLA"].map((symbol, i) => ({ symbol, close: 100 + i * 37.5, previous: 100 + i * 37, asOf: "2026-11-26", basis: "previous close" as const })));
const strip = await tickerStripPng(items, size);
writeFileSync(out("ticker-strip.png"), strip.png);
const bar = tickerBar(size);
const speed = tickerSpeed(size);
const final = out("ticker-test.mp4");
const listFile = out("ticker-list.txt");
writeFileSync(listFile, clips.map((c) => `file '${c}'`).join("\n"));
await runFfmpeg(joinArgs({ out: final, clips, listFile, size, ticker: { strip: out("ticker-strip.png"), loopWidth: strip.loopWidth, y: bar.y, speed, from: 0, to: 99999 } }));
// Check: one row through the middle of the bar, frame by frame.
const rows = out("ticker-rows.gray");
await runFfmpeg(["-i", final, "-vf", `format=gray,crop=${size.width}:1:0:${bar.y + Math.round(bar.h / 2)}`, "-f", "rawvideo", "-pix_fmt", "gray", rows], { nice: false });
const all = new Uint8Array(await Bun.file(rows).arrayBuffer());
const W = size.width;
let bad = 0;
const frames = all.length / W;
// From the third frame: the first frame of a video can come out before the ticker picture is ready.
for (let f = 2; f < frames; f++) {
  const a = all.subarray((f - 1) * W, f * W);
  const b = all.subarray(f * W, (f + 1) * W);
  let best = 0;
  let bestErr = Infinity;
  for (let s = 0; s <= 12; s++) {
    let err = 0;
    for (let x = 100; x < W - 100; x += 2) err += Math.abs(a[x + s]! - b[x]!);
    if (err < bestErr) [best, bestErr] = [s, err];
  }
  if (best !== speed) {
    bad++;
    if (bad <= 5) console.log(`frame ${f}: moved ${best} pixels`);
  }
}
console.log(`${frames} frames checked: ${bad === 0 ? "the ticker moved exactly" : `${bad} frames did not move exactly`} ${speed} pixels every frame, across ${clips.length - 1} cuts.`);
console.log(`Strip ${strip.loopWidth} pixels per round. Watch ${final} to judge smoothness.`);
