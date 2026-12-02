// Step-by-step episodes (a run that stops for the owner's approval after the stories, the script,
// the video clips and the pictures, before HeyGen is asked for anything) and a story's video clip
// options page (what the libraries find, with nothing made).
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { episode, fakeControl, fresh, store, waitIdle } from "./helpers";
import type { Run } from "../src/types";

type Call = Awaited<ReturnType<typeof fresh>>["call"];

async function startSteps(call: Call) {
  const r = await call("POST", "/api/runs", { stepByStep: true });
  expect(r.status).toBe(202);
  await waitIdle();
  return (await episode(call, r.json.episode.id)).episode as Run;
}
async function approve(call: Call, id: string, body: Record<string, unknown> = {}) {
  const r = await call("POST", `/api/episodes/${id}/continue`, body);
  expect(r.status).toBe(200);
  await waitIdle();
  return (await episode(call, id)).episode as Run;
}
const heygenAsked = () => fakeControl.clipRequests.length + fakeControl.heygenRequests.length;

describe("step by step", () => {
  test("the episode stops after the stories, the script, the clips and the pictures; HeyGen is asked only after the last approval", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456" });

    let ep = await startSteps(call);
    expect([ep.status, ep.pausedAt]).toEqual(["paused", "stories"]);
    expect(ep.chosen!.length).toBeGreaterThan(0);
    expect(ep.script).toBeUndefined();
    expect(fakeControl.writeRequests).toHaveLength(0);
    expect((await episode(call, ep.id)).actions).toMatchObject({ continue: true, startOver: true, approve: false });
    const page = (await call("GET", `/episodes/${ep.id}`)).text;
    expect(page).toContain('data-testid="paused"');
    expect(page).toContain("Step 1 of 4");

    ep = await approve(call, ep.id);
    expect([ep.status, ep.pausedAt]).toEqual(["paused", "script"]);
    expect(ep.parts!.length).toBeGreaterThan(0);
    expect(ep.pictures).toBeUndefined();
    expect(fakeControl.footageSearches).toHaveLength(0);

    ep = await approve(call, ep.id);
    expect([ep.status, ep.pausedAt]).toEqual(["paused", "clips"]);
    expect(ep.footage!.some((f) => f.kind === "video")).toBe(true);
    expect(ep.pictures!.every((p) => !p.imageId)).toBe(true);

    ep = await approve(call, ep.id);
    expect([ep.status, ep.pausedAt]).toEqual(["paused", "presenter"]);
    expect(ep.pictures!.every((p) => p.imageId)).toBe(true);
    expect(heygenAsked()).toBe(0);

    // The finished video waits for review even though the app is live and posts by itself.
    ep = await approve(call, ep.id);
    expect(ep.status).toBe("review");
    expect(heygenAsked()).toBeGreaterThan(0);
    expect(fakeControl.youtubeUploads).toHaveLength(0);
    expect(ep.approvedSteps).toEqual(["stories", "script", "clips", "presenter"]);
    await call("POST", `/api/episodes/${ep.id}/approve`, { confirm: true });
    await waitIdle();
    expect((await episode(call, ep.id)).episode.status).toBe("posted");
  });

  test("a run started without it never stops, and Continue is refused for it", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    const r = await call("POST", "/api/runs", {});
    await waitIdle();
    const ep = (await episode(call, r.json.episode.id)).episode as Run;
    expect(ep.status).toBe("posted");
    expect(ep.history.some((h) => h.status === "paused")).toBe(false);
    expect((await call("POST", `/api/episodes/${ep.id}/continue`, {})).status).toBe(409);
  });

  test("the script can be edited at its stop without anything being made, and Run now opens the waiting episode", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    let ep = await approve(call, (await startSteps(call)).id);
    expect(ep.pausedAt).toBe("script");
    const blocks = ep.script!.split(/\n---\n/);
    blocks[0] = "These are my own words for the first story. They replace what was written. Nothing else changes. That is all.";
    const saved = await call("PUT", `/api/episodes/${ep.id}/script`, { script: blocks.join("\n---\n") });
    expect(saved.status).toBe(200);
    ep = (await episode(call, ep.id)).episode;
    expect([ep.status, ep.pausedAt]).toEqual(["paused", "script"]);
    expect(ep.parts![0]!.text).toContain("my own words");
    expect(heygenAsked()).toBe(0);
    // Run now for the same show opens this episode rather than starting a second one.
    const again = await call("POST", "/api/runs", {});
    expect(again.json.episode.id).toBe(ep.id);
    // The edited words are what the presenter is asked to say.
    ep = await approve(call, ep.id, { finish: true });
    expect(ep.status).toBe("posted");
    expect(fakeControl.clipRequests.some((c) => c.script.includes("my own words"))).toBe(true);
  });

  test("Approve and finish makes the rest without stopping; the page's form does the same as the API", async () => {
    const { call, app, cookie } = await fresh({}, { mode: "transparent" });
    const first = await app.request("/run-now", { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: "stepByStep=1" });
    expect(first.status).toBe(303);
    await waitIdle();
    const id = first.headers.get("location")!.split("/").pop()!;
    expect((await episode(call, id)).episode.pausedAt).toBe("stories");
    const go = await app.request(`/episodes/${id}/continue`, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: "finish=1" });
    expect(go.status).toBe(303);
    await waitIdle();
    const ep = (await episode(call, id)).episode as Run;
    expect(ep.status).toBe("posted");
    expect(ep.stepByStep).toBeUndefined();
  });

  test("Start over from a stop begins again and stops at the stories again", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    let ep = await approve(call, (await startSteps(call)).id);
    expect(ep.pausedAt).toBe("script");
    expect((await call("POST", `/api/episodes/${ep.id}/start-over`)).status).toBe(200);
    await waitIdle();
    ep = (await episode(call, ep.id)).episode;
    expect([ep.status, ep.pausedAt, ep.approvedSteps]).toEqual(["paused", "stories", undefined]);
  });

  test("an avatar filmed on HeyGen's own background has no clips stop", async () => {
    const { call } = await fresh({}, { mode: "fallback" });
    let ep = await approve(call, (await approve(call, (await startSteps(call)).id)).id);
    expect([ep.status, ep.pausedAt]).toEqual(["paused", "presenter"]);
    expect(heygenAsked()).toBe(0);
    ep = await approve(call, ep.id);
    expect(ep.status).toBe("review");
  });
});

describe("video clip options for a story", () => {
  test("a written story's options are shown from every library, with the app's pick, and nothing is made or sent to HeyGen", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456", pixabayKey: "pixabay-key-123456" });
    const ep = await approve(call, (await startSteps(call)).id);
    expect(ep.pausedAt).toBe("script");
    const r = await call("GET", `/api/episodes/${ep.id}/clips/1`);
    expect(r.status).toBe(200);
    const o = r.json.options;
    expect(o.term.length).toBeGreaterThan(0);
    expect(o.libraries).toEqual(["pexels", "pixabay"]);
    expect(o.candidates).toHaveLength(6);
    expect(o.pick).toEqual({ provider: "pexels", id: o.candidates[0].id });
    // The picker is asked once, for the first library with results.
    expect(fakeControl.footagePickRequests).toHaveLength(1);
    expect(o.canChoose).toBe(false);
    // The owner's own phrase, and photos.
    const mine = (await call("GET", `/api/episodes/${ep.id}/clips/2?q=${encodeURIComponent("city skyline")}&kind=photo`)).json.options;
    expect(mine.term).toBe("city skyline");
    expect(mine.candidates.every((c: any) => c.kind === "photo")).toBe(true);
    const page = (await call("GET", `/episodes/${ep.id}/clips/1`)).text;
    expect(page).toContain('data-testid="clip-candidate"');
    expect(page).toContain('data-testid="app-pick"');
    expect(page).toContain('data-testid="choose-blocked"');
    expect(page).not.toContain('data-testid="use-clip"');
    // Nothing changed on the episode.
    const after = (await episode(call, ep.id)).episode as Run;
    expect([after.status, after.pausedAt, after.footage]).toEqual(["paused", "script", undefined]);
    expect(heygenAsked()).toBe(0);
    expect((await call("PUT", `/api/episodes/${ep.id}/clips/1`, { provider: "pexels", id: o.candidates[1].id, term: o.term })).status).toBe(409);
    expect((await call("GET", `/api/episodes/${ep.id}/clips/99`)).status).toBe(404);
  });

  test("a finished episode's stories can be looked at too, and an episode without a script says so", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456" });
    const r = await call("POST", "/api/runs", {});
    await waitIdle();
    const id = r.json.episode.id;
    const o = (await call("GET", `/api/episodes/${id}/clips/1`)).json.options;
    expect(o.candidates).toHaveLength(3);
    expect(o.canChoose).toBe(false);
    const page = (await call("GET", `/episodes/${id}`)).text;
    expect(page).toContain('data-testid="clip-choices"');
    const early = await startStepsOther(call);
    const none = await call("GET", `/api/episodes/${early}/clips/1`);
    expect(none.status).toBe(409);
    expect(none.json.error).toContain("not written yet");
  });

  test("without a library key the page says what to do", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    const ep = await approve(call, (await startSteps(call)).id);
    const o = (await call("GET", `/api/episodes/${ep.id}/clips/1`)).json.options;
    expect(o.candidates).toEqual([]);
    expect(o.problems[0]).toContain("No Pixabay or Pexels key");
  });

  test("at the clips stop another clip, a photo or none can be chosen, and the episode is made with the choice", async () => {
    const { call, app, cookie } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456" });
    let ep = await approve(call, (await approve(call, (await startSteps(call)).id)).id);
    expect(ep.pausedAt).toBe("clips");
    const numberOf = (f: { storyId: string }) => ep.parts!.findIndex((p) => p.storyId === f.storyId) + 1;
    const withVideo = ep.footage!.filter((f) => f.kind === "video");
    const without = ep.footage!.find((f) => f.kind === "none")!;
    expect(withVideo.length).toBeGreaterThan(0);
    expect(without).toBeDefined();

    // Another clip for a story that has one.
    const a = numberOf(withVideo[0]!);
    const o = (await call("GET", `/api/episodes/${ep.id}/clips/${a}?q=${encodeURIComponent("server room")}`)).json.options;
    expect(o.canChoose).toBe(true);
    const chosen = await call("PUT", `/api/episodes/${ep.id}/clips/${a}`, { provider: "pexels", id: o.candidates[2].id, kind: "video", term: "server room" });
    expect(chosen.status).toBe(200);
    // A photo for a story that had nothing, through the page's form.
    const b = numberOf(without);
    const photos = (await call("GET", `/api/episodes/${ep.id}/clips/${b}?kind=photo&q=robot`)).json.options;
    const form = new URLSearchParams({ provider: "pexels", clip: photos.candidates[0].id, kind: "photo", term: "robot" });
    const posted = await app.request(`/episodes/${ep.id}/clips/${b}`, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
    expect(posted.status).toBe(303);
    expect(decodeURIComponent(posted.headers.get("location")!)).toContain("now has the photo");
    // A result that the library does not have is refused, and so is an address of the caller's own.
    expect((await call("PUT", `/api/episodes/${ep.id}/clips/${a}`, { provider: "pexels", id: "made-up", kind: "video", term: "server room", url: "https://evil.example/x.mp4" })).status).toBe(409);
    expect((await call("PUT", `/api/episodes/${ep.id}/clips/${a}`, { provider: "pixabay", id: "x", kind: "video", term: "server room" })).status).toBe(400);

    ep = (await episode(call, ep.id)).episode;
    const fa = ep.footage!.find((f) => numberOf(f) === a)!;
    const fb = ep.footage!.find((f) => numberOf(f) === b)!;
    expect(fa).toMatchObject({ kind: "video", term: "server room", chosenBy: "you", pageUrl: o.candidates[2].pageUrl });
    expect(existsSync(fa.file!)).toBe(true);
    expect(fb).toMatchObject({ kind: "still", term: "robot", chosenBy: "you" });
    expect(fb.imageId).toBeTruthy();
    const page = (await call("GET", `/episodes/${ep.id}/clips/${a}?q=${encodeURIComponent("server room")}`)).text;
    expect(page).toContain('data-testid="use-clip"');
    expect(page).toContain('data-testid="in-use"');
    expect(page).toContain('data-testid="use-none"');

    // None for another story that had a clip, when there is one.
    const other = withVideo[1];
    if (other) {
      expect((await call("PUT", `/api/episodes/${ep.id}/clips/${numberOf(other)}`, { none: true })).status).toBe(200);
    }
    expect(heygenAsked()).toBe(0);

    ep = await approve(call, ep.id, { finish: true });
    expect(ep.status).toBe("posted");
    const made = ep.footage!.find((f) => numberOf(f) === a)!;
    expect(made.from).toBeGreaterThan(0);
    expect(ep.pictures!.find((p) => p.storyId === fb.storyId)!.graphic).toBe("photo");
    const description = fakeControl.youtubeUploads[0]!.description;
    expect(description).toContain(`Video by ${fa.credit} on Pexels: ${fa.pageUrl}`);
    expect(description).toContain(`Photo by ${fb.credit} on Pexels`);
    if (other) expect(ep.footage!.find((f) => f.storyId === other.storyId)).toMatchObject({ kind: "none", note: "Removed by you." });
  });

  test("a show that asks for no clips still lists its stories at the clips stop, so some can be chosen", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456" });
    expect((await call("PUT", "/api/shows/ai-daily", { footagePercent: 0 })).status).toBe(200);
    const ep = await approve(call, (await approve(call, (await startSteps(call)).id)).id);
    expect(ep.pausedAt).toBe("clips");
    expect(ep.footage!.length).toBe(ep.parts!.length);
    expect(ep.footage!.every((f) => f.kind === "none")).toBe(true);
    expect(fakeControl.footageSearches).toHaveLength(0);
  });
});

describe("swapping a clip while the video waits for review", () => {
  test("another clip, none, or a photo: only that story is composed again, the clips are joined again, and HeyGen is not asked", async () => {
    const { call } = await fresh({ preview: true }, { mode: "transparent" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456" });
    const r = await call("POST", "/api/runs", {});
    await waitIdle();
    const id = r.json.episode.id as string;
    let ep = (await episode(call, id)).episode as Run;
    expect(ep.status).toBe("review");
    const asked = heygenAsked();
    const numberOf = (f: { storyId: string }) => ep.parts!.findIndex((p) => p.storyId === f.storyId) + 1;
    const made = (key: string) => JSON.parse(readFileSync(ep.clips!.find((c) => c.key === key)!.composed!, "utf8"));
    const withVideo = ep.footage!.find((f) => f.kind === "video")!;
    const without = ep.footage!.find((f) => f.kind === "none")!;
    const a = numberOf(withVideo);
    const others = ep.clips!.filter((c) => c.key !== withVideo.key).map((c) => [c.key, c.composeSeconds, c.raw]);
    expect((await call("GET", `/episodes/${id}/clips/${a}`)).text).toContain('data-testid="swap-note"');

    // Another clip.
    const o = (await call("GET", `/api/episodes/${id}/clips/${a}?q=${encodeURIComponent("server room")}`)).json.options;
    expect(o.canChoose).toBe(true);
    const swapped = await call("PUT", `/api/episodes/${id}/clips/${a}`, { provider: "pexels", id: o.candidates[1].id, kind: "video", term: "server room" });
    expect(swapped.status).toBe(200);
    expect(swapped.json.message).toContain("HeyGen is not asked");
    await waitIdle();
    ep = (await episode(call, id)).episode;
    expect(ep.status).toBe("review");
    expect(ep.video).toBeDefined();
    const fa = ep.footage!.find((f) => f.storyId === withVideo.storyId)!;
    expect(fa).toMatchObject({ kind: "video", pageUrl: o.candidates[1].pageUrl, chosenBy: "you" });
    expect(made(fa.key).cutaway).toEqual({ from: fa.from, to: fa.to });
    // The other clips were not composed again, and their presenter clips are the same files.
    expect(ep.clips!.filter((c) => c.key !== fa.key).map((c) => [c.key, c.composeSeconds, c.raw])).toEqual(others);
    expect(heygenAsked()).toBe(asked);

    // None.
    expect((await call("PUT", `/api/episodes/${id}/clips/${a}`, { none: true })).status).toBe(200);
    await waitIdle();
    ep = (await episode(call, id)).episode;
    expect(ep.status).toBe("review");
    expect(made(fa.key).cutaway).toBeUndefined();

    // A photo for a story that had nothing: its scene picture is drawn again with the photo.
    const b = numberOf(without);
    const before = ep.pictures!.find((p) => p.storyId === without.storyId)!;
    expect(before.graphic).not.toBe("photo");
    const photos = (await call("GET", `/api/episodes/${id}/clips/${b}?kind=photo&q=robot`)).json.options;
    expect((await call("PUT", `/api/episodes/${id}/clips/${b}`, { provider: "pexels", id: photos.candidates[0].id, kind: "photo", term: "robot" })).status).toBe(200);
    await waitIdle();
    ep = (await episode(call, id)).episode;
    expect(ep.status).toBe("review");
    const after = ep.pictures!.find((p) => p.storyId === without.storyId)!;
    expect(after.graphic).toBe("photo");
    expect(after.imageId).not.toBe(before.imageId);
    // And the photo taken away again: the headline card or chart is back.
    expect((await call("PUT", `/api/episodes/${id}/clips/${b}`, { none: true })).status).toBe(200);
    await waitIdle();
    ep = (await episode(call, id)).episode;
    expect(ep.pictures!.find((p) => p.storyId === without.storyId)!.graphic).not.toBe("photo");
    expect(heygenAsked()).toBe(asked);

    // Approved: posted once, crediting only what is in the video; then nothing can be chosen any more.
    await call("POST", `/api/episodes/${id}/approve`, { confirm: true });
    await waitIdle();
    ep = (await episode(call, id)).episode;
    expect(ep.status).toBe("posted");
    expect(fakeControl.youtubeUploads).toHaveLength(1);
    expect(fakeControl.youtubeUploads[0]!.description).not.toContain(o.candidates[1].pageUrl);
    expect((await call("PUT", `/api/episodes/${id}/clips/${a}`, { none: true })).status).toBe(409);
  });

  test("a video HeyGen made with its own background has no clips to swap", async () => {
    const { call } = await fresh({ preview: true }, { mode: "fallback" });
    await store.saveSecrets({ pexelsKey: "pexels-key-123456" });
    const r = await call("POST", "/api/runs", {});
    await waitIdle();
    const o = (await call("GET", `/api/episodes/${r.json.episode.id}/clips/1`)).json.options;
    expect(o.canChoose).toBe(false);
    expect(o.whyNot).toContain("own background");
  });
});

/** A second show's step-by-step episode, stopped before its script is written. */
async function startStepsOther(call: Call): Promise<string> {
  const made = await call("POST", "/api/shows", { name: "Second Show", prompt: "News about artificial intelligence." });
  expect(made.status).toBeLessThan(300);
  const showId = made.json.show.id;
  const r = await call("POST", "/api/runs", { stepByStep: true, showId });
  expect(r.status).toBe(202);
  await waitIdle();
  return r.json.episode.id;
}
