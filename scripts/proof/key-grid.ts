// Phase 1, green removal quality: keys a green-screen presenter clip with a grid of settings over the
// room, saves one still per setting (look at hair, glasses and edges) and counts the green left
// around the presenter. With no clip given, a made-up presenter is used so the script can be tried.
//   bun run proof:key-grid [path/to/presenter-on-green.mp4]
import { writeFileSync } from "node:fs";
import { ffprobe, runFfmpeg } from "../../src/compose/ffmpeg";
import { placeInPixels, PRESENTER, SIZES } from "../../src/compose/layout";
import { realMedia } from "../../src/compose/media";
import { scenePng } from "../../src/video/pictures";
import { DEFAULT_BACKGROUND_SIZE, DEFAULT_BACKGROUND_SVG } from "../../src/video/assets/default-background";
import { out, table } from "./lib";

let raw = process.argv[2];
if (!raw) {
  raw = out("standin-green.mp4");
  await realMedia.standInPresenter(raw, 3, "green", 1920, 1080);
  console.log("No clip given: using a made-up presenter.");
}
const size = SIZES["1080p"];
const plate = out("room.png");
const bg = { href: `data:image/svg+xml;base64,${Buffer.from(DEFAULT_BACKGROUND_SVG).toString("base64")}`, ...DEFAULT_BACKGROUND_SIZE, sourceWidth: 99999, sourceHeight: 99999, kind: "default" as const };
writeFileSync(plate, await scenePng(bg, "medium"));
const probe = await ffprobe(raw);
const at = Math.min(2, probe.durationSec / 2);
const rows: Record<string, unknown>[] = [];
for (const similarity of [0.08, 0.12, 0.16, 0.2])
  for (const blend of [0.04, 0.08, 0.12])
    for (const despill of [0.4, 0.7]) {
      const name = `key-s${similarity}-b${blend}-d${despill}`;
      const clip = out(`${name}.mp4`);
      await realMedia.composeClip({ key: name, out: clip, plate, raw, mode: "green", size, place: placeInPixels(PRESENTER.medium, size), durationSec: Math.min(probe.durationSec, at + 0.5), hasAudio: probe.hasAudio, keySettings: { similarity, blend, despill } });
      const still = out(`${name}.png`);
      await runFfmpeg(["-ss", at.toFixed(2), "-i", clip, "-frames:v", "1", still], { nice: false });
      const rgbPath = out(`${name}.rgb`);
      await runFfmpeg(["-ss", at.toFixed(2), "-i", clip, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", rgbPath], { nice: false });
      const px = new Uint8Array(await Bun.file(rgbPath).arrayBuffer());
      let green = 0;
      for (let i = 0; i < px.length; i += 3) if (px[i + 1]! > 120 && px[i + 1]! > px[i]! + 60 && px[i + 1]! > px[i + 2]! + 40) green++;
      rows.push({ similarity, blend, despill, greenPixelsLeft: green, still });
    }
rows.sort((a, b) => (a.greenPixelsLeft as number) - (b.greenPixelsLeft as number));
table(rows);
console.log("Fewest green pixels left is best, but look at the stills too: too high a similarity eats into hair and dark clothes.");
console.log("Write the chosen numbers into docs/platform-findings.md; the app's default is in src/compose/media.ts (DEFAULT_KEY).");
