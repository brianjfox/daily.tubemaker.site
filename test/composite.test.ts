// Episodes made the composite way on the server (FR-8 to FR-10, FR-24 to FR-27, FR-54 to FR-60,
// FR-63, FR-65, FR-66): presenter-only clips from a stand-in HeyGen, composed and joined by the
// stand-in for ffmpeg (real ffmpeg is checked in compose-ffmpeg.test.ts), and the server's upkeep.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { clock, episode, fakeControl, fresh, runNowAndWait, store, waitIdle } from "./helpers";
import { mediaFaults } from "../src/compose/media";
import { files } from "../src/files/store";
import { tick } from "../src/scheduler";
import { diskControl } from "../src/ops/disk";
import { opsTick } from "../src/jobs/loop";
import { cleanUp } from "../src/ops/cleanup";
import { capabilityOf } from "../src/heygen/presenter";
import type { Run } from "../src/types";

const storyClips = (ep: Run) => ep.clips!.filter((c) => c.kind === "story");

describe("composite episodes", () => {
  test("one presenter clip per sign-on, story and sign-off; composed, joined with the ticker, checked and posted from the server's disk", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("posted");
    expect(ep.mode).toBe("composite");
    expect(ep.presenterMode).toBe("transparent");
    // FR-8, FR-24: sign-on first, one clip per story, sign-off last, each its own HeyGen request.
    const reqs = fakeControl.clipRequests;
    expect(reqs).toHaveLength(ep.parts!.length + 2);
    expect(reqs[0]!.script).toBe("Hello, and welcome to AI Daily.  I'm your host, Brian Fox.");
    expect(reqs.at(-1)!.script).toBe("Thanks for watching AI Daily, and I look forward to seeing you tomorrow");
    expect(reqs.every((r) => r.mode === "transparent" && r.avatarId === "avatar-anna" && r.voiceId === "voice-clear")).toBe(true);
    expect(fakeControl.heygenRequests).toHaveLength(0); // no HeyGen-built scenes
    // Each clip was downloaded, composed and kept with its state.
    expect(ep.clips!.every((c) => c.raw && c.composed && c.heygenState === "completed")).toBe(true);
    expect(storyClips(ep).map((c) => c.headline)).toEqual(ep.parts!.map((p) => p.headline));
    // The final video is on disk at the chosen size; its real length was checked (FR-10).
    expect(ep.video!.filePath).toBe(files.finalPath(ep.id));
    expect(existsSync(ep.video!.filePath!)).toBe(true);
    expect(ep.video!.size).toBe("1920x1080");
    expect(ep.video!.durationSec).toBeGreaterThanOrEqual(60);
    expect(ep.video!.durationSec).toBeLessThanOrEqual(300);
    // Statuses (FR-13): rendering presenter, then composing, then posting.
    const statuses = ep.history.map((h) => h.status);
    expect(statuses.indexOf("rendering")).toBeLessThan(statuses.indexOf("composing"));
    expect(statuses.indexOf("composing")).toBeLessThan(statuses.indexOf("posting"));
    // Uploaded from the file, with the AI label as before and the episode number for the restart check.
    const up = fakeControl.youtubeUploads[0]!;
    expect(up.filePath).toBe(ep.video!.filePath);
    expect(up.runId).toBe(ep.id);
    expect(up.description).toContain("AI generated");
    // The episode page shows each clip's progress.
    const page = (await call("GET", `/episodes/${ep.id}`)).text;
    expect(page).toContain('data-testid="clips"');
    expect(page).toContain("Composed");
  });

  test("720p setting makes a 1280 by 720 video", async () => {
    const { call } = await fresh({ videoSize: "720p" }, { mode: "green" });
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("posted");
    expect(ep.video!.size).toBe("1280x720");
    expect(fakeControl.clipRequests.every((r) => r.mode === "green")).toBe(true);
  });

  test("AC-50: sign-on and sign-off clips are reused on a later day while unchanged; a changed sign-on is made again", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    const first = (await runNowAndWait(call)).episode as Run;
    expect(first.status).toBe("posted");
    const n1 = fakeControl.clipRequests.length;
    clock.advance(86400_000);
    const second = (await runNowAndWait(call)).episode as Run;
    expect(second.status).toBe("posted");
    const asked = fakeControl.clipRequests.slice(n1).map((r) => r.script);
    expect(asked).toHaveLength(second.parts!.length); // stories only
    expect(second.clips!.filter((c) => c.reused).map((c) => c.kind)).toEqual(["sign_on", "sign_off"]);
    // Reused clips cost nothing.
    expect(second.video!.estimatedCost!).toBeLessThan(first.video!.estimatedCost!);
    clock.advance(86400_000);
    expect((await call("PUT", "/api/settings", { signOn: "Good morning, this is AI Daily." })).status).toBe(200);
    const third = (await runNowAndWait(call)).episode as Run;
    const n3 = fakeControl.clipRequests.slice(n1 + asked.length).map((r) => r.script);
    expect(n3[0]).toBe("Good morning, this is AI Daily.");
    expect(third.clips!.filter((c) => c.reused).map((c) => c.kind)).toEqual(["sign_off"]);
  });

  test("AC-49, FR-59: a clip that fails to compose is retried alone; the others are kept; one post", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    mediaFaults.failOnce = false;
    mediaFaults.failClips.add("story-2");
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("failed");
    expect(ep.error!.step).toBe("compose");
    expect(ep.error!.message).toContain("Composing story 2 failed");
    expect(ep.clips!.find((c) => c.key === "story-2")!.composed).toBeUndefined();
    const composedBefore = ep.clips!.filter((c) => c.composed).map((c) => c.key);
    expect(composedBefore).toContain("story-1");
    const requests = fakeControl.clipRequests.length;
    const log = mediaFaults.log.length;
    mediaFaults.failClips.clear();
    expect((await call("POST", `/api/episodes/${ep.id}/retry`)).status).toBe(200);
    await waitIdle();
    const after = (await episode(call, ep.id)).episode as Run;
    expect(after.status).toBe("posted");
    expect(fakeControl.clipRequests.length).toBe(requests); // nothing asked of HeyGen again
    // Only the failed clip and the ones after it that had not been composed yet were composed now.
    const recomposed = mediaFaults.log.slice(log).map((l) => l.out.split("clip-").pop());
    expect(recomposed).toContain("story-2.mp4");
    for (const k of composedBefore) expect(recomposed).not.toContain(`${k}.mp4`);
    expect(fakeControl.youtubeUploads).toHaveLength(1);
  });

  test("a HeyGen clip that fails is asked for again alone on Retry", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    fakeControl.failClipsStartingWith = ["Thanks for watching"];
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("failed");
    expect(ep.error!.message).toContain("the sign-off's presenter clip");
    const n = fakeControl.clipRequests.length;
    fakeControl.failClipsStartingWith = [];
    await call("POST", `/api/episodes/${ep.id}/retry`);
    await waitIdle();
    const after = (await episode(call, ep.id)).episode as Run;
    expect(after.status).toBe("posted");
    expect(fakeControl.clipRequests.slice(n).map((r) => r.script)).toEqual(["Thanks for watching AI Daily, and I look forward to seeing you tomorrow"]);
  });

  test("FR-31: an avatar HeyGen cannot film see-through is filmed on green; one it cannot cut out at all uses HeyGen's own background", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    fakeControl.noTransparent.add("avatar-anna");
    const a = (await runNowAndWait(call)).episode as Run;
    expect(a.status).toBe("posted");
    expect(a.presenterMode).toBe("green");
    expect(a.warnings!.join(" ")).toContain("filmed on green");
    expect((await capabilityOf("avatar-anna"))!.mode).toBe("green");

    clock.advance(86400_000);
    fakeControl.noGreen.add("avatar-anna");
    // A saved green sign-on is reused, so make it new.
    await call("PUT", "/api/settings", { signOn: "Hello from the fallback test." });
    const b = (await runNowAndWait(call)).episode as Run;
    expect(b.status).toBe("posted");
    expect(b.mode).toBe("fallback");
    expect(b.fallbackNote).toContain("HeyGen's own background");
    expect(fakeControl.heygenRequests).toHaveLength(1); // the earlier HeyGen-built video
    expect((await capabilityOf("avatar-anna"))!.mode).toBe("fallback");
    expect((await call("GET", `/episodes/${b.id}`)).text).toContain("HeyGen&#39;s own background");
  });

  test("AC-5: a finished video over 5 minutes is marked Needs attention and not posted", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    fakeControl.clipSeconds = 60;
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("needs_attention");
    expect(ep.error!.message).toContain("outside the 1 to 5 minute range");
    expect(fakeControl.youtubeUploads).toHaveLength(0);
  });

  test("AC-40, NFR-21: two shows started together are composed one after the other", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    const created = await call("POST", "/api/shows", { name: "Space Daily", prompt: "Space exploration news", avatarId: "avatar-anna", voiceId: "voice-clear", enabled: true, sources: [{ name: "Space News", url: "https://space.example.com/feed" }] });
    expect(created.status).toBe(201);
    mediaFaults.delayMs = 15;
    const r = await call("POST", "/api/runs", { all: true, confirm: true });
    expect(r.status).toBe(202);
    await waitIdle();
    const eps = await Promise.all((r.json.episodes as Run[]).map(async (e) => (await episode(call, e.id)).episode as Run));
    expect(eps.every((e) => e.status === "posted")).toBe(true);
    // No two compositions overlapped in time.
    const spans = mediaFaults.log.slice().sort((a, b) => a.start - b.start);
    for (let i = 1; i < spans.length; i++) expect(spans[i]!.start).toBeGreaterThanOrEqual(spans[i - 1]!.end);
    expect(new Set(spans.map((s) => s.out.split("/episodes/")[1]!.split("/")[0])).size).toBe(2);
  });

  test("the ticker uses the show's stock list, fetched once a day per symbol and shared; 13 symbols are refused", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await store.saveSecrets({ priceApiKey: "price-key" });
    const shows = (await call("GET", "/api/shows")).json.shows as { id: string }[];
    const id = shows[0]!.id;
    const bad = await call("PUT", `/api/shows/${id}`, { tickerSymbols: "A B C D E F G H I J K L M" });
    expect(bad.status).toBe(400);
    expect(bad.text).toContain("at most 12");
    expect((await call("PUT", `/api/shows/${id}`, { tickerSymbols: "nvda, ZZZZ" })).status).toBe(200);
    const preview = await call("POST", `/api/shows/${id}/ticker-preview`, {});
    expect(preview.json.symbols).toEqual(["NVDA", "ZZZZ"]);
    expect(preview.json.text).toContain("NVDA 1");
    expect(preview.json.text).toContain("close)");
    expect(preview.json.text).toContain("Not investment advice");
    expect(preview.json.problems.join(" ")).toContain("ZZZZ"); // the stand-in price service does not know it
    fakeControl.priceRequests = [];
    await runNowAndWait(call);
    clock.advance(60_000);
    await runNowAndWait(call, true);
    // Already fetched today by the preview: no new requests for the two runs.
    expect(fakeControl.priceRequests.filter((s) => s === "NVDA")).toHaveLength(0);
    clock.advance(86400_000);
    await runNowAndWait(call, true);
    expect(fakeControl.priceRequests.filter((s) => s === "NVDA")).toHaveLength(1);
  });

  test("the show page shows the presenter's placing and the ticker list; marking framing checked allows the closer camera settings", async () => {
    const { call, app, cookie } = await fresh({}, { mode: "transparent" });
    const { saveCapability } = await import("../src/heygen/presenter");
    await saveCapability("avatar-anna", { validatedPresets: [] });
    const page = (await call("GET", "/shows/ai-daily")).text;
    expect(page).toContain('data-testid="presenter-placing"');
    expect(page).toContain("only the wide setting is used");
    expect(page).toContain('data-testid="ticker-symbols"');
    expect(page).toContain("NVDA, MSFT, GOOG, AAPL, AMZN, META, TSLA");
    const res = await app.request("/shows/ai-daily/presenter", { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded", origin: "http://localhost" }, body: "mode=green&framing=checked" });
    expect(res.status).toBe(303);
    expect(await capabilityOf("avatar-anna")).toMatchObject({ mode: "green", validatedPresets: ["wide", "medium", "close"] });
    expect((await call("GET", "/shows/ai-daily")).text).toContain("framing checked");
  });

  test("FR-65: deleting an episode removes its files", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(existsSync(files.episodeDir(ep.id))).toBe(true);
    expect((await call("DELETE", `/api/episodes/${ep.id}`, { confirm: true })).status).toBe(200);
    expect(existsSync(files.episodeDir(ep.id))).toBe(false);
  });

  test("FR-16: a post whose answer was lost is found on the channel on Retry, never uploaded twice", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    fakeControl.youtubeLoseAnswer = true;
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("failed");
    expect(ep.error!.code).toBe("interrupted");
    expect(fakeControl.youtubeUploads).toHaveLength(1);
    await call("POST", `/api/episodes/${ep.id}/retry`);
    await waitIdle();
    const after = (await episode(call, ep.id)).episode as Run;
    expect(after.status).toBe("posted");
    expect(after.youtube!.videoId).toBe(fakeControl.youtubeUploads[0]!.videoId);
    expect(fakeControl.youtubeUploads).toHaveLength(1);
  });
});

describe("go live (FR-63, IR-15)", () => {
  test("while off: the schedule starts nothing, a manual run stops at Ready for review, Approve asks first; turning it on starts the next scheduled run", async () => {
    const { call } = await fresh({ runTime: "00:00" }, { mode: "transparent", live: false });
    expect((await call("GET", "/api/golive")).json.live).toBe(false);
    expect((await call("GET", "/")).text).toContain("Schedule is off: not posting");
    await tick();
    await waitIdle();
    expect((await call("GET", "/api/episodes")).json.episodes).toHaveLength(0);

    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("review");
    expect(fakeControl.youtubeUploads).toHaveLength(0);
    const ask = await call("POST", `/api/episodes/${ep.id}/approve`, {});
    expect(ask.status).toBe(409);
    expect(ask.json.needsConfirm).toBe(true);
    expect(ask.json.error).toContain("old app is still posting");

    const refuse = await call("POST", "/api/golive", { live: true });
    expect(refuse.status).toBe(409);
    expect((await call("POST", "/api/golive", { live: true, confirm: true })).json.live).toBe(true);
    expect((await call("GET", "/")).text).not.toContain("Schedule is off: not posting");
    await tick();
    await waitIdle();
    const all = await store.allRuns();
    // The manual run counts as the day's episode for its show, so the schedule waits for tomorrow.
    expect(all.filter((e) => e.trigger === "schedule")).toHaveLength(0);
    clock.advance(86400_000);
    await tick();
    await waitIdle();
    const next = await store.allRuns();
    expect(next.find((e) => e.trigger === "schedule")!.status).toBe("posted");
  });
});

describe("disk, clean-up and backups", () => {
  test("NFR-22: at 95% used no new video is composed, saying why; at 80% the owner is warned", async () => {
    const { call } = await fresh({ alertEmail: "owner@example.com" }, { mode: "transparent" });
    try {
      diskControl.usedShare = 0.96;
      const ep = (await runNowAndWait(call)).episode as Run;
      expect(ep.status).toBe("failed");
      expect(ep.error!.code).toBe("disk_full");
      expect(ep.error!.message).toContain("disk is 96% full");
      expect((await call("GET", "/api/status/disk")).json.level).toBe("stop");
      diskControl.usedShare = 0.85;
      await opsTick();
      expect(fakeControl.outbox.some((m) => m.subject.includes("disk is getting full"))).toBe(true);
      expect((await call("GET", "/server")).text).toContain("Getting full");
      diskControl.usedShare = 0.5;
      await call("POST", `/api/episodes/${ep.id}/retry`);
      await waitIdle();
      expect(((await episode(call, ep.id)).episode as Run).status).toBe("posted");
    } finally {
      diskControl.usedShare = undefined;
    }
  });

  test("AC-54: clean-up at 0 days removes a posted episode's clips and video; an unfinished episode keeps its files", async () => {
    const { call } = await fresh({ keepClipsDays: 0, keepFinalDays: 0 }, { mode: "transparent" });
    const posted = (await runNowAndWait(call)).episode as Run;
    mediaFaults.failOnce = false;
    mediaFaults.failClips.add("story-1");
    clock.advance(60_000);
    const failed = (await runNowAndWait(call, true)).episode as Run;
    expect(failed.status).toBe("failed");
    clock.advance(60_000);
    const r = await cleanUp();
    expect(r.clipsRemoved).toEqual([posted.id]);
    expect(r.finalsRemoved).toEqual([posted.id]);
    expect(existsSync(files.workDir(posted.id))).toBe(false);
    expect(existsSync(files.finalPath(posted.id))).toBe(false);
    expect(existsSync(files.workDir(failed.id))).toBe(true);
    const after = (await episode(call, posted.id)).episode as Run;
    expect(after.youtube).toBeTruthy();
    expect(after.script).toBeTruthy();
    expect(after.finalRemovedAt).toBeTruthy();
    const video = await call("GET", `/api/episodes/${posted.id}/video`);
    expect(video.status).toBe(410);
    expect(video.json.error).toContain("removed by clean-up");
    // Saved sign-on and sign-off clips stay for reuse.
    expect(readdirSync(files.cacheDir()).length).toBe(2);
  });
});
