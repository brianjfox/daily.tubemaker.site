// The real HeyGen check (phase 1), now for two avatars of different types. For each avatar it makes
// one three-scene test video (wide, medium and close camera settings on the built-in room, with a
// sample headline card) through the same request the app sends.
//
//   List what the account offers (free, no video):
//     HEYGEN_API_KEY=... bun scripts/test-render.ts list
//   Render one video per avatar (about 30 seconds of HeyGen video each):
//     HEYGEN_API_KEY=... HEYGEN_AVATAR_ID=... HEYGEN_SECOND_AVATAR_ID=... \
//       [HEYGEN_VOICE_ID=...] [HEYGEN_SECOND_VOICE_ID=...] [HEYGEN_ANGLED_AVATAR_ID=...] bun scripts/test-render.ts
//
// With no voice given, each avatar's own paired voice (HeyGen's default_voice_id) is used. Watch each
// result for: the room and card behind the presenter, the whole head in frame in all three scenes,
// and (first avatar only) the angled look in the last scene. Write what you saw in
// docs/platform-findings.md, part 3.
import { Buffer } from "node:buffer";
import { DEFAULT_BACKGROUND_SIZE, DEFAULT_BACKGROUND_SVG } from "../src/video/assets/default-background";
import { cardSvg } from "../src/video/card";
import { scenePng } from "../src/video/pictures";
import type { PresetName } from "../src/video/presets";

const key = process.env.HEYGEN_API_KEY;
const HG = "https://api.heygen.com";
if (!key) {
  console.error("Set HEYGEN_API_KEY.");
  process.exit(1);
}
const headers = { "X-Api-Key": key };

type Look = { id: string; name: string; avatar_type: string; default_voice_id?: string | null; supported_api_engines?: string[]; preview_image_url?: string | null };

async function looks(): Promise<Look[]> {
  const out: Look[] = [];
  for (const ownership of ["private", "public"]) {
    const res = await fetch(`${HG}/v3/avatars/looks?ownership=${ownership}&limit=50`, { headers });
    const body = (await res.json()) as any;
    if (!res.ok) throw new Error(`list looks ${res.status}: ${JSON.stringify(body)}`);
    out.push(...(body.data ?? []));
  }
  return out;
}

if (process.argv[2] === "list") {
  const all = await looks();
  const byType = new Map<string, Look[]>();
  for (const l of all) byType.set(l.avatar_type, [...(byType.get(l.avatar_type) ?? []), l]);
  for (const [type, list] of byType) {
    console.log(`\n${type}: ${list.length} looks`);
    for (const l of list.slice(0, 8))
      console.log(`  ${l.id}  ${l.name}  voice=${l.default_voice_id ?? "none"}  engines=${(l.supported_api_engines ?? []).join(",")}  picture=${l.preview_image_url ? "yes" : "no"}`);
  }
  process.exit(0);
}

const first = process.env.HEYGEN_AVATAR_ID;
const second = process.env.HEYGEN_SECOND_AVATAR_ID;
if (!first) {
  console.error("Set HEYGEN_AVATAR_ID (and HEYGEN_SECOND_AVATAR_ID, an avatar of another type), or run with 'list'.");
  process.exit(1);
}
const known = await looks().catch(() => [] as Look[]);
const bg = { href: `data:image/svg+xml;base64,${Buffer.from(DEFAULT_BACKGROUND_SVG).toString("base64")}`, ...DEFAULT_BACKGROUND_SIZE, sourceWidth: 99999, sourceHeight: 99999, kind: "default" as const };

async function upload(png: Uint8Array, name: string) {
  const form = new FormData();
  form.append("file", new Blob([png as BlobPart], { type: "image/png" }), name);
  const res = await fetch(`${HG}/v3/assets`, { method: "POST", headers, body: form });
  const body = (await res.json()) as any;
  if (!res.ok) throw new Error(`upload ${res.status}: ${JSON.stringify(body)}`);
  return body.data.asset_id as string;
}

// The pictures are the same for every avatar: make and upload them once.
const assets: Partial<Record<PresetName, string>> = {};
for (const preset of ["wide", "medium", "close"] as PresetName[]) {
  const t = Date.now();
  const png = await scenePng(bg, preset, preset === "wide" ? "" : cardSvg("Test render: how a story graphic looks", "AI Daily"));
  console.log(`${preset}: picture made in ${Date.now() - t} ms (${png.byteLength} bytes)`);
  assets[preset] = await upload(png, `test-${preset}.png`);
}

async function render(avatar: string, voice: string | undefined, angled: string) {
  const look = known.find((l) => l.id === avatar);
  const voiceId = voice || look?.default_voice_id || undefined;
  console.log(`\n${avatar}: type ${look?.avatar_type ?? "unknown (not in the account's list)"}, voice ${voiceId ?? "none given and none paired"}`);
  const plan: [PresetName, string, string][] = [
    ["wide", avatar, "Hello, and welcome to AI Daily. This is the wide camera setting."],
    ["medium", avatar, "This is the medium setting, with a headline card in the upper left."],
    ["close", angled, "And this is the close setting, with the angled look if one was given. Thanks for watching."],
  ];
  const scenes = plan.map(([preset, id, text]) => ({
    type: "avatar_video",
    input: {
      type: "avatar", avatar_id: id, script: text,
      ...(voiceId ? { voice_id: voiceId } : {}),
      background: { type: "image", source: { type: "asset_id", asset_id: assets[preset] } }, remove_background: true,
    },
  }));
  const res = await fetch(`${HG}/v3/videos`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "studio", title: `AI Daily test render (${look?.avatar_type ?? avatar})`, aspect_ratio: "16:9", resolution: "1080p", scenes }),
  });
  const created = (await res.json()) as any;
  if (!res.ok) {
    console.log(`  refused (${res.status}): ${JSON.stringify(created)}`);
    return;
  }
  const id = created.data.video_id;
  console.log(`  video ${id} requested; checking every 30 seconds`);
  for (;;) {
    await Bun.sleep(30_000);
    const st = (await (await fetch(`${HG}/v3/videos/${id}`, { headers })).json()) as any;
    console.log(`  ${st.data?.status}`);
    if (st.data?.status === "completed") return console.log(`  done: ${st.data.video_url} (${st.data.duration} s)`);
    if (st.data?.status === "failed") return console.log(`  failed: ${st.data.failure_message || st.data.failure_code}`);
  }
}

await render(first, process.env.HEYGEN_VOICE_ID, process.env.HEYGEN_ANGLED_AVATAR_ID || first);
if (second) await render(second, process.env.HEYGEN_SECOND_VOICE_ID, second);
else console.log("\nNo HEYGEN_SECOND_AVATAR_ID given: the two-avatar check needs a second avatar of another type.");
