// Video clips found by searching the web (src/services/webclips.ts): which pages and licences count,
// how a found video becomes a story's clip (downloaded whole, its best part cut out, an upright one
// set in a wide frame), the fall back to the stock libraries, and the show's choice of sites.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { episode, fakeControl, fresh, store, waitIdle } from "./helpers";
import { cutArgs } from "../src/compose/media";
import { WEB_FRAMES, WEB_PART_SECONDS, webPhrase } from "../src/pipeline/footage";
import { pickMomentPrompt } from "../src/services/real";
import { candidateFrom, maybeVideoPage, proxyFailed, proxyName, refusalNote, refusedServer, refuser, reuseAllowed, siteName, webQueries } from "../src/services/webclips";
import { ShowFieldsSchema } from "../src/show-types";
import type { Run } from "../src/types";

type Call = Awaited<ReturnType<typeof fresh>>["call"];
const KEYS = { veniceKey: "venice-key-123456", pexelsKey: "pexels-key-123456" };

async function run(call: Call, body: Record<string, unknown> = {}) {
  const r = await call("POST", "/api/runs", body);
  expect(r.status).toBe(202);
  await waitIdle();
  return (await episode(call, r.json.episode.id)).episode as Run;
}
const videos = (ep: Run) => (ep.footage ?? []).filter((f) => f.kind === "video");
const fileOf = (path: string) => JSON.parse(readFileSync(path, "utf8"));

describe("web video: the rules", () => {
  test("a show's web search is off unless switched on, for reusable video only or for any site", () => {
    expect(ShowFieldsSchema.parse({ name: "X", prompt: "p" }).webClips).toBe("off");
    expect(ShowFieldsSchema.parse({ name: "X", prompt: "p", webClips: "reuse" }).webClips).toBe("reuse");
    expect(ShowFieldsSchema.safeParse({ name: "X", prompt: "p", webClips: "everything" }).success).toBe(false);
  });

  test("reuse is allowed by a site that publishes only free video, or by a licence that allows cutting and commercial use", () => {
    expect(reuseAllowed("commons.wikimedia.org")).toBe(true);
    expect(reuseAllowed("images.nasa.gov")).toBe(true);
    expect(reuseAllowed("youtube.com")).toBe(false);
    expect(reuseAllowed("youtube.com", "Creative Commons Attribution license (reuse allowed)")).toBe(true);
    expect(reuseAllowed("archive.org", "https://creativecommons.org/licenses/by-sa/4.0/")).toBe(true);
    expect(reuseAllowed("archive.org", "http://creativecommons.org/publicdomain/zero/1.0/")).toBe(true);
    expect(reuseAllowed("archive.org", "https://creativecommons.org/licenses/by-nc/4.0/")).toBe(false);
    expect(reuseAllowed("vimeo.com", "Creative Commons Attribution-NoDerivs")).toBe(false);
    expect(reuseAllowed("notnasa.gov.example.com", "")).toBe(false);
  });

  test("the searches are aimed by the show's choice, and only pages that can be one video are looked into", () => {
    expect(webQueries("wind turbines", "any")).toEqual(["wind turbines video", "wind turbines site:dailymotion.com", "wind turbines site:youtube.com"]);
    expect(webQueries("wind turbines", "reuse")[0]).toContain("site:commons.wikimedia.org");
    expect(webQueries("wind turbines", "reuse")[1]).toContain("creative commons");
    expect(maybeVideoPage("https://www.youtube.com/shorts/abc123")).toBe(true);
    expect(maybeVideoPage("https://www.youtube.com/watch?v=abc123")).toBe(true);
    expect(maybeVideoPage("https://www.youtube.com/@somechannel")).toBe(false);
    expect(maybeVideoPage("https://www.youtube.com/results?search_query=x")).toBe(false);
    expect(maybeVideoPage("https://commons.wikimedia.org/wiki/File:Wind_farm.webm")).toBe(true);
    expect(maybeVideoPage("https://commons.wikimedia.org/wiki/Category:Wind_farms")).toBe(false);
    expect(maybeVideoPage("https://archive.org/details/some-film")).toBe(true);
    expect(maybeVideoPage("https://example.com/")).toBe(false);
    expect(maybeVideoPage("https://www.dailymotion.com/video/x9ww20k")).toBe(true);
    expect(maybeVideoPage("https://www.dailymotion.com/courtroom")).toBe(false);
    expect(maybeVideoPage("https://vimeo.com/95152526")).toBe(true);
    // Stock shops and their search pages are never one video that can be read.
    expect(maybeVideoPage("https://www.gettyimages.com/videos/courtroom-drama")).toBe(false);
    expect(maybeVideoPage("https://www.istockphoto.com/videos/courtroom")).toBe(false);
    expect(maybeVideoPage("https://www.pexels.com/search/videos/court/")).toBe(false);
    expect(maybeVideoPage("https://www.pexels.com/video/a-gavel-on-a-desk-6101348/")).toBe(true);
    expect(maybeVideoPage("ftp://example.com/video.mp4")).toBe(false);
  });

  test("a site that turns the server away is told from one that has no video, and named plainly", () => {
    expect(refusedServer("ERROR: [youtube] abc: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies")).toBe(true);
    expect(refusedServer("ERROR: [vimeo] 95152526: The web client only works when logged-in. Use --cookies")).toBe(true);
    expect(refusedServer("ERROR: Unsupported URL: https://cvn.com/clips/52")).toBe(false);
    // A news page that only embeds a YouTube video: the refusal is YouTube's, not the page's.
    expect(refuser("ERROR: [youtube] abc: Sign in to confirm you’re not a bot.", "https://www.freepressjournal.in/world/a-story")).toBe("youtube.com");
    expect(refuser("ERROR: [vimeo] 95152526: The web client only works when logged-in.", "https://vimeo.com/95152526")).toBe("vimeo.com");
    expect(refusalNote("YouTube", 6)).toContain("only allows publishing to your channel, so the 6 videos found there could not be used");
    expect(refusalNote("YouTube", 2, true)).toBe("YouTube turns away both this server and the video proxy set in Settings, so the 2 videos found there could not be used");
    // The proxy's name and password never reach a message or the log.
    expect(proxyName("http://me:secret@proxy.example.com:8080")).toBe("http://proxy.example.com:8080");
    expect(proxyName("socks5h://127.0.0.1:1055")).toBe("socks5h://127.0.0.1:1055");
    expect(proxyFailed("ERROR: [youtube] abc: Unable to download API page: ('Unable to connect to proxy', ...)")).toBe(true);
    expect(proxyFailed("ERROR: Unsupported URL: https://cvn.com/clips/52")).toBe(false);
    expect(refusalNote("Vimeo", 1)).toBe("Vimeo turns this server away (it asks for a sign-in), so the video found there could not be used");
    expect(refusedServer("ERROR: [generic] Got HTTP Error 403 caused by Cloudflare anti-bot challenge")).toBe(false);
    expect(siteName("m.youtube.com")).toBe("YouTube");
    expect(siteName("dailymotion.com")).toBe("dailymotion.com");
    expect(webPhrase("Warren Buffett, the Billionaire ‘Oracle of Omaha,’ Dies at 96")).toBe("Warren Buffett the Billionaire Oracle of Omaha Dies at 96");
  });

  test("a page's video is read from yt-dlp's description; lists, live streams and unusable lengths are left out", () => {
    const meta = { id: "abc", title: "Wind  turbines at sea", duration: 42, thumbnail: "https://i.example/t.jpg", uploader: "Ana Films", webpage_url: "https://www.youtube.com/shorts/abc", width: 1080, height: 1920, license: "Creative Commons Attribution license (reuse allowed)" };
    const c = candidateFrom(meta, "https://www.youtube.com/shorts/abc")!;
    expect(c).toMatchObject({ provider: "web", kind: "video", url: "https://www.youtube.com/shorts/abc", pageUrl: "https://www.youtube.com/shorts/abc", preview: "https://i.example/t.jpg", credit: "Ana Films", title: "Wind turbines at sea", site: "youtube.com", seconds: 42, width: 1080, height: 1920 });
    expect(c.id).toMatch(/^[0-9a-f]{16}$/);
    expect(candidateFrom({ ...meta, uploader: undefined, channel: undefined }, "https://x.example/v")!.credit).toBe("youtube.com");
    expect(candidateFrom({ ...meta, _type: "playlist" }, "u")).toBeUndefined();
    expect(candidateFrom({ ...meta, is_live: true }, "u")).toBeUndefined();
    expect(candidateFrom({ ...meta, duration: 2 }, "u")).toBeUndefined();
    expect(candidateFrom({ ...meta, duration: 3600 }, "u")).toBeUndefined();
    expect(candidateFrom({ ...meta, age_limit: 18 }, "u")).toBeUndefined();
    expect(candidateFrom({ ...meta, webpage_url: "javascript:alert(1)" }, "also-not-a-url")).toBeUndefined();
    expect(candidateFrom(null, "u")).toBeUndefined();
  });

  test("the part is cut without sound; an upright video is set over a blurred copy of itself instead of being cropped", () => {
    const wide = cutArgs({ file: "/w/in.mp4", out: "/w/out.mp4", from: 12.5, seconds: 15 });
    expect(wide.slice(0, 7)).toEqual(["-ss", "12.50", "-t", "15.00", "-i", "/w/in.mp4", "-an"]);
    expect(wide.join(" ")).toContain("scale='min(1920,iw)':-2");
    expect(wide.at(-1)).toBe("/w/out.mp4");
    const tall = cutArgs({ file: "/w/in.mp4", out: "/w/out.mp4", from: 0, seconds: 8, portrait: true }).join(" ");
    expect(tall).toContain("boxblur");
    expect(tall).toContain("overlay=(W-w)/2:0");
    expect(tall).not.toContain("min(1920,iw)");
  });

  test("the request for the best part names the story and the search, and asks for a frame without words", () => {
    const p = pickMomentPrompt({ headline: "Offshore wind grows", text: "New turbines were switched on.", term: "wind turbines", frames: [1, 2, 3] });
    expect(p).toContain("3 numbered frames");
    expect(p).toContain("Offshore wind grows");
    expect(p).toContain('"wind turbines"');
    expect(p).toContain('{"pick": 3}');
  });
});

describe("web video: in an episode", () => {
  test("a show that searches the web gets its clips there first: the best part is cut out, credited by title, maker and site", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets(KEYS);
    expect((await call("PUT", "/api/shows/ai-daily", { webClips: "any" })).status).toBe(200);
    const ep = await run(call);
    expect(ep.status).toBe("posted");
    expect(ep.show!.webClips).toBe("any");
    const got = videos(ep);
    expect(got.length).toBeGreaterThan(0);
    expect(fakeControl.webSearches).toHaveLength(got.length);
    expect(fakeControl.webSearches.every((s) => s.mode === "any")).toBe(true);
    // The web is searched for the story's own headline, not for the stock libraries' plain phrase.
    expect(fakeControl.webSearches.map((s) => s.term).sort()).toEqual(got.map((f) => webPhrase(ep.parts!.find((p) => p.storyId === f.storyId)!.headline)).sort());
    // A fitting web video ends the search for that story: the libraries are not asked.
    expect(fakeControl.footageSearches).toHaveLength(0);
    expect(fakeControl.momentRequests).toHaveLength(got.length);
    expect(fakeControl.momentRequests[0]!.frames).toBe(WEB_FRAMES);
    for (const f of got) {
      expect(f).toMatchObject({ provider: "web", site: "shorts.example", seconds: WEB_PART_SECONDS });
      expect(f.title).toContain("clip");
      // 40 seconds long, 15 kept: frame 4 of 6 starts at 3/5 of the 25 seconds of room.
      expect(f.cut).toEqual({ from: 15, to: 30 });
      expect(fileOf(f.file!).cut).toEqual({ from: 15, seconds: WEB_PART_SECONDS, portrait: false });
      expect(f.from).toBeGreaterThan(0);
      // The whole download and the frames are not kept.
      expect(existsSync(`${f.file}.web.mp4`)).toBe(false);
    }
    const description = fakeControl.youtubeUploads[0]!.description;
    expect(description).toContain(`Video "${got[0]!.title}" by ${got[0]!.credit} on shorts.example: ${got[0]!.pageUrl}`);
    const page = (await call("GET", `/episodes/${ep.id}`)).text;
    expect(page).toContain("shorts.example");
    expect(page).toContain("of the original");
  });

  test("an upright short is set in the wide frame, a short clip is kept whole, and no picked frame means the middle part", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets(KEYS);
    await call("PUT", "/api/shows/ai-daily", { webClips: "reuse" });
    fakeControl.webPortrait = true;
    fakeControl.momentPick = "none";
    let ep = await run(call);
    expect(fakeControl.webSearches.every((s) => s.mode === "reuse")).toBe(true);
    let f = videos(ep)[0]!;
    expect(f.site).toBe("commons.example");
    expect(fileOf(f.file!).cut).toEqual({ from: 12.5, seconds: WEB_PART_SECONDS, portrait: true });

    const t = await fresh({}, { mode: "transparent" });
    await store.saveSecrets(KEYS);
    await t.call("PUT", "/api/shows/ai-daily", { webClips: "any" });
    fakeControl.webSeconds = 9;
    ep = await run(t.call);
    f = videos(ep)[0]!;
    expect(f.cut).toEqual({ from: 0, to: 9 });
    expect(fakeControl.momentRequests).toHaveLength(0);
  });

  test("a web video that cannot be downloaded, or a web with nothing fitting, falls back to the stock libraries", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets(KEYS);
    await call("PUT", "/api/shows/ai-daily", { webClips: "any" });
    fakeControl.webDownloadFails = true;
    let ep = await run(call);
    expect(ep.status).toBe("posted");
    expect(videos(ep).length).toBeGreaterThan(0);
    expect(videos(ep).every((f) => f.provider === "pexels" && !f.cut)).toBe(true);

    const t = await fresh({}, { mode: "transparent" });
    await store.saveSecrets(KEYS);
    await t.call("PUT", "/api/shows/ai-daily", { webClips: "any" });
    fakeControl.webNone = true;
    ep = await run(t.call);
    expect(fakeControl.webSearches.length).toBeGreaterThan(0);
    expect(videos(ep).every((f) => f.provider === "pexels")).toBe(true);
  });

  test("without a Venice key, or with the show's switch off, the web is not searched", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: KEYS.pexelsKey });
    await call("PUT", "/api/shows/ai-daily", { webClips: "any" });
    let ep = await run(call);
    expect(ep.status).toBe("posted");
    expect(fakeControl.webSearches).toHaveLength(0);
    expect(videos(ep).every((f) => f.provider === "pexels")).toBe(true);

    const t = await fresh({}, { mode: "transparent" });
    await store.saveSecrets(KEYS);
    ep = await run(t.call);
    expect(fakeControl.webSearches).toHaveLength(0);
    expect(videos(ep).every((f) => f.provider === "pexels")).toBe(true);
  });

  test("the web alone is enough: no stock library key is needed", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ veniceKey: KEYS.veniceKey });
    await call("PUT", "/api/shows/ai-daily", { webClips: "any" });
    const ep = await run(call);
    expect(videos(ep).length).toBeGreaterThan(0);
    expect(videos(ep).every((f) => f.provider === "web")).toBe(true);
  });

  test("a story's options list the web's results first, and one can be chosen at the clips stop", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets(KEYS);
    await call("PUT", "/api/shows/ai-daily", { webClips: "any" });
    let ep = await run(call, { stepByStep: true });
    for (let i = 0; i < 2; i++) {
      await call("POST", `/api/episodes/${ep.id}/continue`, {});
      await waitIdle();
    }
    ep = (await episode(call, ep.id)).episode;
    expect(ep.pausedAt).toBe("clips");
    const n = ep.parts!.findIndex((p) => p.storyId === ep.footage!.find((f) => f.kind === "none")!.storyId) + 1;
    const o = (await call("GET", `/api/episodes/${ep.id}/clips/${n}?q=robot`)).json.options;
    expect(o.libraries).toEqual(["web", "pexels"]);
    expect(o.candidates.map((c: any) => c.provider)).toEqual(["web", "web", "web", "pexels", "pexels", "pexels"]);
    expect(o.pick.provider).toBe("web");
    const page = (await call("GET", `/episodes/${ep.id}/clips/${n}?q=robot`)).text;
    expect(page).toContain("the web (through Venice)");
    expect(page).toContain('data-testid="web-note"');
    expect(page).toContain("the best 15 seconds are cut out");
    // Without a typed phrase the web is searched for the headline, and a site that turned the server away is named.
    fakeControl.webNote = "YouTube turns this server away (it asks for a sign-in), so the 2 videos found there could not be used";
    const plain = (await call("GET", `/api/episodes/${ep.id}/clips/${n}`)).json.options;
    expect(plain.webTerm).toBe(webPhrase(ep.parts![n - 1]!.headline));
    expect(plain.term).not.toBe(plain.webTerm);
    expect(plain.problems).toContain(fakeControl.webNote);
    const plainPage = (await call("GET", `/episodes/${ep.id}/clips/${n}`)).text;
    expect(plainPage).toContain("YouTube turns this server away");
    expect(plainPage).toContain(`name="term" value="${plain.webTerm}"`);
    fakeControl.webNote = "";
    // Photos are not searched on the web.
    expect((await call("GET", `/api/episodes/${ep.id}/clips/${n}?q=robot&kind=photo`)).json.options.libraries).toEqual(["pexels"]);
    const chosen = await call("PUT", `/api/episodes/${ep.id}/clips/${n}`, { provider: "web", id: o.candidates[1].id, kind: "video", term: "robot" });
    expect(chosen.status).toBe(200);
    expect((await call("PUT", `/api/episodes/${ep.id}/clips/${n}`, { provider: "web", id: "made-up", kind: "video", term: "robot" })).status).toBe(409);
    ep = (await episode(call, ep.id)).episode;
    expect(ep.footage!.find((f) => f.storyId === ep.parts![n - 1]!.storyId)).toMatchObject({ kind: "video", provider: "web", pageUrl: o.candidates[1].pageUrl, chosenBy: "you", cut: { from: 15, to: 30 } });
  });

  test("the show's page has the switch and says what each choice means", async () => {
    const { call } = await fresh();
    const page = (await call("GET", "/shows/ai-daily/settings")).text;
    expect(page).toContain('data-testid="web-clips"');
    expect(page).toContain("copyright claims or strikes");
  });
});
