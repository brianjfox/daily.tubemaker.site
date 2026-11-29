// Every value entered in Settings loses the spaces, tabs and line breaks at its start and end on
// the server, whether it comes from the page's form or the API; inside a value they stay, and a
// value of only whitespace counts as empty and never replaces a saved key.
import { describe, expect, test } from "bun:test";
import { fresh, HEYGEN_KEY, store } from "./helpers";

const WS = " \t\r\n ";
const pad = (v: string) => `${WS}${v}${WS}`;

async function postForm(app: any, cookie: string, form: Record<string, string>) {
  const res = await app.request("/settings", {
    method: "POST",
    body: new URLSearchParams(form),
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
  });
  expect(res.status).toBe(303);
  return decodeURIComponent(res.headers.get("location") || "");
}

describe("whitespace around Settings values", () => {
  test("the Settings form trims every field's ends, keeps the inside of multi-line messages, and blank keys keep the saved ones", async () => {
    const { app, cookie, call } = await fresh();
    const where = await postForm(app, cookie, {
      runTime: pad("08:15"),
      timeZone: pad("Europe/London"),
      avatarId: pad("avatar-anna"),
      voiceId: pad("voice-clear"),
      angledAvatarId: pad("avatar-anna-angled"),
      engine: pad("avatar_iv"),
      privacy: pad("unlisted"),
      wordsPerMinute: pad("140"),
      costPerMinute: pad("1.5"),
      monthlyVideoLimit: pad("31"),
      timeoutMinutes: pad("120"),
      alertEmail: pad("me@example.com"),
      sources: `${WS}\t TechCrunch \t|\t https://techcrunch.com/feed/ \t${WS}`,
      signOn: pad("Welcome back.\r\n  I'm Brian.\tHello"),
      signOff: pad("Goodbye  for now."),
      heygenKey: WS,
      anthropicKey: pad("sk-ant-NEW-KEY-1234"),
      googleClientId: pad("client-123.apps.googleusercontent.com"),
      googleClientSecret: WS,
      newsApiKey: "",
      priceApiKey: "",
    });
    expect(where).toContain("kind=ok");
    const s = (await call("GET", "/api/settings")).json.settings;
    expect(s.runTime).toBe("08:15");
    expect(s.timeZone).toBe("Europe/London");
    expect(s.avatarId).toBe("avatar-anna");
    expect(s.voiceId).toBe("voice-clear");
    expect(s.angledAvatarId).toBe("avatar-anna-angled");
    expect(s.privacy).toBe("unlisted");
    expect(s.alertEmail).toBe("me@example.com");
    expect(s.sources).toEqual([{ name: "TechCrunch", url: "https://techcrunch.com/feed/", enabled: true }]);
    expect(s.signOn).toBe("Welcome back.\n  I'm Brian.\tHello");
    expect(s.signOff).toBe("Goodbye  for now.");
    expect(await store.secret("heygenKey")).toBe(HEYGEN_KEY);
    expect(await store.secret("anthropicKey")).toBe("sk-ant-NEW-KEY-1234");
    expect(await store.secret("googleClientId")).toBe("client-123.apps.googleusercontent.com");
  });

  test("the settings API trims every value too, a whitespace-only message is refused as empty, and whitespace-only keys never replace saved ones", async () => {
    const { call } = await fresh();
    const ok = await call("PUT", "/api/settings", {
      timeZone: pad("UTC"),
      avatarId: pad("avatar-anna"),
      voiceId: pad("voice-clear"),
      angledAvatarId: WS,
      engine: pad("avatar_iv"),
      alertEmail: pad("owner@example.com"),
      sources: [{ name: pad("Wired"), url: pad("https://www.wired.com/feed"), enabled: true }],
      signOn: pad("Line one\n\nLine two"),
      signOff: pad("Bye."),
      secrets: { heygenKey: WS, newsApiKey: pad("news-KEY-5678"), googleClientSecret: "\t\n" },
    });
    expect(ok.status).toBe(200);
    const s = ok.json.settings;
    expect(s.timeZone).toBe("UTC");
    expect(s.avatarId).toBe("avatar-anna");
    expect(s.angledAvatarId).toBe("");
    expect(s.alertEmail).toBe("owner@example.com");
    expect(s.sources).toEqual([{ name: "Wired", url: "https://www.wired.com/feed", enabled: true }]);
    expect(s.signOn).toBe("Line one\n\nLine two");
    expect(s.signOff).toBe("Bye.");
    expect(await store.secret("heygenKey")).toBe(HEYGEN_KEY);
    expect(await store.secret("newsApiKey")).toBe("news-KEY-5678");

    const blank = await call("PUT", "/api/settings", { signOff: `\n\t  \r\n` });
    expect(blank.status).toBe(400);
    expect(blank.json.error).toContain("cannot be empty");
    expect((await call("GET", "/api/settings")).json.settings.signOff).toBe("Bye.");
  });

  test("a background web link with spaces or line breaks around it is fetched as the bare link", async () => {
    const { call } = await fresh();
    const realFetch = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (u: any) => {
      asked.push(String(u));
      return new Response("gone", { status: 404 });
    }) as any;
    try {
      const res = await call("POST", "/api/background/link", { url: pad("https://example.com/room.png") });
      expect(res.status).toBe(400);
      expect(res.json.error).not.toBe("That is not a web address.");
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(asked).toEqual(["https://example.com/room.png"]);
  });
});
