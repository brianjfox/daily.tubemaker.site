// Saved keys: how they are kept, read and shown. A key must never be lost to a blank or masked
// field, to the browser filling in the dashboard password, or to stray spaces; and when the saved
// keys cannot be decrypted (SECRET_KEY changed) the app says so instead of sending garbage on.
import { afterEach, describe, expect, test } from "bun:test";
import { fresh, HEYGEN_KEY, runNowAndWait, store } from "./helpers";
import { cleanKey, SECRETS_UNREADABLE } from "../src/store";
import { realHeygen } from "../src/services/real";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  process.env.SECRET_KEY = "test-secret-key";
});

/** The Settings form exactly as a browser sends it, with every key field present. */
function settingsForm(keys: Record<string, string> = {}) {
  return new URLSearchParams({
    runTime: "08:15",
    timeZone: "UTC",
    avatarId: "avatar-anna",
    voiceId: "voice-clear",
    engine: "avatar_iv",
    privacy: "unlisted",
    wordsPerMinute: "140",
    costPerMinute: "1.5",
    monthlyVideoLimit: "31",
    timeoutMinutes: "120",
    alertEmail: "me@example.com",
    sources: "TechCrunch | https://techcrunch.com/feed/",
    heygenKey: "",
    anthropicKey: "",
    newsApiKey: "",
    priceApiKey: "",
    googleClientId: "",
    googleClientSecret: "",
    ...keys,
  });
}

async function postForm(app: any, cookie: string, form: URLSearchParams) {
  const res = await app.request("/settings", { method: "POST", body: form, headers: { cookie, "content-type": "application/x-www-form-urlencoded" } });
  expect(res.status).toBe(303);
  return decodeURIComponent(res.headers.get("location") || "");
}

describe("saved keys", () => {
  test("saving Settings with the key fields left blank keeps every saved key, and the page shows each by its last four", async () => {
    const { app, cookie, call } = await fresh();
    await store.saveSecrets({ anthropicKey: "sk-ant-KEEP-ME-9911" });
    for (let i = 0; i < 3; i++) expect(await postForm(app, cookie, settingsForm())).toContain("kind=ok");
    expect(await store.secret("heygenKey")).toBe(HEYGEN_KEY);
    expect(await store.secret("anthropicKey")).toBe("sk-ant-KEEP-ME-9911");
    expect(await store.secret("youtubeRefreshToken")).toBe("refresh-token-SECRET-9876");

    const page = await (await app.request("/settings", { headers: { cookie } })).text();
    expect(page).toContain(`Saved, ends in …${HEYGEN_KEY.slice(-4)}`);
    expect(page).toContain("Saved, ends in …9911");
    expect(page).not.toContain(HEYGEN_KEY);
    // Browsers do not fill a "new-password" field with the saved dashboard password.
    expect(page).toMatch(/<input[^>]*id="heygenKey"[^>]*autocomplete="new-password"/);
    expect(page).not.toMatch(/autocomplete="off"[^>]*type="password"|type="password"[^>]*autocomplete="off"/);

    const api = (await call("GET", "/api/settings")).json;
    expect(api.secretEndings).toMatchObject({ heygenKey: HEYGEN_KEY.slice(-4), anthropicKey: "9911" });
    expect(api.secretsProblem).toBeNull();
  });

  test("the dashboard password filled in by the browser never replaces a saved key", async () => {
    const { app, cookie, call } = await fresh();
    const where = await postForm(app, cookie, settingsForm({ heygenKey: "test-password" }));
    expect(where).toContain("kind=ok");
    expect(where).toContain("HeyGen key field held your dashboard password");
    expect(await store.secret("heygenKey")).toBe(HEYGEN_KEY);
    const r = await call("PUT", "/api/settings", { secrets: { heygenKey: "test-password" } });
    expect(r.json.ignoredSecrets).toEqual(["heygenKey"]);
    expect(await store.secret("heygenKey")).toBe(HEYGEN_KEY);
  });

  test("pasted keys are cleaned; blank and masked values keep the key; null removes it", async () => {
    const { app, cookie, call } = await fresh();
    await postForm(app, cookie, settingsForm({ heygenKey: "  sk_V2_hgu_abc123DEF456\r\n", priceApiKey: "\u200BBearer PRICEKEY12345 " }));
    expect(await store.secret("heygenKey")).toBe("sk_V2_hgu_abc123DEF456");
    expect(await store.secret("priceApiKey")).toBe("PRICEKEY12345");

    for (const v of ["", "   ", "••••F456", "************", "…F456"]) {
      await call("PUT", "/api/settings", { secrets: { heygenKey: v } });
      expect(await store.secret("heygenKey")).toBe("sk_V2_hgu_abc123DEF456");
    }
    await call("PUT", "/api/settings", { secrets: { priceApiKey: null } });
    expect(await store.secret("priceApiKey")).toBe("");
    expect(await store.secret("heygenKey")).toBe("sk_V2_hgu_abc123DEF456");
  });

  test("the key HeyGen receives is exactly the one saved, with nothing around it", async () => {
    await fresh();
    await store.saveSecrets({ heygenKey: '"X-Api-Key: sk_V2_hgu_Real9876"\n' });
    const sent: string[] = [];
    globalThis.fetch = (async (_url: any, init: any = {}) => {
      sent.push(new Headers(init.headers).get("x-api-key") || "");
      return Response.json({ data: [] });
    }) as typeof fetch;
    await realHeygen.listAvatars();
    expect(sent.length).toBeGreaterThan(0);
    for (const k of sent) expect(k).toBe("sk_V2_hgu_Real9876");
  });

  test("when SECRET_KEY changes, the app says plainly that the saved keys can't be read, sends nothing to HeyGen, and re-entered keys work", async () => {
    const { app } = await fresh();
    process.env.SECRET_KEY = "a-different-secret-key";
    // The session is signed with SECRET_KEY too, so the owner signs in again.
    const login = await app.request("/api/login", { method: "POST", body: JSON.stringify({ password: "test-password" }), headers: { "content-type": "application/json" } });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(path, { method, headers: { cookie, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await res.text();
      return { status: res.status, json: JSON.parse(text) as any, text };
    };

    const page = await (await app.request("/settings", { headers: { cookie } })).text();
    expect(page).toContain(SECRETS_UNREADABLE.replace(/'/g, "&#39;"));
    expect(page).toContain("Can&#39;t be read");
    expect((await call("GET", "/api/settings")).json.secretsProblem).toBe(SECRETS_UNREADABLE);
    expect((await call("POST", "/api/test/heygen")).json).toEqual({ ok: false, message: SECRETS_UNREADABLE });

    let calls = 0;
    globalThis.fetch = (async (_u: any) => {
      calls++;
      return Response.json({});
    }) as typeof fetch;
    await expect(realHeygen.listAvatars()).rejects.toThrow(SECRETS_UNREADABLE);
    expect(calls).toBe(0);
    globalThis.fetch = realFetch;

    const { episode } = await runNowAndWait(call);
    expect(episode.status).toBe("failed");
    expect(JSON.stringify(episode.error)).toContain("SECRET_KEY changed or is missing");

    // Re-entering the key replaces the unreadable ones; saving is not blocked.
    expect(await postForm(app, cookie, settingsForm({ heygenKey: "sk_V2_hgu_NewOne4321" }))).toContain("kind=ok");
    expect(await store.secret("heygenKey")).toBe("sk_V2_hgu_NewOne4321");
    expect((await call("GET", "/api/settings")).json).toMatchObject({ secretsProblem: null, secretEndings: { heygenKey: "4321" } });
  });
});

test("cleanKey takes off spaces, line breaks, quotes and header-style prefixes, and nothing else", () => {
  expect(cleanKey(" abc-DEF_123 \n")).toBe("abc-DEF_123");
  expect(cleanKey("abc\n123")).toBe("abc123");
  expect(cleanKey("Bearer tok.en/=+")).toBe("tok.en/=+");
  expect(cleanKey("Authorization: Bearer tok")).toBe("tok");
  expect(cleanKey("x-api-key: k1")).toBe("k1");
  expect(cleanKey("'k2'")).toBe("k2");
  expect(cleanKey("keyboard-123")).toBe("keyboard-123");
  expect(cleanKey("123.apps.googleusercontent.com")).toBe("123.apps.googleusercontent.com");
});
