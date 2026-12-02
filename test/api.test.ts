import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { clock, episode, fakeControl, fresh, HEYGEN_KEY, reopen, runNowAndWait, store, waitIdle } from "./helpers";
import { tick } from "../src/scheduler";
import { log } from "../src/config";
import { createApp } from "../src/app";
import type { Run } from "../src/types";

describe("a normal run with stand-in services", () => {
  test("AC-2, AC-5, AC-6, AC-7: gathers recent news, merges duplicates, renders, checks length, posts once with sources and AI note", async () => {
    const { call } = await fresh();
    const r = await runNowAndWait(call);
    expect(r.status).toBe(202);
    const ep: Run = r.episode;
    expect(ep.status).toBe("posted");
    expect(ep.history.map((h) => h.status)).toEqual(["waiting", "gathering", "writing", "preparing", "rendering", "posting", "posted"]);
    // AC-2: within 24 hours, old story left out, overlapping story merged
    const since = new Date(ep.attemptStartedAt).getTime() - 24 * 3600_000;
    for (const s of ep.stories!) for (const x of s.sources) expect(new Date(x.publishedAt).getTime()).toBeGreaterThanOrEqual(since);
    expect(ep.stories!.some((s) => s.title.includes("conference"))).toBe(false);
    const model = ep.stories!.filter((s) => s.title.includes("Claude"));
    expect(model).toHaveLength(1);
    expect(model[0]!.sources.map((x) => x.outlet).sort()).toEqual(["TechCrunch", "The Verge"]);
    // biggest story (3 outlets) first
    expect(ep.chosen![0]!.title).toContain("Nvidia");
    // AC-5: HeyGen got the script, states recorded, real length within range
    expect(fakeControl.heygenRequests).toHaveLength(1);
    const req = fakeControl.heygenRequests[0]!;
    // AC-21: the first and last scenes are the sign-on and sign-off exactly as in Settings; the story words come from the script.
    expect(req.scenes[0]!.script).toBe("Hello, and welcome to AI Daily.  I'm your host, Brian Fox.");
    expect(req.scenes.at(-1)!.script).toBe("Thanks for watching AI Daily, and I look forward to seeing you tomorrow");
    expect(req.scenes.slice(1, -1).map((s) => s.script).join(" ")).toBe(ep.parts!.map((p) => p.text).join(" "));
    expect(ep.script).not.toMatch(/good morning|welcome|thanks for watching/i);
    expect(ep.heygen!.states.map((s) => s.status)).toEqual(["requested", "processing", "completed"]);
    expect(ep.video!.durationSec).toBeGreaterThanOrEqual(60);
    expect(ep.video!.durationSec).toBeLessThanOrEqual(300);
    // AC-6: one upload with dated title, every source link and the AI note, AI label is set by the real client
    expect(fakeControl.youtubeUploads).toHaveLength(1);
    const up = fakeControl.youtubeUploads[0]!;
    expect(up.title).toMatch(/^AI Daily, [A-Z][a-z]{2} \d{1,2}, \d{4}/);
    for (const s of ep.chosen!) for (const x of s.sources) expect(up.description).toContain(x.url);
    expect(up.description).toContain("AI generated");
    expect(up.privacy).toBe("public");
    expect(ep.youtube!.videoId).toBe(up.videoId);
  });

  test("AC-3: very little news and a lot of news both give a 1 to 5 minute video", async () => {
    for (const mode of ["lots", "few"] as const) {
      const { call } = await fresh(mode === "few" ? { sources: [{ name: "Wired", url: "https://www.wired.com/feed", enabled: true }] } : {});
      if (mode === "lots") fakeControl.newsMode = "lots";
      let { episode: ep } = await runNowAndWait(call);
      if (mode === "few") {
        // One story is below the show's minimum of 4: the owner is asked, then proceeds anyway.
        expect(ep.status).toBe("needs_attention");
        expect((await call("POST", `/api/episodes/${ep.id}/proceed`)).status).toBe(200);
        await waitIdle();
        ep = (await episode(call, ep.id)).episode;
        expect(ep.chosen).toHaveLength(1);
      }
      expect(ep.status).toBe("posted");
      expect(ep.video.durationSec).toBeGreaterThanOrEqual(60);
      expect(ep.video.durationSec).toBeLessThanOrEqual(300);
      expect(ep.script.length).toBeLessThanOrEqual(4800);
    }
  });

  test("AC-4: no news means Skipped with a reason and nothing sent to HeyGen", async () => {
    const { call } = await fresh();
    fakeControl.newsMode = "empty";
    const { episode: ep } = await runNowAndWait(call);
    expect(ep.status).toBe("skipped");
    expect(ep.skippedReason).toContain("No news");
    expect(fakeControl.heygenRequests).toHaveLength(0);
  });

  test("AC-5: a video over 5 minutes needs attention and is not posted", async () => {
    const { call } = await fresh();
    fakeControl.heygenForceDurationSec = 330;
    const { episode: ep, actions } = await runNowAndWait(call);
    expect(ep.status).toBe("needs_attention");
    expect(ep.video.durationSec).toBe(330);
    expect(ep.error.message).toContain("5:30");
    expect(fakeControl.youtubeUploads).toHaveLength(0);
    expect(actions).toEqual({ retry: false, startOver: true, continue: false, proceed: false, approve: false, reject: false, post: false, delete: true });
  });
});

describe("failures and retry", () => {
  test("AC-7, AC-8: wrong HeyGen key fails at render; Retry continues without rewriting and posts once; Retry again does nothing", async () => {
    const { call } = await fresh();
    await store.saveSecrets({ heygenKey: "wrong-key" });
    const { episode: ep, actions } = await runNowAndWait(call);
    expect(ep.status).toBe("failed");
    expect(ep.error.step).toBe("render");
    expect(ep.error.message).toContain("HeyGen refused the key");
    expect(actions.retry).toBe(true);
    const script = ep.script;

    await call("PUT", "/api/settings", { secrets: { heygenKey: HEYGEN_KEY } });
    const retried = await call("POST", `/api/episodes/${ep.id}/retry`);
    expect(retried.status).toBe(200);
    await waitIdle();
    const after = (await episode(call, ep.id)).episode as Run;
    expect(after.status).toBe("posted");
    expect(after.script).toBe(script);
    expect(after.history.filter((h) => h.status === "writing")).toHaveLength(1);
    expect(fakeControl.youtubeUploads).toHaveLength(1);

    const again = await call("POST", `/api/episodes/${ep.id}/retry`);
    expect(again.status).toBe(409);
    await waitIdle();
    expect(fakeControl.youtubeUploads).toHaveLength(1);
    expect(fakeControl.heygenRequests).toHaveLength(1);
  });

  test("Start over begins again from gathering", async () => {
    const { call } = await fresh();
    await store.saveSecrets({ heygenKey: "wrong-key" });
    const { episode: ep } = await runNowAndWait(call);
    await store.saveSecrets({ heygenKey: HEYGEN_KEY });
    await call("POST", `/api/episodes/${ep.id}/start-over`);
    await waitIdle();
    const after = (await episode(call, ep.id)).episode as Run;
    expect(after.status).toBe("posted");
    expect(after.history.filter((h) => h.status === "gathering")).toHaveLength(2);
  });

  test("AC-12: a render that never finishes fails with a timeout after the limit", async () => {
    const { call } = await fresh({ timeoutMinutes: 30 });
    fakeControl.heygenNeverFinish = true;
    const r = await call("POST", "/api/runs", {});
    // Pictures are made first (a fraction of a second each), then the render starts.
    for (let i = 0; i < 300 && (await episode(call, r.json.episode.id)).episode.status !== "rendering"; i++) await Bun.sleep(20);
    expect((await episode(call, r.json.episode.id)).episode.status).toBe("rendering");
    clock.advance(31 * 60_000);
    await waitIdle();
    const ep = (await episode(call, r.json.episode.id)).episode as Run;
    expect(ep.status).toBe("failed");
    expect(ep.error!.code).toBe("timeout");
    expect(ep.error!.message).toContain("30 minute");
  }, 20_000);

  test("AC-14: one news source down still completes; HeyGen briefly unreachable is retried", async () => {
    const { call } = await fresh();
    fakeControl.downSources.add("The Guardian");
    fakeControl.heygenTransientFailures = 2;
    const { episode: ep } = await runNowAndWait(call);
    expect(ep.status).toBe("posted");
    expect(ep.sourceProblems).toEqual(["The Guardian could not be read"]);
    expect(fakeControl.heygenRequests).toHaveLength(1);
  });

  test("AC-16: expired YouTube permission shows reconnect, the post waits and continues after reconnecting", async () => {
    const { call } = await fresh();
    fakeControl.youtubeExpired = true;
    const { episode: ep } = await runNowAndWait(call);
    expect(ep.status).toBe("failed");
    expect(ep.error.code).toBe("youtube_auth");
    expect((await call("GET", "/api/episodes")).json.youtubeNeedsReconnect).toBe(true);
    expect((await call("GET", "/")).text).toContain("Reconnect YouTube");

    const connect = await call("GET", "/api/youtube/connect");
    expect(connect.status).toBe(302);
    const state = (await store.state()).oauthState!;
    const cb = await call("GET", `/api/youtube/callback?code=fake-code&state=${state}`);
    expect(cb.status).toBe(303);
    await waitIdle();
    const after = (await episode(call, ep.id)).episode as Run;
    expect(after.status).toBe("posted");
    expect(fakeControl.youtubeUploads).toHaveLength(1);
    expect((await call("GET", "/api/episodes")).json.youtubeNeedsReconnect).toBe(false);
  });

  test("failure alerts are emailed when an address is set", async () => {
    const { call } = await fresh({ alertEmail: "owner@example.com" });
    await store.saveSecrets({ heygenKey: "wrong-key" });
    await runNowAndWait(call);
    expect(fakeControl.outbox.some((m) => m.to === "owner@example.com" && m.subject.includes("failed"))).toBe(true);
  });

  test("NFR-10: the monthly video limit stops runs before HeyGen is asked", async () => {
    const { call } = await fresh({ monthlyVideoLimit: 1 });
    await runNowAndWait(call);
    const second = await runNowAndWait(call, true);
    // AC-43: the run is Skipped with the reason (the limit counts every show).
    expect(second.episode.status).toBe("skipped");
    expect(second.episode.error.code).toBe("limit");
    expect(second.episode.skippedReason).toContain("monthly limit of 1 videos across all shows");
    expect(fakeControl.heygenRequests).toHaveLength(1);
  });
});

describe("Run now, preview, settings", () => {
  test("AC-9: Run now starts at once; once posted today it asks for confirmation first", async () => {
    const { call } = await fresh();
    const first = await runNowAndWait(call);
    expect(first.episode.status).toBe("posted");
    const ask = await call("POST", "/api/runs", {});
    expect(ask.status).toBe(409);
    expect(ask.json.needsConfirm).toBe(true);
    const page = await call("POST", "/run-now");
    expect(page.text).toContain("Run again today?");
    const yes = await runNowAndWait(call, true);
    expect(yes.status).toBe(202);
    expect(yes.episode.id).not.toBe(first.episode.id);
  });

  test("Run now while a run is in progress returns that run instead of starting a second", async () => {
    const { call } = await fresh();
    fakeControl.heygenPollsToFinish = 5;
    const a = await call("POST", "/api/runs", {});
    const b = await call("POST", "/api/runs", {});
    expect(b.json.episode.id).toBe(a.json.episode.id);
    await waitIdle();
    expect(fakeControl.youtubeUploads).toHaveLength(1);
  });

  test("AC-10: preview on stops at Ready for review; Approve posts, Reject does not; preview off posts by itself", async () => {
    const { call } = await fresh({ preview: true });
    const { episode: ep, actions } = await runNowAndWait(call);
    expect(ep.status).toBe("review");
    expect(actions).toEqual({ retry: false, startOver: false, continue: false, proceed: false, approve: true, reject: true, post: true, delete: true });
    expect(fakeControl.youtubeUploads).toHaveLength(0);
    await call("POST", `/api/episodes/${ep.id}/approve`);
    await waitIdle();
    expect((await episode(call, ep.id)).episode.status).toBe("posted");
    expect(fakeControl.youtubeUploads).toHaveLength(1);

    const second = await runNowAndWait(call, true);
    expect(second.episode.status).toBe("review");
    await call("POST", `/api/episodes/${second.episode.id}/reject`);
    await waitIdle();
    const rejected = (await episode(call, second.episode.id)).episode;
    expect(rejected.status).toBe("rejected");
    expect(fakeControl.youtubeUploads).toHaveLength(1);

    await call("PUT", "/api/settings", { preview: false });
    const third = await runNowAndWait(call, true);
    expect(third.episode.status).toBe("posted");
  });

  test("FR-23: editing the script during review makes the video again with the new script", async () => {
    const { call } = await fresh({ preview: true });
    const { episode: ep } = await runNowAndWait(call);
    const uploads = fakeControl.heygenUploads.length;
    // The stories stay separated by "---" lines; a script without them is refused with the reason.
    const flat = await call("PUT", `/api/episodes/${ep.id}/script`, { script: ep.script.replace(/\n---\n/g, " ") });
    expect(flat.status).toBe(400);
    expect(flat.json.error).toContain("---");
    const text = ep.script.replace("In other words", "Put simply");
    const r = await call("PUT", `/api/episodes/${ep.id}/script`, { script: text });
    expect(r.status).toBe(200);
    await waitIdle();
    const after = (await episode(call, ep.id)).episode as Run;
    expect(after.status).toBe("review");
    expect(after.script).toBe(text);
    expect(fakeControl.heygenRequests).toHaveLength(2);
    expect(fakeControl.heygenRequests[1]!.script).toContain("Put simply");
    expect(fakeControl.heygenRequests[1]!.scenes[0]!.script).toBe(after.signOn!);
    // Same pictures: nothing remade or uploaded again.
    expect(fakeControl.heygenUploads.length).toBe(uploads);
  });

  test("AC-11: changed avatar, voice and engine are used by the next run", async () => {
    const { call } = await fresh();
    const put = await call("PUT", "/api/settings", { avatarId: "avatar-james", voiceId: "voice-warm", engine: "avatar_iii", runTime: "06:30" });
    expect(put.status).toBe(200);
    expect(put.json.settings.runTime).toBe("06:30");
    await runNowAndWait(call);
    expect(fakeControl.heygenRequests[0]).toMatchObject({ avatarId: "avatar-james", voiceId: "voice-warm", engine: "avatar_iii" });
  });

  test("bad settings are refused with a plain message", async () => {
    const { call } = await fresh();
    expect((await call("PUT", "/api/settings", { runTime: "25:00" })).status).toBe(400);
    expect((await call("PUT", "/api/settings", { timeZone: "Mars/Base" })).status).toBe(400);
  });
});

describe("schedule", () => {
  test("AC-1: a run starts by itself at the set time", async () => {
    const { call } = await fresh();
    const now = clock.now();
    const at = new Date(now.getTime() + 5 * 60_000);
    // keep the test away from midnight so "today" does not change
    if (at.getUTCDate() !== now.getUTCDate()) clock.advance(10 * 60_000);
    const later = new Date(clock.now().getTime() + 5 * 60_000);
    const hhmm = `${String(later.getUTCHours()).padStart(2, "0")}:${String(later.getUTCMinutes()).padStart(2, "0")}`;
    await call("PUT", "/api/settings", { runTime: hhmm, timeZone: "UTC" });
    await tick();
    expect((await call("GET", "/api/episodes")).json.episodes).toHaveLength(0);
    clock.advance(5 * 60_000);
    await tick();
    await tick();
    await waitIdle();
    const list = (await call("GET", "/api/episodes")).json.episodes;
    expect(list).toHaveLength(1);
    expect(list[0].status).toBe("posted");
    expect((await episode(call, list[0].id)).episode.trigger).toBe("schedule");
  });

  test("AC-13: after a restart past the scheduled time the missed episode runs; a half-done run resumes", async () => {
    const { call } = await fresh({ runTime: "00:00" });
    // A run left mid-render by a stopped app, from yesterday
    const y = new Date(clock.now().getTime() - 86400_000).toISOString().slice(0, 10);
    await store.saveRun({ id: `${y}-1`, date: y, trigger: "schedule", status: "writing", createdAt: clock.now().toISOString(), attemptStartedAt: clock.now().toISOString(), updatedAt: clock.now().toISOString(), history: [] });
    // "restart": reload everything from disk
    reopen();
    await tick();
    await waitIdle();
    const list = (await call("GET", "/api/episodes")).json.episodes;
    expect(list.map((e: any) => e.status)).toEqual(["posted", "posted"]);
  });

  test("AC-17: history survives a restart; a year of episodes lists quickly; sources can be edited", async () => {
    const { call } = await fresh();
    await runNowAndWait(call);
    const base: Run = (await call("GET", "/api/episodes")).json.episodes[0];
    const full = (await episode(call, base.id)).episode as Run;
    const start = new Date("2025-01-01T00:00:00Z").getTime();
    for (let i = 0; i < 365; i++) {
      const date = new Date(start + i * 86400_000).toISOString().slice(0, 10);
      await store.saveRun({ ...full, id: `${date}-1`, date });
    }
    reopen();
    const t0 = performance.now();
    const list = await call("GET", "/api/episodes");
    const page = await call("GET", "/");
    const ms = performance.now() - t0;
    expect(list.json.episodes).toHaveLength(366);
    expect(page.status).toBe(200);
    expect(ms).toBeLessThan(3000);

    const put = await call("PUT", "/api/settings", { sources: [{ name: "Reuters", url: "https://example.com/reuters.rss", enabled: true }] });
    expect(put.json.settings.sources).toHaveLength(1);
    reopen();
    expect((await store.settings()).sources[0]!.name).toBe("Reuters");
  });
});

describe("pages, password and secrets", () => {
  test("AC-15: nothing opens without the password, and no key appears in any page, answer, file or log", async () => {
    const { call, app, dataDir } = await fresh();
    await call("PUT", "/api/settings", { secrets: { anthropicKey: "sk-ant-SECRET-abcdef", newsApiKey: "news-SECRET-777", googleClientSecret: "gcs-SECRET-555", googleClientId: "id.apps" } });
    for (const p of ["/", "/settings", "/api/episodes", "/api/settings"]) {
      const res = await app.request(p);
      expect([302, 401]).toContain(res.status);
    }
    const bad = await app.request("/api/login", { method: "POST", body: JSON.stringify({ password: "nope" }), headers: { "content-type": "application/json" } });
    expect(bad.status).toBe(401);

    await store.saveSecrets({ heygenKey: "wrong-key-SECRET-1" });
    const { episode: ep } = await runNowAndWait(call);
    await store.saveSecrets({ heygenKey: HEYGEN_KEY });
    await call("POST", `/api/episodes/${ep.id}/retry`);
    await waitIdle();

    const secrets = [HEYGEN_KEY, "wrong-key-SECRET-1", "sk-ant-SECRET-abcdef", "news-SECRET-777", "gcs-SECRET-555", "refresh-token-SECRET-9876"];
    const seen = [
      (await call("GET", "/")).text,
      (await call("GET", "/settings")).text,
      (await call("GET", `/episodes/${ep.id}`)).text,
      (await call("GET", "/api/settings")).text,
      (await call("GET", "/api/episodes")).text,
      (await call("GET", `/api/episodes/${ep.id}`)).text,
      log.recent().join("\n"),
      // The database file and its write-ahead log, read as raw text.
      ...readdirSync(join(dataDir, "db")).map((f) => readFileSync(join(dataDir, "db", f), "latin1")),
    ].join("\n");
    for (const s of secrets) expect(seen).not.toContain(s);
    expect((await call("GET", "/api/settings")).json.secrets).toMatchObject({ heygenKey: true, anthropicKey: true });
  });

  test("AC-18: pages show every field and buttons only in the right states", async () => {
    const { call } = await fresh();
    const empty = await call("GET", "/shows/ai-daily");
    expect(empty.text).toContain("No episodes yet");
    expect(empty.text).toContain("Run now");
    expect((await call("GET", "/")).text).toContain("Run now");
    const { episode: ep } = await runNowAndWait(call);
    const list = (await call("GET", "/shows/ai-daily")).text;
    for (const s of ["Posted", "Watch", ep.title.slice(0, 30), ":"]) expect(list).toContain(s);
    const page = (await call("GET", `/episodes/${ep.id}`)).text;
    for (const s of ["What happened", "Script", "Sources used", "YouTube title and description", "Watch on YouTube", "Gathering", "Posting"]) expect(page).toContain(s);
    for (const s of ["btn-retry", "btn-start-over", "btn-approve", "btn-reject"]) expect(page).not.toContain(s);

    await store.saveSecrets({ heygenKey: "wrong-key" });
    const failed = await runNowAndWait(call, true);
    const fp = (await call("GET", `/episodes/${failed.episode.id}`)).text;
    expect(fp).toContain("btn-retry");
    expect(fp).toContain("btn-start-over");
    expect(fp).not.toContain("btn-approve");
    expect(fp).toContain("Failed at: Sending to HeyGen");
    expect((await call("GET", "/settings")).text).toMatch(/(Re)?[cC]onnect YouTube/);
  });

  test("the video proxy address is saved, shown on the Settings page, and checked", async () => {
    const { call } = await fresh();
    expect((await store.settings()).videoProxy).toBe("");
    expect((await call("PUT", "/api/settings", { videoProxy: " socks5h://127.0.0.1:1055 " })).status).toBe(200);
    expect((await store.settings()).videoProxy).toBe("socks5h://127.0.0.1:1055");
    expect((await call("GET", "/settings")).text).toContain('value="socks5h://127.0.0.1:1055"');
    for (const bad of ["127.0.0.1:1055", "ftp://host:21", "socks5://host:1080/some path"]) {
      const r = await call("PUT", "/api/settings", { videoProxy: bad });
      expect(r.status).toBe(400);
      expect(r.json.error).toContain("videoProxy must be an address such as socks5h://127.0.0.1:1055");
    }
    expect((await call("PUT", "/api/settings", { videoProxy: "http://me:secret@proxy.example.com:8080" })).status).toBe(200);
    await call("PUT", "/api/settings", { videoProxy: "" });
    expect((await store.settings()).videoProxy).toBe("");
  });

  test("AC-19: each Test button reports success or a clear failure", async () => {
    const { call } = await fresh({ alertEmail: "owner@example.com" });
    for (const s of ["news", "writer", "heygen", "youtube", "email"]) {
      const r = await call("POST", `/api/test/${s}`);
      expect(r.json.ok).toBe(true);
    }
    await store.saveSecrets({ heygenKey: "wrong-key" });
    expect((await call("POST", "/api/test/heygen")).json).toEqual({ ok: false, message: expect.stringContaining("HeyGen refused the key") });
    fakeControl.youtubeExpired = true;
    expect((await call("POST", "/api/test/youtube")).json.message).toContain("Reconnect YouTube");
    for (const s of (await store.settings()).sources) fakeControl.downSources.add(s.name);
    expect((await call("POST", "/api/test/news")).json).toEqual({ ok: false, message: "None of the news sources could be read." });
    await call("PUT", "/api/settings", { alertEmail: "" });
    expect((await call("POST", "/api/test/email")).json.ok).toBe(false);
  });

  test("the settings form saves and keeps keys hidden", async () => {
    const { app, cookie } = await fresh();
    const form = new URLSearchParams({
      runTime: "08:15",
      timeZone: "Europe/London",
      avatarId: "avatar-james",
      voiceId: "",
      engine: "avatar_iv",
      privacy: "unlisted",
      preview: "1",
      wordsPerMinute: "140",
      costPerMinute: "1.5",
      monthlyVideoLimit: "31",
      timeoutMinutes: "120",
      alertEmail: "me@example.com",
      sources: "TechCrunch | https://techcrunch.com/feed/\nWired | https://www.wired.com/feed",
      anthropicKey: "sk-ant-FORM-SECRET",
    });
    const res = await app.request("/settings", { method: "POST", body: form, headers: { cookie, "content-type": "application/x-www-form-urlencoded" } });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("kind=ok");
    const s = (await store.settings());
    expect(s).toMatchObject({ runTime: "08:15", timeZone: "Europe/London", privacy: "unlisted", preview: true, wordsPerMinute: 140, monthlyVideoLimit: 31 });
    expect(s.sources).toHaveLength(2);
    expect(await store.secret("anthropicKey")).toBe("sk-ant-FORM-SECRET");
    expect(await store.secret("heygenKey")).toBe(HEYGEN_KEY);
    const page = await (await app.request("/settings", { headers: { cookie } })).text();
    expect(page).not.toContain("sk-ant-FORM-SECRET");
    void createApp;
  });
});
