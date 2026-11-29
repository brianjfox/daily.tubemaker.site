// The real HeyGen and YouTube clients, against a recorded stand-in of the web, to check what they send.
import { afterEach, expect, test } from "bun:test";
import { fresh, store } from "./helpers";
import { heygenLanguageCode, realHeygen, realYoutube } from "../src/services/real";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Seen = { url: string; method: string; headers: Record<string, string>; body: any };
function fakeWeb(handler: (s: Seen) => Response): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const s: Seen = {
      url: String(input),
      method: init.method || "GET",
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: typeof init.body === "string" ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : init.body,
    };
    seen.push(s);
    return handler(s);
  }) as typeof fetch;
  return seen;
}

const oneScene = (avatarId: string, script: string) => [{ avatarId, script, backgroundAssetId: "asset_1" }];

test("HeyGen: v3 create sends a studio video with a repeat-safe key; status reads the real duration", async () => {
  await fresh();
  const seen = fakeWeb((s) =>
    s.method === "POST"
      ? Response.json({ data: { video_id: "v_1", status: "waiting" } })
      : Response.json({ data: { id: "v_1", status: "completed", video_url: "https://cdn/v.mp4", duration: 182.4 } }),
  );
  const id = await realHeygen.create({ voiceId: "vo1", scenes: oneScene("a1", "Hello."), title: "T", engine: "avatar_iv", requestKey: "2026-01-01-1-1" });
  expect(id).toBe("v_1");
  expect(seen[0]!.url).toBe("https://api.heygen.com/v3/videos");
  expect(seen[0]!.headers["idempotency-key"]).toBe("2026-01-01-1-1");
  expect(JSON.parse(seen[0]!.body)).toMatchObject({ type: "studio", aspect_ratio: "16:9", scenes: [{ type: "avatar_video", input: { avatar_id: "a1", voice_id: "vo1", script: "Hello.", engine: { type: "avatar_iv" } } }] });
  const st = await realHeygen.status("v_1");
  expect(st).toMatchObject({ status: "completed", url: "https://cdn/v.mp4", durationSec: 182.4 });
});

test("HeyGen: voice and avatar lists send only parameters HeyGen accepts, with a bare language code", async () => {
  await fresh();
  await store.saveSecrets({ heygenKey: "hk" });
  const seen = fakeWeb((s) => {
    const u = new URL(s.url);
    const lang = u.searchParams.get("language");
    // HeyGen v3 refuses anything that is not a language code such as "en".
    if (lang !== null && !/^[a-z]{2,3}$/.test(lang))
      return Response.json({ error: { message: "Value error, Unsupported language code." } }, { status: 400 });
    if (u.pathname === "/v3/models/audio/voices")
      return Response.json({ data: [{ voice_id: `${u.searchParams.get("type")}_v`, name: "V", gender: "female", locale: "en-US" }] });
    return Response.json({ data: [{ id: `${u.searchParams.get("ownership")}_a`, name: "A" }] });
  });
  const voices = await realHeygen.listVoices();
  expect(voices.map((v) => v.id)).toEqual(["private_v", "public_v"]);
  const voiceUrls = seen.map((s) => new URL(s.url));
  expect(voiceUrls[0]!.searchParams.get("language")).toBeNull();
  expect(voiceUrls[1]!.searchParams.get("type")).toBe("public");
  expect(voiceUrls[1]!.searchParams.get("language")).toBe("en");
  const avatars = await realHeygen.listAvatars();
  expect(avatars.map((a) => a.id)).toEqual(["private_a", "public_a"]);
  expect(seen.slice(2).every((s) => !new URL(s.url).searchParams.has("language"))).toBe(true);
});

test("HeyGen: any way of writing the language becomes the code HeyGen wants", () => {
  for (const v of ["en", "EN", "en-US", "en_GB", "English", "english (US)"]) expect(heygenLanguageCode(v)).toBe("en");
  expect(heygenLanguageCode("es-MX")).toBe("es");
  expect(heygenLanguageCode("French")).toBe("fr");
  expect(heygenLanguageCode("")).toBeUndefined();
  expect(heygenLanguageCode("Klingon")).toBeUndefined();
});

test("HeyGen: a wrong key gives a plain message, a busy server is retried", async () => {
  await fresh();
  let calls = 0;
  fakeWeb(() => (++calls < 3 ? new Response("busy", { status: 503 }) : Response.json({ error: { message: "Invalid or expired API key." } }, { status: 401 })));
  await expect(realHeygen.test()).rejects.toThrow(/HeyGen refused the key/);
  expect(calls).toBe(3);
});

test("HeyGen: create sends the key in X-Api-Key and one studio scene per scene, each with its look, words and background picture", async () => {
  await fresh();
  await store.saveSecrets({ heygenKey: "hk" });
  const seen = fakeWeb(() => Response.json({ data: { video_id: "v_2" } }));
  await realHeygen.create({
    voiceId: "vo1",
    title: "T",
    engine: "heygen-avatar-6",
    requestKey: "k",
    scenes: [
      { avatarId: "look_1", script: "Hi.", backgroundAssetId: "room" },
      { avatarId: "look_side", script: "Story.", backgroundAssetId: "story1" },
    ],
  });
  expect(seen[0]!.method).toBe("POST");
  expect(seen[0]!.headers["x-api-key"]).toBe("hk");
  expect(seen[0]!.headers["content-type"]).toBe("application/json");
  const scene = (avatar: string, script: string, asset: string) => ({
    type: "avatar_video",
    input: {
      type: "avatar", avatar_id: avatar, script, voice_id: "vo1", engine: { type: "heygen-avatar-6" },
      background: { type: "image", source: { type: "asset_id", asset_id: asset } }, remove_background: true,
    },
  });
  // Exactly HeyGen's studio fields: studio requests take no output_format and no presenter size or position.
  expect(JSON.parse(seen[0]!.body)).toEqual({
    type: "studio", title: "T", aspect_ratio: "16:9", resolution: "1080p",
    scenes: [scene("look_1", "Hi.", "room"), scene("look_side", "Story.", "story1")],
  });
});

test("HeyGen: a picture is uploaded once as an asset; a presenter that cannot be cut out gives a plain reason", async () => {
  await fresh();
  await store.saveSecrets({ heygenKey: "hk" });
  const seen = fakeWeb((s) =>
    s.url.endsWith("/v3/assets")
      ? Response.json({ data: { asset_id: "as_9", url: "https://files/x.png" } })
      : Response.json({ error: { message: "This video avatar does not support background removal. The avatar must have native alpha or be trained with matting enabled." } }, { status: 400 }),
  );
  const id = await realHeygen.uploadAsset(new Uint8Array([137, 80, 78, 71]), "scene.png", "image/png");
  expect(id).toBe("as_9");
  expect(seen[0]!.method).toBe("POST");
  expect(seen[0]!.headers["x-api-key"]).toBe("hk");
  expect(seen[0]!.headers["content-type"]).toBeUndefined(); // set by the form itself
  expect(seen[0]!.body).toBeInstanceOf(FormData);
  expect((seen[0]!.body as FormData).get("file")).toBeInstanceOf(Blob);
  const err = await realHeygen.create({ voiceId: "", title: "T", engine: "avatar_iv", requestKey: "k", scenes: oneScene("a", "Hi.") }).catch((e) => e);
  expect(err.code).toBe("heygen_cutout");
  expect(err.message).toContain("photo avatar");
});

test("Stock prices: Alpha Vantage closes are read newest last; an unknown ticker gives no chart; the key is sent", async () => {
  await fresh();
  await store.saveSecrets({ priceApiKey: "pk" });
  const { realPrices } = await import("../src/services/prices");
  const seen = fakeWeb((s) => {
    const u = new URL(s.url);
    if (u.searchParams.get("symbol") === "NVDA")
      return Response.json({
        "Meta Data": { "2. Symbol": "NVDA" },
        "Time Series (Daily)": { "2026-11-24": { "4. close": "141.50" }, "2026-11-20": { "4. close": "130.00" }, "2026-11-21": { "4. close": "135.25" } },
      });
    return Response.json({ "Error Message": "Invalid API call." });
  });
  const s = await realPrices.daily("nvda");
  expect(s).toEqual({ ticker: "NVDA", closes: [{ date: "2026-11-20", close: 130 }, { date: "2026-11-21", close: 135.25 }, { date: "2026-11-24", close: 141.5 }] });
  expect(new URL(seen[0]!.url).searchParams.get("apikey")).toBe("pk");
  expect(await realPrices.daily("ZZZZ")).toBeUndefined();
});

test("HeyGen: a 402 says which balance the key is billed to, and is not retried", async () => {
  await fresh();
  await store.saveSecrets({ heygenKey: "hk" });
  let creates = 0;
  fakeWeb((s) => {
    if (s.url === "https://api.heygen.com/v3/users/me")
      return Response.json({ data: { email: "me@example.com", billing_type: "subscription", wallet: null, subscription: { plan: "free", credits: { premium_credits: { remaining: 0 } } } } });
    creates++;
    return Response.json({ error: { code: "insufficient_credit", message: "Insufficient credits. Upgrade to continue." } }, { status: 402 });
  });
  const err = await realHeygen.create({ voiceId: "v", scenes: oneScene("a", "Hi."), title: "T", engine: "avatar_iv", requestKey: "k" }).catch((e) => e);
  expect(creates).toBe(1);
  expect(err.code).toBe("heygen_payment");
  expect(err.message).toContain("Insufficient credits. Upgrade to continue.");
  expect(err.message).toContain("Check which HeyGen balance this key is billed to");
  expect(err.message).toContain("HeyGen free plan");
  expect(err.message).toContain("me@example.com");
});

test("HeyGen: the key test reports the dollar API balance it draws from", async () => {
  await fresh();
  await store.saveSecrets({ heygenKey: "hk" });
  const seen = fakeWeb(() =>
    Response.json({ data: { billing_type: "wallet", wallet: { remaining_balance: 25, currency: "usd", auto_reload: { enabled: true } } } }),
  );
  expect(await realHeygen.test()).toBe("HeyGen accepted the key. This key draws from a prepaid API balance of $25.00, auto top-up on.");
  expect(seen[0]!.url).toBe("https://api.heygen.com/v3/users/me");
});

test("YouTube: upload sets title, description, privacy and the AI-content label", async () => {
  await fresh();
  await store.saveSecrets({ googleClientId: "cid", googleClientSecret: "csec", youtubeRefreshToken: "rt" });
  const seen = fakeWeb((s) => {
    if (s.url.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "at" });
    if (s.url === "https://cdn/v.mp4") return new Response(new Uint8Array([1, 2, 3]));
    if (s.url.includes("uploadType=resumable")) return new Response(null, { status: 200, headers: { location: "https://upload/session" } });
    if (s.url === "https://upload/session") return Response.json({ id: "yt123" });
    return new Response("?", { status: 404 });
  });
  const r = await realYoutube.upload({ videoUrl: "https://cdn/v.mp4", title: "AI News Today, Jan 1, 2026", description: "Sources:\nhttps://a", privacy: "unlisted" });
  expect(r.videoId).toBe("yt123");
  const meta = JSON.parse(seen.find((s) => s.url.includes("uploadType=resumable"))!.body);
  expect(meta.snippet).toMatchObject({ title: "AI News Today, Jan 1, 2026", description: "Sources:\nhttps://a" });
  expect(meta.status).toMatchObject({ privacyStatus: "unlisted", containsSyntheticMedia: true });
});

test("YouTube: a refused permission asks the owner to reconnect", async () => {
  await fresh();
  await store.saveSecrets({ googleClientId: "cid", googleClientSecret: "csec", youtubeRefreshToken: "rt" });
  fakeWeb(() => Response.json({ error: "invalid_grant" }, { status: 400 }));
  await expect(realYoutube.test()).rejects.toThrow(/Reconnect YouTube/);
});
