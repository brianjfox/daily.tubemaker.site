// Phase 1, HeyGen per avatar type: lists your avatar looks with their types, then for the looks you
// name renders a short presenter-only clip see-through (WebM) and on green, downloads them, and says
// which way each look works. Costs a few seconds of HeyGen credit per clip.
//   HEYGEN_API_KEY=... bun run proof:avatars                       (list only)
//   HEYGEN_API_KEY=... bun run proof:avatars <look id> [<look id>...]
import { clipRequest } from "../../src/services/real";
import { ffprobe } from "../../src/compose/ffmpeg";
import { heygen, out, table } from "./lib";

const ids = process.argv.slice(2);
const looks: any[] = [];
for (const ownership of ["private", "public"]) {
  const body = await heygen(`/v3/avatars/looks?ownership=${ownership}&limit=50`);
  for (const a of body?.data?.items ?? body?.data ?? []) looks.push({ id: a.id, name: a.name, type: a.avatar_type, ownership, engines: (a.supported_api_engines ?? []).join(" ") });
}
table(looks.slice(0, 60));
if (!ids.length) {
  console.log("\nPick at least two looks of different types (for example a studio avatar and a photo avatar) and run again with their ids.");
  process.exit(0);
}
const voice = process.env.HEYGEN_VOICE_ID || "";
const script = "Hello, and welcome to AI Daily. This is a ten second test of the presenter on a plain background.";
const results: Record<string, unknown>[] = [];
for (const id of ids) {
  for (const mode of ["transparent", "green"] as const) {
    const row: Record<string, unknown> = { look: id, type: looks.find((l) => l.id === id)?.type ?? "?", mode };
    try {
      const req = clipRequest({ avatarId: id, voiceId: voice, engine: process.env.HEYGEN_ENGINE || "avatar_iv", script, title: `proof ${id} ${mode}`, requestKey: `proof-${id}-${mode}-${Date.now()}`, mode });
      const created = await heygen("/v3/videos", { method: "POST", body: JSON.stringify(req) });
      const vid = created?.data?.video_id || created?.data?.id;
      const t0 = Date.now();
      let url = "";
      for (;;) {
        const s = (await heygen(`/v3/videos/${vid}`))?.data ?? {};
        if (s.status === "failed") throw new Error(s.failure_message || "failed");
        if (s.status === "completed") {
          url = s.video_url;
          break;
        }
        if (Date.now() - t0 > 20 * 60_000) throw new Error("not finished after 20 minutes");
        await Bun.sleep(15_000);
      }
      const file = out(`presenter-${id}-${mode}.${mode === "transparent" ? "webm" : "mp4"}`);
      await Bun.write(file, await fetch(url));
      const p = await ffprobe(file);
      Object.assign(row, { result: "works", seconds: p.durationSec.toFixed(1), size: `${p.width}x${p.height}`, codec: p.videoCodec, pixFmt: p.pixFmt, renderMinutes: ((Date.now() - t0) / 60000).toFixed(1), file });
    } catch (e) {
      row.result = `refused: ${(e as Error).message.slice(0, 160)}`;
    }
    results.push(row);
  }
}
table(results);
console.log(`\nClips are in ${out("")}. A see-through clip should have pixFmt yuva420p. Next: bun run proof:key-grid ${out(`presenter-${ids[0]}-green.mp4`)}`);
