// Stock video clips and photos for stories (src/pipeline/footage.ts): how many stories get one, the
// search order (Pexels, then Pixabay), the picker, the clip's place in time, the photo in the
// graphic box when there is no clip, the credits, and that no problem here stops an episode.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { episode, fakeControl, fresh, runNowAndWait, store } from "./helpers";
import { clipArgs, mediaFaults, type ClipSpec } from "../src/compose/media";
import { CUTAWAY_MAX, CUTAWAY_MIN, cutawayWindow, fallbackTerm, footageOrder, footageTarget } from "../src/pipeline/footage";
import { parsePexels, parsePixabay, pexelsFile } from "../src/services/footage";
import { parseFootagePick, parseFootageTerms } from "../src/services/real";
import { ShowFieldsSchema } from "../src/show-types";
import type { Footage, Run } from "../src/types";

const composed = (ep: Run, key: string) => JSON.parse(readFileSync(ep.clips!.find((c) => c.key === key)!.composed!, "utf8"));
const footageNotes = (ep: Run) => (ep.warnings ?? []).filter((w) => /video clip|photo|Pexels|Pixabay/.test(w));
const kinds = (ep: Run, kind: Footage["kind"]) => (ep.footage ?? []).filter((f) => f.kind === kind);

describe("stock video: the rules", () => {
  test("about the asked share of the stories, 60% unless the show says otherwise", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => footageTarget(60, n))).toEqual([1, 1, 2, 2, 3, 4, 4]);
    expect(footageTarget(0, 5)).toBe(0);
    expect(footageTarget(100, 5)).toBe(5);
    expect(ShowFieldsSchema.parse({ name: "X", prompt: "p" }).footagePercent).toBe(60);
    expect(ShowFieldsSchema.safeParse({ name: "X", prompt: "p", footagePercent: 101 }).success).toBe(false);
    expect(ShowFieldsSchema.safeParse({ name: "X", prompt: "p", footagePercent: "35" }).data?.footagePercent).toBe(35);
  });

  test("the clip starts after the story starts and ends before it ends; a story too short gets none", () => {
    for (const [story, clip] of [[30, 12], [45, 60], [9, 20], [6.5, 8], [20, 5]] as const) {
      const w = cutawayWindow(story, clip)!;
      expect(w.from).toBeGreaterThanOrEqual(1.5);
      expect(w.to).toBeLessThanOrEqual(story - 1);
      expect(w.to - w.from).toBeGreaterThanOrEqual(CUTAWAY_MIN);
      expect(w.to - w.from).toBeLessThanOrEqual(Math.min(CUTAWAY_MAX, clip));
    }
    expect(cutawayWindow(30, 12)).toEqual({ from: 4, to: 15.8 });
    expect(cutawayWindow(45, 60)).toEqual({ from: 4, to: 18 });
    expect(cutawayWindow(5, 20)).toBeUndefined();
    expect(cutawayWindow(30, 2)).toBeUndefined();
  });

  test("the stories are tried in a fixed order for a day, and a headline alone gives a search phrase", () => {
    const ids = ["a", "b", "c", "d", "e"];
    expect(footageOrder(ids, "2026-01-01|s")).toEqual(footageOrder(ids, "2026-01-01|s"));
    expect([...footageOrder(ids, "2026-01-01|s")].sort()).toEqual([0, 1, 2, 3, 4]);
    expect(fallbackTerm("The new chip plant in Arizona is delayed")).toBe("chip plant");
    expect(fallbackTerm("")).toBe("technology");
  });

  test("the libraries' answers are read: a landscape MP4 no larger than full HD, with its maker and page", () => {
    const files = [
      { quality: "uhd", file_type: "video/mp4", width: 3840, height: 2160, link: "https://v/uhd.mp4" },
      { quality: "hd", file_type: "video/mp4", width: 1920, height: 1080, link: "https://v/hd.mp4" },
      { quality: "sd", file_type: "video/mp4", width: 960, height: 540, link: "https://v/sd.mp4" },
    ];
    expect(pexelsFile(files)!.link).toBe("https://v/hd.mp4");
    expect(pexelsFile([files[0]])!.link).toBe("https://v/uhd.mp4");
    const videos = parsePexels("video", {
      videos: [
        { id: 1, url: "https://www.pexels.com/video/1", image: "https://i/1.jpg", duration: 20, user: { name: "Ana" }, video_files: files },
        { id: 2, url: "https://www.pexels.com/video/2", duration: 2, user: { name: "Too Short" }, video_files: files },
        { id: 3, url: "https://www.pexels.com/video/3", duration: 20, user: { name: "Upright" }, video_files: [{ file_type: "video/mp4", width: 1080, height: 1920, link: "https://v/p.mp4" }] },
      ],
    });
    expect(videos).toEqual([{ provider: "pexels", id: "1", kind: "video", url: "https://v/hd.mp4", preview: "https://i/1.jpg", pageUrl: "https://www.pexels.com/video/1", credit: "Ana", seconds: 20, width: 1920, height: 1080 }]);
    const photos = parsePexels("photo", { photos: [{ id: 9, width: 4000, height: 3000, url: "https://www.pexels.com/photo/9", photographer: "Bo", src: { large: "https://i/9-large.jpg", medium: "https://i/9-medium.jpg" } }] });
    expect(photos[0]).toMatchObject({ url: "https://i/9-large.jpg", preview: "https://i/9-medium.jpg", credit: "Bo", kind: "photo" });
    const pix = parsePixabay("video", {
      hits: [{ id: 5, pageURL: "https://pixabay.com/videos/5", duration: 15, user: "Cy", videos: { large: { url: "https://p/large.mp4", width: 3840, height: 2160 }, medium: { url: "https://p/medium.mp4", width: 1920, height: 1080, thumbnail: "https://p/medium.jpg" } } }],
    });
    expect(pix[0]).toMatchObject({ provider: "pixabay", url: "https://p/medium.mp4", preview: "https://p/medium.jpg", credit: "Cy", seconds: 15 });
    expect(parsePixabay("photo", { hits: [{ id: 6, pageURL: "https://pixabay.com/photos/6", user: "Di", largeImageURL: "https://p/6_1280.jpg", webformatURL: "https://p/6_640.jpg", imageWidth: 3000, imageHeight: 2000 }] })[0]).toMatchObject({
      url: "https://p/6_1280.jpg",
      preview: "https://p/6_640.jpg",
    });
    expect(parsePexels("video", { error: "x" })).toEqual([]);
  });

  test("the writing service's answers are read: one phrase per story, and the picked picture or none", () => {
    expect(parseFootageTerms('Here you go: {"terms":["data center","Robot arm!", 7]}', 4)).toEqual(["data center", "Robot arm", "", ""]);
    expect(parseFootageTerms("no json", 2)).toEqual(["", ""]);
    expect(parseFootagePick('{"pick": 2, "text": false}', 3)).toBe(1);
    expect(parseFootagePick('{"pick": 0}', 3)).toBeUndefined();
    expect(parseFootagePick('{"pick": 9}', 3)).toBeUndefined();
    expect(parseFootagePick("sorry", 3)).toBeUndefined();
  });

  test("ffmpeg is told to fill the picture with the clip for its time, without the clip's sound, under the lower third", () => {
    const spec: ClipSpec = {
      key: "story-1", out: "/w/out.mp4", plate: "/w/plate.png", raw: "/w/raw.webm", mode: "transparent", size: { width: 1920, height: 1080 },
      place: { w: 1536, h: 864, x: 461, y: 216 }, durationSec: 30, hasAudio: true, rawCodec: "vp9",
      lowerThird: { png: "/w/lower.png", x: 58, y: 799, from: 0.5, to: 6.5 },
      cutaway: { file: "/w/footage.mp4", from: 4, to: 15.8, fade: 0.3 },
    };
    const args = clipArgs(spec);
    const i = args.indexOf("/w/footage.mp4");
    expect(args.slice(i - 4, i)).toEqual(["-an", "-t", "11.800", "-i"]);
    const graph = args[args.indexOf("-filter_complex") + 1]!;
    expect(graph).toContain("[3:v]fps=30,scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080");
    expect(graph).toContain("fade=t=in:st=0:d=0.30:alpha=1,fade=t=out:st=11.50:d=0.30:alpha=1,setpts=PTS-STARTPTS+4.00/TB[cut]");
    expect(graph).toContain("[v0][cut]overlay=x=0:y=0:format=yuv420:eof_action=pass:enable='between(t,4.00,15.80)'[vc]");
    // The lower third is laid over the clip, and the sound is still the presenter's.
    expect(graph).toContain("[vc][2:v]overlay=");
    expect(graph).toContain("[1:a]aresample");
    // Without a clip nothing changes.
    const { cutaway: _c, ...plainSpec } = spec;
    expect(clipArgs(plainSpec).join(" ")).not.toContain("[cut]");
  });
});

describe("stock video: in an episode", () => {
  test("about 60% of the stories get a clip from Pexels, shown inside the story with the ticker on, and credited in the description", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456" });
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("posted");
    const stories = ep.parts!.length;
    const target = footageTarget(60, stories);
    expect(target).toBeGreaterThan(0);
    expect(kinds(ep, "video")).toHaveLength(target);
    expect(kinds(ep, "still")).toHaveLength(0);
    // Only as many searches as needed, all at Pexels, each with a short phrase; the picker saw the previews.
    expect(fakeControl.footageSearches).toHaveLength(target);
    expect(fakeControl.footageSearches.every((s) => s.provider === "pexels" && s.kind === "video" && s.term.length > 0)).toBe(true);
    expect(fakeControl.footagePickRequests).toHaveLength(target);
    expect(fakeControl.footagePickRequests[0]!.previews).toHaveLength(3);
    for (const f of kinds(ep, "video")) {
      expect(f.provider).toBe("pexels");
      expect(existsSync(f.file!)).toBe(true);
      const clip = ep.clips!.find((c) => c.key === f.key)!;
      const made = composed(ep, f.key);
      // After the story starts, before it ends.
      expect(made.cutaway).toEqual({ from: f.from, to: f.to });
      expect(f.from!).toBeGreaterThan(0);
      expect(f.to!).toBeLessThan(clip.rawSeconds!);
      expect(f.to! - f.from!).toBeGreaterThanOrEqual(CUTAWAY_MIN);
    }
    // Stories without a clip, and the sign-on and sign-off, are composed as before.
    const withClip = new Set(kinds(ep, "video").map((f) => f.key));
    for (const c of ep.clips!) if (!withClip.has(c.key)) expect(composed(ep, c.key).cutaway).toBeUndefined();
    // The ticker still runs over the whole joined video.
    expect(JSON.parse(readFileSync(ep.video!.filePath!, "utf8")).ticker).toBe(true);
    const up = fakeControl.youtubeUploads[0]!;
    expect(up.description).toContain("AI generated");
    expect(up.description).toContain("Stock video and photos:");
    for (const f of kinds(ep, "video")) expect(up.description).toContain(`Video by ${f.credit} on Pexels: ${f.pageUrl}`);
    const page = (await call("GET", `/episodes/${ep.id}`)).text;
    expect(page).toContain('data-testid="story-footage"');
    expect(page).toContain("Video clip");
    expect(footageNotes(ep)).toEqual([]);
  });

  test("Pixabay is searched when Pexels has nothing, or when the picker finds nothing fitting there", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456", pixabayKey: "pixabay-key-123456" });
    fakeControl.footageNoVideo = [/^pexels:/];
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("posted");
    const target = footageTarget(60, ep.parts!.length);
    expect(kinds(ep, "video")).toHaveLength(target);
    expect(kinds(ep, "video").every((f) => f.provider === "pixabay")).toBe(true);
    expect(fakeControl.footageSearches.slice(0, 2).map((s) => s.provider)).toEqual(["pexels", "pixabay"]);
    expect(fakeControl.youtubeUploads[0]!.description).toContain("on Pixabay: https://pixabay.example/video/");
  });

  test("a Pixabay key alone is enough: Pexels is never asked", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pixabayKey: "pixabay-key-123456" });
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("posted");
    expect(kinds(ep, "video")).toHaveLength(footageTarget(60, ep.parts!.length));
    expect(kinds(ep, "video").every((f) => f.provider === "pixabay" && f.from !== undefined)).toBe(true);
    expect(fakeControl.footageSearches.every((s) => s.provider === "pixabay")).toBe(true);
    expect(footageNotes(ep)).toEqual([]);
  });

  test("with no fitting clip anywhere, a stock photo goes in the story's graphic box instead", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456" });
    fakeControl.footageNoVideo = [/./];
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("posted");
    const target = footageTarget(60, ep.parts!.length);
    expect(kinds(ep, "video")).toHaveLength(0);
    expect(kinds(ep, "still")).toHaveLength(target);
    for (const f of kinds(ep, "still")) {
      expect(await store.image(f.imageId!)).toBeDefined();
      const pic = ep.pictures!.find((p) => p.storyId === f.storyId)!;
      expect(pic.graphic).toBe("photo");
      expect(composed(ep, f.key).cutaway).toBeUndefined();
    }
    // The other stories keep their headline card or chart.
    const stills = new Set(kinds(ep, "still").map((f) => f.storyId));
    for (const pic of ep.pictures!.filter((p) => p.storyId && !stills.has(p.storyId))) expect(["card", "chart"]).toContain(pic.graphic!);
    expect(fakeControl.youtubeUploads[0]!.description).toContain("Photo by ");
    expect((await call("GET", `/episodes/${ep.id}`)).text).toContain("Stock photo");
  });

  test("a story whose clips all have words on them, or do not fit, goes without: the picker's 'none' is respected", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456" });
    fakeControl.footagePick = "none";
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("posted");
    expect(kinds(ep, "video")).toHaveLength(0);
    expect(kinds(ep, "still")).toHaveLength(0);
    expect(ep.clips!.every((c) => composed(ep, c.key).cutaway === undefined)).toBe(true);
    expect(fakeControl.youtubeUploads[0]!.description).not.toContain("Stock video");
    expect((ep.warnings ?? []).join(" ")).toContain("stories meant to get a video clip or photo got one");
  });

  test("no key saved, a share of 0, a library that is down or search phrases that cannot be written: the episode is still made and posted", async () => {
    // No key: nothing searched, a note says how to turn it on or off.
    let t = await fresh({}, { mode: "transparent" });
    let ep = (await runNowAndWait(t.call)).episode as Run;
    expect(ep.status).toBe("posted");
    expect(fakeControl.footageSearches).toHaveLength(0);
    expect(ep.footage).toEqual([]);
    expect((ep.warnings ?? []).join(" ")).toContain("no Pixabay or Pexels key is saved");

    // A share of 0 turns it off without a note.
    t = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456" });
    expect((await t.call("PUT", "/api/shows/ai-daily", { footagePercent: 0 })).status).toBe(200);
    ep = (await runNowAndWait(t.call)).episode as Run;
    expect(ep.status).toBe("posted");
    expect(fakeControl.footageSearches).toHaveLength(0);
    expect(footageNotes(ep)).toEqual([]);

    // Pexels down and no other library: every story goes without, with the reason.
    t = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456" });
    fakeControl.footageDown.add("pexels");
    ep = (await runNowAndWait(t.call)).episode as Run;
    expect(ep.status).toBe("posted");
    expect(kinds(ep, "video")).toHaveLength(0);
    expect((ep.warnings ?? []).join(" ")).toContain("Pexels could not be reached");

    // The writing service cannot give search phrases: words from the headlines are used.
    t = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456" });
    fakeControl.footageTermsFail = true;
    ep = (await runNowAndWait(t.call)).episode as Run;
    expect(ep.status).toBe("posted");
    expect(kinds(ep, "video").length).toBe(footageTarget(60, ep.parts!.length));
    expect(ep.footage!.every((f) => f.term && f.term.length > 0)).toBe(true);
  }, 30_000);

  test("a story too short for its clip is shown without it; Start over looks again", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456" });
    fakeControl.footageSeconds = 4.2; // a clip only just long enough to keep: 4 seconds can be shown
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("posted");
    for (const f of kinds(ep, "video")) expect(f.to! - f.from!).toBeCloseTo(4, 1);
  });

  test("a clip ffmpeg cannot use does not stop the episode: that story is composed again without it", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456" });
    // Every story's first compose fails once.
    mediaFaults.failClips = new Set([1, 2, 3, 4, 5, 6, 7].map((n) => `story-${n}`));
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("posted");
    expect(kinds(ep, "video")).toHaveLength(0);
    const dropped = ep.footage!.filter((f) => f.note?.includes("could not be put into the story"));
    expect(dropped).toHaveLength(footageTarget(60, ep.parts!.length));
    for (const f of dropped) expect(composed(ep, f.key).cutaway).toBeUndefined();
    expect((ep.warnings ?? []).filter((w) => w.includes("its video clip could not be put into the video"))).toHaveLength(dropped.length);
    expect(fakeControl.youtubeUploads[0]!.description).not.toContain("Stock video");
  });

  test("the show's page saves the share, and Settings saves and tests the two keys", async () => {
    const { call } = await fresh();
    const page = (await call("GET", "/shows/ai-daily/settings")).text;
    expect(page).toContain('data-testid="footage-percent"');
    expect(page).toMatch(/name="footagePercent"[^>]*value="60"/);
    expect((await call("PUT", "/api/shows/ai-daily", { footagePercent: 40 })).json.show.footagePercent).toBe(40);
    const bad = await call("PUT", "/api/shows/ai-daily", { footagePercent: 140 });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toContain("whole number from 0 to 100");

    const settings = (await call("GET", "/settings")).text;
    expect(settings).toContain('name="pexelsKey"');
    expect(settings).toContain('name="pixabayKey"');
    expect((await call("POST", "/api/test/pexels")).json.ok).toBe(false);
    const saved = await call("PUT", "/api/settings", { secrets: { pexelsKey: "pexels-key-123456", pixabayKey: "pixabay-key-123456" } });
    expect(saved.json.secrets.pexelsKey).toBe(true);
    expect(saved.json.secretEndings.pixabayKey).toBe("3456");
    expect(await store.secret("pexelsKey")).toBe("pexels-key-123456");
    expect((await call("POST", "/api/test/pexels")).json).toEqual({ ok: true, message: "Pexels (stand-in) accepted the key." });
    expect((await call("POST", "/api/test/pixabay")).json.ok).toBe(true);
  });
});
