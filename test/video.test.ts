// The newscast look, driven through the app's API with stand-in HeyGen, writer and price service:
// sign-on and sign-off, scenes and camera settings, story graphics and stock charts with their
// fallbacks, the background in Settings, Check framing and the episode page.
import { afterEach, describe, expect, test } from "bun:test";
import { episode, fakeControl, fresh, HEYGEN_KEY, runNowAndWait, store, waitIdle } from "./helpers";
import { DEFAULT_SIGN_OFF, DEFAULT_SIGN_ON, type Run } from "../src/types";
import { anglesFollowRule } from "../src/video/angles";
import { svgToPng, imageInfo } from "../src/video/render";
import { pictureFaults } from "../src/video/pictures";
import { decodePng } from "../src/video/raster/png";
// @ts-expect-error jpeg-js's encoder has no types of its own; used here only to make a test photo.
import encodeJpeg from "jpeg-js/lib/encoder.js";
import type { PresetName } from "../src/video/presets";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** A plain test picture of the given size, made with the app's own renderer. */
async function picture(width: number, height: number, color = "#3a7d44") {
  return svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${color}"/><circle cx="${width / 2}" cy="${height / 2}" r="${height / 4}" fill="#fff"/></svg>`, width);
}

async function upload(app: Awaited<ReturnType<typeof fresh>>["app"], cookie: string, bytes: Uint8Array, name: string, type: string) {
  const form = new FormData();
  form.append("file", new Blob([bytes as BlobPart], { type }), name);
  const res = await app.request("/api/background", { method: "POST", headers: { cookie }, body: form });
  return { status: res.status, json: (await res.json()) as any };
}

async function media(app: Awaited<ReturnType<typeof fresh>>["app"], cookie: string, path: string) {
  const res = await app.request(path, { headers: { cookie } });
  return { status: res.status, type: res.headers.get("content-type"), bytes: new Uint8Array(await res.arrayBuffer()) };
}

describe("sign-on and sign-off (AC-21, AC-22)", () => {
  test("defaults are spoken first and last word for word; new words apply to the next run; bad ones are refused; Reset is exact", async () => {
    const { call } = await fresh();
    const s0 = (await call("GET", "/api/settings")).json.settings;
    expect(s0.signOn).toBe(DEFAULT_SIGN_ON);
    expect(s0.signOff).toBe(DEFAULT_SIGN_OFF);

    const empty = await call("PUT", "/api/settings", { signOn: "   " });
    expect(empty.status).toBe(400);
    expect(empty.json.error).toContain("cannot be empty");
    const long = await call("PUT", "/api/settings", { signOff: "x".repeat(301) });
    expect(long.status).toBe(400);
    expect(long.json.error).toContain("at most 300 characters");
    expect((await call("PUT", "/api/settings", { signOff: "y".repeat(300) })).status).toBe(200);

    const on = "Good evening from the AI desk.  This is Brian.";
    const off = "That's the news. See you tomorrow!";
    expect((await call("PUT", "/api/settings", { signOn: on, signOff: off })).status).toBe(200);
    const ep: Run = (await runNowAndWait(call)).episode;
    expect(ep.status).toBe("posted");
    const req = fakeControl.heygenRequests[0]!;
    expect(req.scenes[0]!.script).toBe(on);
    expect(req.scenes.at(-1)!.script).toBe(off);
    expect(req.scenes.filter((s) => s.script === on || s.script === off)).toHaveLength(2);

    await call("POST", "/api/settings/reset-message/signOn");
    await call("POST", "/api/settings/reset-message/signOff");
    const s1 = (await call("GET", "/api/settings")).json.settings;
    expect(s1.signOn).toBe(DEFAULT_SIGN_ON);
    expect(s1.signOff).toBe(DEFAULT_SIGN_OFF);
  });

  test("the Settings page shows both boxes with Reset and a character count", async () => {
    const { call } = await fresh();
    const html = (await call("GET", "/settings")).text;
    expect(html).toContain('data-testid="signOn-input"');
    expect(html).toContain('formaction="/settings/reset-message/signOff"');
    expect(html).toContain(`${DEFAULT_SIGN_ON.length} / 300 characters`);
    expect(html).toContain("Check framing");
  });

  test("the Settings form saves the messages as typed, refuses an empty one, and its Reset button restores the default", async () => {
    const { app, cookie, call } = await fresh();
    const current = (await call("GET", "/api/settings")).json.settings;
    const form = (extra: Record<string, string>) =>
      new URLSearchParams({
        runTime: current.runTime, timeZone: current.timeZone, avatarId: current.avatarId, voiceId: current.voiceId, engine: current.engine,
        privacy: current.privacy, wordsPerMinute: "150", costPerMinute: "2.31", monthlyVideoLimit: "0", timeoutMinutes: "120", alertEmail: "",
        sources: "Wired | https://www.wired.com/feed", signOn: current.signOn, signOff: current.signOff, ...extra,
      });
    const post = (path: string, body: URLSearchParams) =>
      app.request(path, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body });
    const ok = await post("/settings", form({ signOn: "Welcome back.\r\nI'm Brian." }));
    expect(ok.headers.get("location")).toContain("kind=ok");
    expect((await call("GET", "/api/settings")).json.settings.signOn).toBe("Welcome back.\nI'm Brian.");
    const bad = await post("/settings", form({ signOff: "" }));
    expect(decodeURIComponent(bad.headers.get("location")!)).toContain("The sign-off message cannot be empty");
    const reset = await post("/settings/reset-message/signOn", form({}));
    expect(reset.headers.get("location")).toContain("kind=ok");
    expect((await call("GET", "/api/settings")).json.settings.signOn).toBe(DEFAULT_SIGN_ON);
  });
});

describe("scenes, camera settings and looks (AC-23, AC-24)", () => {
  test("six stories: sign-on, a straight-on lead-in before every story, sign-off; at least two settings, not changed every time", async () => {
    const { call } = await fresh({ angledAvatarId: "avatar-anna-side" });
    fakeControl.newsMode = "lots";
    const ep: Run = (await runNowAndWait(call)).episode;
    expect(ep.status).toBe("posted");
    const n = ep.parts!.length;
    expect(n).toBeGreaterThanOrEqual(6);
    expect(ep.scenes![0]!.kind).toBe("sign_on");
    expect(ep.scenes!.at(-1)!.kind).toBe("sign_off");
    const middle = ep.scenes!.slice(1, -1);
    for (const part of ep.parts!) {
      const own = middle.filter((s) => s.storyId === part.storyId);
      expect(own[0]!.kind).toBe("lead_in");
      expect(own[0]!.look).toBe("straight");
      expect(own[0]!.avatarId).toBe("avatar-anna");
      expect(own.slice(1).every((s) => s.kind === "story" && s.look === "angled" && s.avatarId === "avatar-anna-side")).toBe(true);
      expect(new Set(own.map((s) => s.preset)).size).toBe(1); // a lead-in keeps its story's camera setting
    }
    expect(ep.lookUsed).toBe("angled");
    const presets = ep.pictures!.filter((p) => p.storyId).map((p) => p.preset as PresetName);
    expect(anglesFollowRule(presets)).toBe(true);
    expect(new Set(presets).size).toBeGreaterThanOrEqual(2);
    // What HeyGen got matches the plan: one scene each, the angled look only in stories, a picture each.
    const req = fakeControl.heygenRequests[0]!;
    expect(req.scenes).toHaveLength(ep.scenes!.length);
    expect(req.scenes.map((s) => s.avatarId)).toEqual(ep.scenes!.map((s) => s.avatarId));
    expect(req.scenes.every((s) => s.backgroundAssetId.startsWith("fake-asset-"))).toBe(true);
    expect(fakeControl.heygenUploads).toHaveLength(ep.pictures!.length); // one per picture, not per scene
  });

  test("two stories: no camera rule, still renders; without an angled look the episode records the straight-on fallback", async () => {
    const { call } = await fresh({ sources: [{ name: "The Guardian", url: "https://www.theguardian.com/x/rss", enabled: true }] });
    // Two stories on purpose: this show asks for at least 2, so no fill-ins are looked for.
    expect((await call("PUT", "/api/shows/ai-daily", { minStories: 2 })).status).toBe(200);
    const ep: Run = (await runNowAndWait(call)).episode;
    expect(ep.status).toBe("posted");
    expect(ep.parts).toHaveLength(2);
    expect(ep.lookUsed).toBe("straight-on fallback");
    expect(ep.scenes!.every((s) => s.look === "straight" && s.avatarId === "avatar-anna")).toBe(true);
    const html = (await call("GET", `/episodes/${ep.id}`)).text;
    expect(html).toContain("straight-on fallback");
  });
});

describe("story graphics (AC-27, AC-28, AC-31)", () => {
  test("a listed company's financial story gets its chart, a private company's funding story a card, an unknown ticker a card", async () => {
    const { call } = await fresh();
    await store.saveSecrets({ priceApiKey: "price-key" });
    const ep: Run = (await runNowAndWait(call)).episode;
    expect(ep.status).toBe("posted");
    const pic = (word: string) => {
      const story = ep.chosen!.find((s) => s.title.includes(word))!;
      return ep.pictures!.find((p) => p.storyId === story.id)!;
    };
    expect(pic("Nvidia")).toMatchObject({ graphic: "chart", ticker: "NVDA" });
    expect(pic("Startup").graphic).toBe("card");
    expect(pic("Startup").ticker).toBeUndefined();
    expect(fakeControl.priceRequests).toEqual(["NVDA"]); // one request per chart, none for the rest
    expect(ep.warnings).toEqual([]);
    // The episode page shows every story's picture, graphic and camera setting.
    const html = (await call("GET", `/episodes/${ep.id}`)).text;
    expect(html).toContain("Scenes and graphics");
    expect(html.match(/data-testid="scene-graphic"/g)!.length).toBe(ep.parts!.length);
    expect(html).toContain("Stock chart (NVDA)");
    expect(html).toContain("Headline card");
    expect(html).toMatch(/Camera: (Wide|Medium|Close)/);

    const second = await fresh();
    await store.saveSecrets({ priceApiKey: "price-key" });
    fakeControl.nvidiaTicker = "ZZZZ";
    const ep2: Run = (await runNowAndWait(second.call)).episode;
    expect(ep2.status).toBe("posted");
    expect(ep2.pictures!.filter((p) => p.storyId).every((p) => p.graphic === "card")).toBe(true);
    expect(ep2.warnings!.join(" ")).toContain("does not know the ticker ZZZZ");
  });

  test("price service down: every story gets a card and a warning; card-making down too: background alone and a warning; both runs post", async () => {
    const { call } = await fresh();
    await store.saveSecrets({ priceApiKey: "price-key" });
    fakeControl.pricesDown = true;
    const ep: Run = (await runNowAndWait(call)).episode;
    expect(ep.status).toBe("posted");
    expect(ep.pictures!.filter((p) => p.storyId).every((p) => p.graphic === "card")).toBe(true);
    expect(ep.warnings!.join(" ")).toContain("could not give prices for NVDA");

    pictureFaults.cards = true;
    const ep2: Run = (await runNowAndWait(call, true)).episode;
    expect(ep2.status).toBe("posted");
    expect(ep2.pictures!.filter((p) => p.storyId).every((p) => p.graphic === "none" && p.imageId)).toBe(true);
    expect(ep2.warnings!.length).toBe(ep2.parts!.length);
    expect(ep2.warnings!.join(" ")).toContain("shows the background alone");
    const html = (await call("GET", `/episodes/${ep2.id}`)).text;
    expect(html).toContain("Background only");
    expect(html).toContain('data-testid="graphic-warnings"');
  });

  test("each story's picture is a real 1920 by 1080 PNG, different per story, readable only when signed in", async () => {
    const { call, app, cookie } = await fresh();
    const ep: Run = (await runNowAndWait(call)).episode;
    const ids = ep.pictures!.map((p) => p.imageId!);
    const pngs = await Promise.all(ids.map((id) => media(app, cookie, `/api/media/${id}`)));
    for (const p of pngs) {
      expect(p.status).toBe(200);
      expect(p.type).toBe("image/png");
      expect(imageInfo(p.bytes)).toEqual({ type: "png", width: 1920, height: 1080 });
    }
    const asText = pngs.map((p) => Buffer.from(p.bytes).toString("base64"));
    expect(new Set(asText).size).toBe(asText.length);
    expect((await app.request(`/api/media/${ids[0]}`)).status).toBe(401);
  });

  test("Retry after a HeyGen failure sends the saved pictures again without remaking them", async () => {
    const { call } = await fresh();
    await store.saveSecrets({ heygenKey: "wrong-key" });
    const ep: Run = (await runNowAndWait(call)).episode;
    expect(ep.status).toBe("failed");
    expect(ep.failedStep).toBe("render");
    const before = ep.pictures!.map((p) => p.imageId);
    await store.saveSecrets({ heygenKey: HEYGEN_KEY });
    await call("POST", `/api/episodes/${ep.id}/retry`);
    await waitIdle();
    const after = (await episode(call, ep.id)).episode as Run;
    expect(after.status).toBe("posted");
    expect(after.pictures!.map((p) => p.imageId)).toEqual(before);
    expect(after.script).toBe(ep.script);
  });

  test("AC-19: the stock-price Test button says plainly whether the key works", async () => {
    const { call } = await fresh();
    const none = (await call("POST", "/api/test/prices")).json;
    expect(none).toMatchObject({ ok: false });
    expect(none.message).toContain("No stock-price key");
    await store.saveSecrets({ priceApiKey: "price-key" });
    expect((await call("POST", "/api/test/prices")).json).toMatchObject({ ok: true });
    fakeControl.pricesDown = true;
    expect((await call("POST", "/api/test/prices")).json.message).toContain("could not be reached");
    expect((await call("GET", "/settings")).text).toContain('data-testid="test-prices"');
  });

  test("the graphics sample renders a card and a chart", async () => {
    const { call, app, cookie } = await fresh();
    const r = await call("POST", "/api/test/graphics");
    expect(r.status).toBe(200);
    for (const k of ["card", "chart"]) {
      const m = await media(app, cookie, r.json[k].image);
      expect(imageInfo(m.bytes)).toMatchObject({ width: 1920, height: 1080 });
    }
  });
});

describe("background (AC-29)", () => {
  test("default, upload, web link kept after the link disappears, refused files, and Reset", async () => {
    const { call, app, cookie } = await fresh();
    const def = await media(app, cookie, "/api/background/preview.png");
    expect(def.status).toBe(200);
    expect(imageInfo(def.bytes)).toEqual({ type: "png", width: 1920, height: 1080 });
    expect(def.bytes.byteLength).toBeGreaterThan(30_000); // the drawn room, not a blank frame
    expect((await call("GET", "/settings")).text).toContain("built-in placeholder room");

    // Refused with a reason: not a picture, too small.
    const text = await upload(app, cookie, new TextEncoder().encode("hello"), "notes.txt", "text/plain");
    expect(text.status).toBe(400);
    expect(text.json.error).toContain("not a PNG or JPG");
    const small = await upload(app, cookie, await picture(600, 400), "small.png", "image/png");
    expect(small.status).toBe(400);
    expect(small.json.error).toContain("at least 1280 by 720");
    expect((await call("GET", "/api/settings")).json.settings.background).toEqual({ kind: "default" });

    // Upload: a 4:3 picture is cut to 16:9 and saved once at video size.
    const up = await upload(app, cookie, await picture(1600, 1200, "#1d3557"), "room.png", "image/png");
    expect(up.status).toBe(200);
    expect(up.json.background).toMatchObject({ kind: "upload", sourceWidth: 1600, sourceHeight: 900, name: "room.png" });
    const prevUp = await media(app, cookie, "/api/background/preview.png");
    expect(Buffer.compare(Buffer.from(prevUp.bytes), Buffer.from(def.bytes))).not.toBe(0);
    const r1 = await runNowAndWait(call);
    expect(r1.episode.status).toBe("posted");

    // Web link: fetched once; later the link is gone and the next video still uses the saved copy.
    const linked = await picture(1920, 1080, "#7b2d26");
    globalThis.fetch = (async (input: any) =>
      String(input) === "https://pictures.example/room.png" ? new Response(linked as BodyInit, { headers: { "content-type": "image/png" } }) : realFetch(input)) as typeof fetch;
    const link = await call("POST", "/api/background/link", { url: "https://pictures.example/room.png" });
    expect(link.status).toBe(200);
    expect(link.json.background).toMatchObject({ kind: "link", url: "https://pictures.example/room.png" });
    globalThis.fetch = (async () => new Response("gone", { status: 404 })) as unknown as typeof fetch;
    const prevLink = await media(app, cookie, "/api/background/preview.png");
    expect(Buffer.compare(Buffer.from(prevLink.bytes), Buffer.from(prevUp.bytes))).not.toBe(0);
    const r2 = await runNowAndWait(call, true);
    expect(r2.episode.status).toBe("posted");
    const missing = await call("POST", "/api/background/link", { url: "https://pictures.example/room.png" });
    expect(missing.status).toBe(400);
    expect(missing.json.error).toContain("404");
    globalThis.fetch = realFetch;

    // Reset: back to the built-in room, and the owner's copy is removed.
    const oldId = link.json.background.imageId;
    await call("POST", "/api/background/reset");
    expect((await call("GET", "/api/settings")).json.settings.background).toEqual({ kind: "default" });
    expect(await store.image(oldId)).toBeUndefined();
    const again = await media(app, cookie, "/api/background/preview.png");
    expect(Buffer.compare(Buffer.from(again.bytes), Buffer.from(def.bytes))).toBe(0);
  }, 60_000);

  test("a JPG photo upload is cut to 16:9 and kept as a 1920 by 1080 PNG with its own colours", async () => {
    const { app, cookie } = await fresh();
    // A 2400 by 1800 photo: blue top half, orange bottom half.
    const w = 2400, h = 1800;
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) rgba.set(i < (w * h) / 2 ? [30, 60, 200, 255] : [230, 140, 40, 255], i * 4);
    const jpg = new Uint8Array(encodeJpeg({ width: w, height: h, data: rgba }, 90).data);
    const up = await upload(app, cookie, jpg, "room.jpg", "image/jpeg");
    expect(up.status).toBe(200);
    expect(up.json.background).toMatchObject({ kind: "upload", sourceWidth: 2400, sourceHeight: 1350 });
    const saved = await store.image(up.json.background.imageId);
    const px = await decodePng(saved!.bytes);
    expect([px.width, px.height]).toEqual([1920, 1080]);
    const at = (x: number, y: number) => [...px.data.slice((y * 1920 + x) * 4, (y * 1920 + x) * 4 + 3)];
    for (const [got, want] of [[at(960, 200), [30, 60, 200]], [at(960, 900), [230, 140, 40]]] as const)
      for (let k = 0; k < 3; k++) expect(Math.abs(got[k]! - want[k]!)).toBeLessThan(12);
  });

  test("the background cannot be set to anything through the plain settings save", async () => {
    const { call } = await fresh();
    await call("PUT", "/api/settings", { background: { kind: "upload", imageId: "x", sourceWidth: 1, sourceHeight: 1, savedAt: "now" } });
    expect((await call("GET", "/api/settings")).json.settings.background).toEqual({ kind: "default" });
  });
});

describe("Check framing (FR-36)", () => {
  test("shows every camera setting as a still, before any video is made", async () => {
    const { call, app, cookie } = await fresh();
    const page = (await call("GET", "/settings/framing")).text;
    for (const n of ["wide", "medium", "close"]) {
      expect(page).toContain(`data-testid="framing-${n}"`);
      const still = await media(app, cookie, `/api/framing/${n}.png`);
      expect(imageInfo(still.bytes)).toEqual({ type: "png", width: 1920, height: 1080 });
    }
    const api = (await call("GET", "/api/framing")).json;
    expect(api.presets.map((p: any) => p.name)).toEqual(["wide", "medium", "close"]);
    expect(fakeControl.heygenRequests).toHaveLength(0);
  });
});
