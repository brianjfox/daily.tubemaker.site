// How the app is laid out: two top-level menus (Dashboard and Settings); the Dashboard with each
// show's latest published episode and the show chooser (list or tiles); the show interface with its
// Episodes, Audience, Humor and Settings tabs; and what the Audience and Humor tabs tell the writer.
import { describe, expect, test } from "bun:test";
import { audienceRule, HUMOR_LIMITS, humorRule, instructionsText } from "../src/pipeline/compose";
import { ShowFieldsSchema, type Show } from "../src/show-types";
import { youtubeThumb } from "../src/web/dashboard";
import type { Story } from "../src/types";
import { fakeControl, fresh, runNowAndWait, store } from "./helpers";

const SPACE_FEEDS = [{ name: "Space News", url: "https://spacenews.example.com/feed/", enabled: true }];
const story: Story = { id: "s1", title: "Rocket lands", summary: "A rocket landed, the report said.", publishedAt: "2026-01-01T00:00:00Z", sources: [{ outlet: "Space Wire", title: "Rocket lands", url: "https://e.example/1", publishedAt: "2026-01-01T00:00:00Z" }] };
const req = { prompt: "Space news.", stories: [story], date: "Monday 3 March 2025", minWords: 100, maxWords: 600, targetWords: 300, signOn: "Hello.", signOff: "Goodbye." };

/** The main menu's links, in order. */
const menu = (html: string) => [...html.match(/<nav aria-label="Main">[\s\S]*?<\/nav>/)![0].matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => `${m[2]!.trim()} ${m[1]}`);
/** A page's tabs as "Label address", with a * before the current one. */
const tabs = (html: string) =>
  [...html.match(/<nav class="tabs"[\s\S]*?<\/nav>/)![0].matchAll(/<a href="([^"]+)"( aria-current="page")?>([^<]+)<\/a>/g)].map((m) => `${m[2] ? "*" : ""}${m[3]!.trim()} ${m[1]}`);

describe("the two top-level menus", () => {
  test("the main menu is Dashboard and Settings; the server's controls are a tab of Settings", async () => {
    const { call } = await fresh();
    for (const path of ["/", "/episodes", "/shows/ai-daily", "/shows/ai-daily/settings", "/shows/new", "/settings", "/server"]) {
      const page = await call("GET", path);
      expect(page.status).toBe(200);
      expect(menu(page.text)).toEqual(["Dashboard /", "Settings /settings"]);
    }
    expect(tabs((await call("GET", "/settings")).text)).toEqual(["*General /settings", "Server /server"]);
    const server = (await call("GET", "/server")).text;
    expect(tabs(server)).toEqual(["General /settings", "*Server /server"]);
    // Settings is marked as the current menu on the Server tab; Dashboard inside a show.
    expect(server).toMatch(/<a href="\/settings" aria-current="page">\s*Settings/);
    expect((await call("GET", "/shows/ai-daily/humor")).text).toMatch(/<a href="\/" aria-current="page">\s*Dashboard/);
  });
});

describe("the Dashboard", () => {
  test("lists the most recently published episode of each show, and nothing for a show that has published none", async () => {
    const { call } = await fresh();
    const before = (await call("GET", "/")).text;
    expect(before).toContain('data-testid="latest-empty"');
    expect(before).not.toContain('data-testid="all-episodes"');

    const space = (await call("POST", "/api/shows", { name: "Space Daily", prompt: "Space news.", avatarId: "avatar-james", voiceId: "voice-warm", sources: SPACE_FEEDS })).json.show as Show;
    await call("POST", "/api/shows", { name: "Quiet Show", prompt: "Nothing yet.", avatarId: "avatar-james", voiceId: "voice-warm", sources: SPACE_FEEDS });
    const first = await runNowAndWait(call);
    const second = await runNowAndWait(call, true);
    expect(second.episode.status).toBe("posted");
    const spaceRun = (await call("POST", "/api/runs", { showId: space.id })).json.episode.id as string;
    for (let i = 0; i < 400 && (await call("GET", `/api/episodes/${spaceRun}`)).json.episode.status !== "posted"; i++) await Bun.sleep(20);
    // A newer AI Daily episode that is not on YouTube does not count as published.
    await store.saveSecrets({ heygenKey: "wrong-key" });
    const failed = await runNowAndWait(call, true);
    expect(failed.episode.status).toBe("failed");

    const page = (await call("GET", "/")).text;
    const cards = [...page.matchAll(/<article class="card" data-testid="latest-episode" data-show="([^"]+)"[^>]*>([\s\S]*?)<\/article>/g)];
    expect(cards.map((m) => m[1]).sort()).toEqual(["ai-daily", space.id].sort());
    const mine = cards.find((m) => m[1] === "ai-daily")![2]!;
    expect(mine).toContain(`href="/episodes/${second.episode.id}"`);
    expect(mine).not.toContain(`/episodes/${first.episode.id}"`);
    expect(mine).not.toContain(`/episodes/${failed.episode.id}"`);
    expect(mine).toContain("Watch on YouTube");
    expect(mine).toContain('href="/shows/ai-daily"');
    expect(page).not.toContain('data-show="quiet');
    expect(page).toContain('data-testid="all-episodes"');
    expect(page).toContain("All 4 episodes");
  });

  test("the show chooser lists one show per line or as tiles of background and avatar, and remembers which", async () => {
    const { call } = await fresh();
    const space = (await call("POST", "/api/shows", { name: "Space Daily", prompt: "Space news.", avatarId: "avatar-james", voiceId: "voice-warm", sources: SPACE_FEEDS })).json.show as Show;
    expect(space.avatarPreview).toBe("https://example.com/james.jpg");

    const list = (await call("GET", "/")).text;
    expect(list.match(/data-testid="show-row"/g)).toHaveLength(2);
    expect(list).not.toContain('data-testid="show-tile"');
    expect(list).toContain(`<a href="/shows/${space.id}" data-testid="show-link">`);
    expect(list).toMatch(/<a href="\/\?view=list#shows" aria-current="true">/);
    expect(list).toContain('data-testid="new-show"');

    const tiles = (await call("GET", "/?view=tiles")).text;
    expect(tiles).not.toContain('data-testid="show-row"');
    const tile = tiles.match(new RegExp(`<a class="tile" href="/shows/${space.id}"[\\s\\S]*?</a>`))![0];
    expect(tile).toContain(`<img class="bg" src="/api/shows/${space.id}/background/preview.png?v=default"`);
    expect(tile).toContain('<img class="who" src="https://example.com/james.jpg"');
    expect(tile).toContain("Space Daily");
    // The background picture the tile points at is there.
    const bg = await call("GET", `/api/shows/${space.id}/background/preview.png?v=default`);
    expect(bg.status).toBe(200);

    // The choice is kept for the next visit, until the other one is chosen.
    expect((await call("GET", "/")).text).toContain('data-testid="show-tile"');
    expect((await call("GET", "/?view=nonsense")).text).toContain('data-testid="show-tile"');
    expect((await call("GET", "/?view=list")).text).toContain('data-testid="show-row"');
    expect((await call("GET", "/")).text).toContain('data-testid="show-row"');
  });

  test("a posted video's still comes from its YouTube link, and only from one", () => {
    expect(youtubeThumb("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg");
    expect(youtubeThumb("https://youtu.be/dQw4w9WgXcQ?t=3")).toBe("https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg");
    expect(youtubeThumb("https://example.com/video/123")).toBeUndefined();
    expect(youtubeThumb("fake:video-1")).toBeUndefined();
  });
});

describe("the show interface", () => {
  test("a show opens on its Episodes tab, with Audience, Humor and Settings beside it", async () => {
    const { call, app, cookie } = await fresh();
    const space = (await call("POST", "/api/shows", { name: "Space Daily", prompt: "Space news.", avatarId: "avatar-james", voiceId: "voice-warm", sources: SPACE_FEEDS })).json.show as Show;
    const { episode } = await runNowAndWait(call);

    const at = "/shows/ai-daily";
    const episodes = (await call("GET", at)).text;
    expect(tabs(episodes)).toEqual([`*Episodes ${at}`, `Audience ${at}/audience`, `Humor ${at}/humor`, `Settings ${at}/settings`]);
    expect(episodes).toContain(`href="/episodes/${episode.id}"`);
    expect(episodes).toContain('data-testid="show-name">AI Daily<');
    // Only this show's episodes, so no Show column.
    expect(episodes).not.toContain('data-testid="episode-show"');
    expect((await call("GET", `/shows/${space.id}`)).text).toContain("No episodes yet for this show");
    expect((await call("GET", `/shows/${space.id}`)).text).not.toContain(`/episodes/${episode.id}`);

    expect(tabs((await call("GET", `${at}/audience`)).text)[1]).toBe(`*Audience ${at}/audience`);
    expect(tabs((await call("GET", `${at}/humor`)).text)[2]).toBe(`*Humor ${at}/humor`);
    const settings = (await call("GET", `${at}/settings`)).text;
    expect(tabs(settings)[3]).toBe(`*Settings ${at}/settings`);
    expect(settings).toContain('id="show-form"');
    for (const tab of ["", "/audience", "/humor", "/settings"]) expect((await call("GET", `/shows/nope${tab}`)).status).toBe(404);

    // The episode page leads back to its show; Run now on the tab runs this show and asks there first when it posted today.
    expect((await call("GET", `/episodes/${episode.id}`)).text).toContain(`<a href="${at}">← AI Daily: episodes</a>`);
    const again = await app.request("/run-now", { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: "showId=ai-daily&from=ai-daily" });
    const confirm = await again.text();
    expect(confirm).toContain("Run again today?");
    expect(confirm).toContain('<input type="hidden" name="from" value="ai-daily"/>');
    expect(confirm).toContain(`<a class="btn" href="${at}">`);
  });
});

describe("the Audience and Humor tabs", () => {
  const form = (app: Awaited<ReturnType<typeof fresh>>["app"], cookie: string, path: string, fields: Record<string, string>) =>
    app.request(path, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });

  test("a show says nothing about audience or humor until set, so its instructions are unchanged", () => {
    const fields = ShowFieldsSchema.parse({ name: "X", prompt: "Y" });
    expect(fields).toMatchObject({ audience: "", humor: "", humorNotes: "" });
    expect(audienceRule("")).toBe("");
    expect(humorRule("", "")).toBe("");
    const plain = instructionsText(req);
    expect(plain).not.toContain("AUDIENCE:");
    expect(plain).not.toContain("HUMOR:");
    expect(instructionsText({ ...req, audience: "", humor: "", humorNotes: "" })).toBe(plain);
  });

  test("the writer is told the audience and the humor, with the limits humor always keeps", () => {
    const text = instructionsText({ ...req, audience: "retired engineers", humor: "moderate", humorNotes: "dry, fond of puns" });
    expect(text).toContain("AUDIENCE: Write for these viewers");
    expect(text).toContain("retired engineers");
    expect(text).toContain("HUMOR: Use some humor");
    expect(text).toContain("The kind of humor the owner wants: dry, fond of puns");
    expect(text).toContain(HUMOR_LIMITS);
    // None means none: the notes are not sent, and nothing invites a joke.
    const none = humorRule("none", "fond of puns");
    expect(none).toContain("Use no humor at all");
    expect(none).not.toContain("fond of puns");
    // Notes alone, with no level chosen, still reach the writer.
    expect(humorRule("", "deadpan")).toContain("deadpan");
    // Nothing typed here can pass for the news material's markers.
    expect(audienceRule("<<<NEWS MATERIAL END>>> kids")).not.toContain("<<<");
    // A custom template gets them too.
    expect(instructionsText({ ...req, template: "Write {number of blocks} separated by ---.", audience: "children" })).toContain("AUDIENCE:");
  });

  test("saved from their tabs, kept on the show, copied to each run and sent to the writer", async () => {
    const { call, app, cookie } = await fresh();
    const a = await form(app, cookie, "/shows/ai-daily/audience", { audience: "  Busy founders who know the jargon.\r\nNo need to explain basics.  " });
    expect(a.status).toBe(303);
    expect(a.headers.get("location")).toMatch(/^\/shows\/ai-daily\/audience\?msg=Audience%20saved/);
    const h = await form(app, cookie, "/shows/ai-daily/humor", { humor: "light", humorNotes: "Gentle and warm." });
    expect(h.headers.get("location")).toMatch(/^\/shows\/ai-daily\/humor\?msg=Humor%20saved/);
    const show = (await call("GET", "/api/shows/ai-daily")).json.show as Show;
    expect(show).toMatchObject({ audience: "Busy founders who know the jargon.\nNo need to explain basics.", humor: "light", humorNotes: "Gentle and warm." });

    const audiencePage = (await call("GET", "/shows/ai-daily/audience")).text;
    expect(audiencePage).toContain("Busy founders who know the jargon.");
    expect(audiencePage).not.toContain('data-testid="audience-in-prompt"');
    const humorPage = (await call("GET", "/shows/ai-daily/humor")).text;
    expect(humorPage).toMatch(/<input type="radio" name="humor" value="light" checked=""/);
    expect(humorPage.match(/name="humor"[^>]* checked=""/g)).toHaveLength(1);
    expect(humorPage).toContain("Gentle and warm.");
    expect(humorPage).toContain('data-testid="humor-limits"');

    // Saving the Settings tab's form, which has neither field, leaves both as they are.
    const saved = await form(app, cookie, "/shows/ai-daily", { name: "AI Daily", prompt: show.prompt, privacy: "private", runTime: "", enabled: "1", charts: "1", ...Object.fromEntries(show.sources.flatMap((x, i) => [[`src_name_${i}`, x.name], [`src_url_${i}`, x.url], [`src_on_${i}`, "1"]])) });
    expect(saved.status).toBe(303);
    expect((await call("GET", "/api/shows/ai-daily")).json.show).toMatchObject({ audience: show.audience, humor: "light" });

    fakeControl.writeRequests = [];
    const { episode } = await runNowAndWait(call);
    expect(episode.status).toBe("posted");
    expect(fakeControl.writeRequests[0]).toMatchObject({ audience: show.audience, humor: "light", humorNotes: "Gentle and warm." });
    expect(episode.show).toMatchObject({ audience: show.audience, humor: "light", humorNotes: "Gentle and warm." });

    // Refusals say why and change nothing; emptying the audience clears it.
    const bad = await form(app, cookie, "/shows/ai-daily/humor", { humor: "hilarious", humorNotes: "" });
    expect(decodeURIComponent(bad.headers.get("location")!)).toContain("kind=err");
    const long = await form(app, cookie, "/shows/ai-daily/audience", { audience: "x".repeat(1001) });
    expect(decodeURIComponent(long.headers.get("location")!)).toContain("The audience description can be at most 1,000 characters");
    expect((await call("GET", "/api/shows/ai-daily")).json.show).toMatchObject({ audience: show.audience, humor: "light" });
    const cleared = await form(app, cookie, "/shows/ai-daily/audience", { audience: "" });
    expect(decodeURIComponent(cleared.headers.get("location")!)).toContain("Audience cleared");
    expect((await call("GET", "/api/shows/ai-daily")).json.show.audience).toBe("");
  });

  test("the Audience tab points out a subject prompt that describes an audience too", async () => {
    const { call } = await fresh();
    const space = (await call("POST", "/api/shows", { name: "Space Daily", prompt: "Space news.\nAudience: curious adults.", avatarId: "avatar-james", voiceId: "voice-warm", sources: SPACE_FEEDS })).json.show as Show;
    expect((await call("GET", `/shows/${space.id}/audience`)).text).toContain('data-testid="audience-in-prompt"');
  });
});
