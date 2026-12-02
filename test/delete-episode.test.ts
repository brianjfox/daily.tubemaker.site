import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { clock, fakeControl, fresh, reopen, runNowAndWait, store, waitIdle } from "./helpers";
import { tick } from "../src/scheduler";
import { driveInBackground } from "../src/pipeline/run";
import { sqlStorage } from "../src/storage/sql";
import { summarize, type Run } from "../src/types";
import { memoryDb } from "./sqlite-db";

type Call = Awaited<ReturnType<typeof fresh>>["call"];

/** Send the delete confirmation form the way the browser does (form fields, the dashboard as origin). */
async function postForm(app: Awaited<ReturnType<typeof fresh>>["app"], cookie: string, path: string, fields: Record<string, string>, origin = "http://localhost") {
  return app.request(path, {
    method: "POST",
    headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
}

const list = async (call: Call) => (await call("GET", "/api/episodes")).json.episodes as { id: string; status: string }[];

describe("deleting an episode", () => {
  test("a posted episode: the confirmation says the YouTube video is not deleted; then the episode, its pictures and its file are gone, and its video still counts this month", async () => {
    const { app, cookie, call, dataDir } = await fresh();
    const { episode } = await runNowAndWait(call);
    expect(episode.status).toBe("posted");
    const imageIds = (episode.pictures as Run["pictures"])!.map((p) => p.imageId!).filter(Boolean);
    expect(imageIds.length).toBeGreaterThan(0);
    for (const id of imageIds) expect(await store.image(id)).toBeDefined();
    expect((await call("GET", `/api/episodes/${episode.id}`)).json.actions.delete).toBe(true);

    // Episodes list: each row opens the right-click menu with Delete episode.
    const listPage = (await call("GET", "/shows/ai-daily")).text;
    expect(listPage).toContain(`data-episode-menu="/episodes/${episode.id}/delete"`);
    expect(listPage).toContain("Delete episode");
    const menuScript = listPage.match(/<script>\s*(\(function \(\) \{\s*var menu = document\.getElementById\("episode-menu"\)[\s\S]*?)<\/script>/)?.[1];
    expect(menuScript).toBeDefined();
    expect(() => new Function(menuScript!)).not.toThrow(); // the menu's script at least parses
    // Episode page: the title has the same menu and there is a visible Delete button for phones.
    const page = (await call("GET", `/episodes/${episode.id}`)).text;
    expect(page).toMatch(new RegExp(`<h1 data-episode-menu="/episodes/${episode.id}/delete"`));
    expect(page).toContain(`data-testid="btn-delete"`);
    expect(page).toContain(`href="/episodes/${episode.id}/delete"`);

    // The confirmation page says plainly that YouTube keeps the video.
    const confirm = (await call("GET", `/episodes/${episode.id}/delete`)).text;
    expect(confirm).toContain("This does not delete the YouTube video.");
    expect(confirm).toContain("removes it from this app only: it does NOT delete the YouTube video");
    expect(confirm).toContain(`data-testid="confirm-delete"`);

    // Without confirming nothing is deleted: the API asks first with the same words.
    const ask = await call("DELETE", `/api/episodes/${episode.id}`, {});
    expect(ask.status).toBe(409);
    expect(ask.json.needsConfirm).toBe(true);
    expect(ask.json.error).toContain("does NOT delete the YouTube video");
    const noConfirm = await postForm(app, cookie, `/episodes/${episode.id}/delete`, {});
    expect(noConfirm.status).toBe(303);
    expect((await call("GET", `/api/episodes/${episode.id}`)).status).toBe(200);

    const done = await postForm(app, cookie, `/episodes/${episode.id}/delete`, { confirm: "1" });
    expect(done.status).toBe(303);
    expect(decodeURIComponent(done.headers.get("location")!)).toContain("Its YouTube video was not touched");
    // Back to the episodes of the show it belonged to.
    expect(done.headers.get("location")).toMatch(/^\/shows\/ai-daily\?/);
    expect((await call("GET", `/api/episodes/${episode.id}`)).status).toBe(404);
    expect(await list(call)).toHaveLength(0);
    for (const id of imageIds) expect(await store.image(id)).toBeUndefined();
    expect(existsSync(join(dataDir, "runs", `${episode.id}.json`))).toBe(false);
    reopen();
    expect(await list(call)).toHaveLength(0);
    // The video was paid for: the month still counts it.
    expect((await call("GET", "/")).text).toContain("This month: 1 video made");
  });

  test("the monthly limit still counts a deleted episode's video", async () => {
    const { call } = await fresh({ monthlyVideoLimit: 1 });
    const first = await runNowAndWait(call);
    expect((await call("DELETE", `/api/episodes/${first.episode.id}`, { confirm: true })).status).toBe(200);
    const second = await runNowAndWait(call);
    expect(second.episode.status).toBe("skipped");
    expect(second.episode.error.code).toBe("limit");
    expect(fakeControl.heygenRequests).toHaveLength(1);
  });

  test("an episode not on YouTube has no YouTube warning", async () => {
    const { call } = await fresh({ preview: true });
    const { episode } = await runNowAndWait(call);
    expect(episode.status).toBe("review");
    const confirm = (await call("GET", `/episodes/${episode.id}/delete`)).text;
    expect(confirm).not.toContain("YouTube video");
    expect(confirm).toContain("removed from this app for good");
    expect((await call("DELETE", `/api/episodes/${episode.id}`, { confirm: true })).status).toBe(200);
    expect(fakeControl.youtubeUploads).toHaveLength(0);
  });

  test("an episode still being made cannot be deleted", async () => {
    const { app, cookie, call } = await fresh();
    driveInBackground(false); // the run stays "Waiting": nothing moves it on
    const r = await call("POST", "/api/runs", {});
    const id = r.json.episode.id;
    expect((await call("GET", `/api/episodes/${id}`)).json.actions.delete).toBe(false);
    const page = (await call("GET", `/episodes/${id}/delete`)).text;
    expect(page).toContain("still being made");
    expect(page).not.toContain(`data-testid="confirm-delete"`);
    const api = await call("DELETE", `/api/episodes/${id}`, { confirm: true });
    expect(api.status).toBe(409);
    expect(api.json.needsConfirm).toBeUndefined();
    expect(api.json.error).toContain("still being made");
    const form = await postForm(app, cookie, `/episodes/${id}/delete`, { confirm: "1" });
    expect(decodeURIComponent(form.headers.get("location")!)).toContain("still being made");
    expect((await call("GET", `/api/episodes/${id}`)).status).toBe(200);
  });

  test("a run held by a turn is not deleted under it", async () => {
    const { call } = await fresh({ preview: true });
    const { episode } = await runNowAndWait(call);
    const now = clock.now().getTime();
    expect(await store.claim(episode.id, "someone-else", now, now + 60_000)).toBe(true);
    const r = await call("DELETE", `/api/episodes/${episode.id}`, { confirm: true });
    expect(r.status).toBe(409);
    expect(r.json.error).toContain("being worked on");
    await store.release(episode.id, "someone-else");
    expect((await call("DELETE", `/api/episodes/${episode.id}`, { confirm: true })).status).toBe(200);
  });

  test("the schedule does not start a new episode for a deleted day; Run now does, with a fresh id", async () => {
    const { call } = await fresh({ runTime: "00:00" });
    await tick();
    await waitIdle();
    const [scheduled] = await list(call);
    expect((await store.getRun(scheduled!.id))!.trigger).toBe("schedule");
    expect((await call("DELETE", `/api/episodes/${scheduled!.id}`, { confirm: true })).status).toBe(200);
    for (let i = 0; i < 3; i++) await tick();
    await waitIdle();
    expect(await list(call)).toHaveLength(0);
    // The Shows page and the Episodes page count the day as done.
    expect((await call("GET", "/api/episodes")).json.nextRun).toStartWith("tomorrow");
    const manual = await runNowAndWait(call);
    expect(manual.status).toBe(202);
    expect(manual.episode.trigger).toBe("manual");
    expect(manual.episode.id).not.toBe(scheduled!.id);
    expect(await list(call)).toHaveLength(1);
  });

  test("a deleted episode's id is never reused, so a later run never overwrites another", async () => {
    const { call } = await fresh();
    const a = (await runNowAndWait(call)).episode;
    const b = (await runNowAndWait(call, true)).episode;
    expect((await call("DELETE", `/api/episodes/${a.id}`, { confirm: true })).status).toBe(200);
    const c = (await runNowAndWait(call, true)).episode;
    expect(new Set([a.id, b.id, c.id]).size).toBe(3);
    expect((await list(call)).map((r) => r.id).sort()).toEqual([b.id, c.id].sort());
  });

  test("password and same-site protections", async () => {
    const { app, cookie, call } = await fresh({ preview: true });
    const { episode } = await runNowAndWait(call);
    // Not signed in.
    const anon = await app.request(`/api/episodes/${episode.id}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: true }) });
    expect(anon.status).toBe(401);
    const anonForm = await app.request(`/episodes/${episode.id}/delete`, { method: "POST", body: new URLSearchParams({ confirm: "1" }), headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(anonForm.status).toBe(302);
    expect(anonForm.headers.get("location")).toBe("/login");
    // Signed in, but the request comes from another site.
    const foreign = await postForm(app, cookie, `/episodes/${episode.id}/delete`, { confirm: "1" }, "https://evil.example");
    expect(foreign.status).toBe(403);
    const foreignApi = await app.request(`/api/episodes/${episode.id}`, {
      method: "DELETE",
      headers: { cookie, origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ confirm: true }),
    });
    expect(foreignApi.status).toBe(403);
    // A GET never deletes.
    await call("GET", `/episodes/${episode.id}/delete?confirm=1`);
    expect((await call("GET", `/api/episodes/${episode.id}`)).status).toBe(200);
    // Unknown episode.
    expect((await call("DELETE", "/api/episodes/nope", { confirm: true })).status).toBe(404);
  });

  test("in an SQL database the record is removed and the rest kept", async () => {
    const db = sqlStorage(memoryDb());
    const run = (id: string): Run => ({ id, date: "2026-01-02", trigger: "manual", status: "posted", createdAt: "t", attemptStartedAt: "t", updatedAt: "t", history: [] });
    await db.putRun(run("a"), summarize(run("a")));
    await db.putRun(run("b"), summarize(run("b")));
    await db.deleteRun("a");
    expect(await db.getRun("a")).toBeUndefined();
    expect((await db.listRuns()).map((r) => r.id)).toEqual(["b"]);
  });
});
