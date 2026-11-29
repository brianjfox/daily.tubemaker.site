// Routes for the video look: background upload, web link and Reset, previews, Check framing, the
// scene pictures on the episode page, and a sample of the graphics. All sit behind the password.
import type { Context, Hono } from "hono";
import { clock } from "../config";
import { ActionError } from "../pipeline/run";
import { PlainError } from "../retry";
import { services } from "../services";
import { store } from "../store";
import { DEFAULT_SIGN_OFF, DEFAULT_SIGN_ON, type Background } from "../types";
import { backgroundFromLink, BackgroundError, loadBackground, resetBackground, saveBackground } from "../video/background";
import { cardSvg } from "../video/card";
import { chartSvg } from "../video/chart";
import { presenterOutline, scenePng } from "../video/pictures";
import { PRESETS, type PresetName } from "../video/presets";
import { FramingPage } from "./video-look";

export const png = (c: Context, bytes: Uint8Array, cache = "private, no-store") =>
  c.body(bytes as any, 200, { "content-type": "image/png", "cache-control": cache });

function back(c: Context, to: string, msg: string, kind: "ok" | "err" = "ok") {
  return c.redirect(`${to}?msg=${encodeURIComponent(msg)}&kind=${kind}`, 303);
}

/** The picture in a multipart form's "file" field, or a raw image body. */
export async function uploadedFile(c: Context): Promise<{ bytes: Uint8Array; name?: string }> {
  const type = c.req.header("content-type") || "";
  if (type.startsWith("multipart/form-data")) {
    const body = await c.req.parseBody();
    const f = body.file;
    if (!f || typeof f === "string") throw new BackgroundError("Choose a picture file to upload.");
    return { bytes: new Uint8Array(await f.arrayBuffer()), name: (f as File).name || undefined };
  }
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (!bytes.byteLength) throw new BackgroundError("Choose a picture file to upload.");
  return { bytes };
}

export const asAction = (e: unknown) => {
  if (e instanceof BackgroundError) return new ActionError(e.message, 400);
  return e;
};

/** A sample story picture, as the video shows it, for Check framing and the graphics test. */
export async function framingStill(preset: PresetName, background?: Background) {
  const bg = await loadBackground(background);
  return scenePng(bg, preset, cardSvg("Sample headline: how the story graphic looks in the video", "Check framing") + presenterOutline());
}

export async function resetMessage(which: "signOn" | "signOff") {
  const s = await store.settings();
  await store.saveSettings({ ...s, [which]: which === "signOn" ? DEFAULT_SIGN_ON : DEFAULT_SIGN_OFF });
}

export function videoRoutes(app: Hono) {
  // ---------- JSON API ----------
  app.post("/api/background", async (c) => {
    try {
      const f = await uploadedFile(c);
      const background = await saveBackground(f.bytes, { kind: "upload", name: f.name });
      return c.json({ background });
    } catch (e) {
      throw asAction(e);
    }
  });
  app.post("/api/background/link", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { url?: string };
    try {
      return c.json({ background: await backgroundFromLink(String(body.url ?? "")) });
    } catch (e) {
      throw asAction(e);
    }
  });
  app.post("/api/background/reset", async (c) => {
    await resetBackground();
    return c.json({ background: (await store.settings()).background });
  });
  app.post("/api/settings/reset-message/:which{signOn|signOff}", async (c) => {
    await resetMessage(c.req.param("which") as "signOn" | "signOff");
    return c.json({ settings: await store.settings() });
  });
  app.get("/api/background/preview.png", async (c) => png(c, await scenePng(await loadBackground(), "wide")));
  app.get("/api/media/:id", async (c) => {
    const img = await store.image(c.req.param("id"));
    if (!img) return c.json({ error: "Picture not found." }, 404);
    return c.body(img.bytes as any, 200, { "content-type": img.mime, "cache-control": "private, max-age=86400" });
  });
  app.get("/api/framing", async (c) => {
    const s = await store.settings();
    let preview: string | undefined;
    try {
      preview = await services().heygen.lookPreview(s.avatarId);
    } catch {}
    return c.json({
      presets: (Object.keys(PRESETS) as PresetName[]).map((n) => ({ ...PRESETS[n], image: `/api/framing/${n}.png` })),
      preview: preview ?? null,
    });
  });
  app.get("/api/framing/:file", async (c) => {
    const name = c.req.param("file").replace(/\.png$/, "");
    if (!(name in PRESETS)) return c.json({ error: "Unknown camera setting." }, 404);
    return png(c, await framingStill(name as PresetName));
  });
  // A sample headline card and stock chart, drawn the way the pictures step draws them.
  app.post("/api/test/graphics", async (c) => {
    const bg = await loadBackground();
    const now = clock.now().getTime();
    const closes = Array.from({ length: 40 }, (_, i) => ({ date: new Date(now - (40 - i) * 86400_000).toISOString().slice(0, 10), close: 100 + i + Math.sin(i / 3) * 4 }));
    const out: Record<string, { image: string; bytes: number }> = {};
    for (const [kind, overlay] of [
      ["card", cardSvg("Sample: a new AI model handles longer documents", "Sample card")],
      ["chart", chartSvg({ ticker: "SAMPLE", closes })],
    ] as const) {
      const bytes = await scenePng(bg, "medium", overlay);
      const id = await store.saveImage("scene", "image/png", bytes, clock.now().toISOString());
      out[kind] = { image: `/api/media/${id}`, bytes: bytes.byteLength };
    }
    return c.json(out);
  });

  // ---------- pages ----------
  app.post("/settings/background", async (c) => {
    try {
      const f = await uploadedFile(c);
      await saveBackground(f.bytes, { kind: "upload", name: f.name });
      return back(c, "/settings", "Background saved. The preview shows it as the video will; it is used from the next run.");
    } catch (e) {
      if (e instanceof BackgroundError) return back(c, "/settings", e.message, "err");
      throw e;
    }
  });
  app.post("/settings/background/link", async (c) => {
    const body = await c.req.parseBody();
    try {
      await backgroundFromLink(String(body.url ?? "").trim());
      return back(c, "/settings", "Background saved from the link (the app keeps its own copy). It is used from the next run.");
    } catch (e) {
      if (e instanceof BackgroundError) return back(c, "/settings", e.message, "err");
      throw e;
    }
  });
  app.post("/settings/background/reset", async (c) => {
    await resetBackground();
    return back(c, "/settings", "Background reset to the built-in room.");
  });
  app.post("/settings/reset-message/:which{signOn|signOff}", async (c) => {
    const which = c.req.param("which") as "signOn" | "signOff";
    await resetMessage(which);
    return back(c, "/settings", `${which === "signOn" ? "Sign-on" : "Sign-off"} message reset to the default. Other changes on the page were not saved.`);
  });
  app.get("/settings/framing", async (c) => {
    const s = await store.settings();
    let preview: string | undefined;
    let previewNote: string | undefined;
    if (!s.avatarId) previewNote = "No avatar is chosen yet, so an outline stands in for the presenter. Pick one in Settings.";
    else {
      try {
        preview = await services().heygen.lookPreview(s.avatarId);
      } catch (e) {
        previewNote = `The presenter's preview picture could not be loaded (${e instanceof PlainError ? e.message : "HeyGen did not answer"}), so an outline stands in.`;
      }
    }
    const stamp = s.background.kind === "default" ? "default" : s.background.imageId;
    return c.html(<FramingPage preview={preview} previewNote={previewNote} stamp={stamp} msg={c.req.query("msg")} kind={c.req.query("kind")} />);
  });
}
