import { describe, expect, test } from "bun:test";
import { episode, fakeControl, fresh, runNowAndWait, waitIdle } from "./helpers";

type Fresh = Awaited<ReturnType<typeof fresh>>;

/** Press the menu's Post video the way the browser does: a form post from the dashboard. */
const pressPost = (app: Fresh["app"], cookie: string, id: string, path = "post") =>
  app.request(`/episodes/${id}/${path}`, { method: "POST", headers: { cookie, origin: "http://localhost", "content-type": "application/x-www-form-urlencoded" }, body: "" });

/** The right-click menu's data on an episode's row in the list. */
function row(listPage: string, id: string) {
  const tag = listPage.match(new RegExp(`<tr [^>]*data-episode-menu="/episodes/${id}/delete"[^>]*>`))?.[0] ?? "";
  return { post: tag.match(/data-episode-post="([^"]*)"/)?.[1], blocked: tag.match(/data-post-blocked="([^"]*)"/)?.[1] };
}

describe("Post video in the right-click menu", () => {
  test("a finished video waiting for review can be posted from the menu; once posted the item is greyed out", async () => {
    const { app, cookie, call } = await fresh({ preview: true });
    const { episode: ep, actions } = await runNowAndWait(call);
    expect(ep.status).toBe("review");
    expect(actions.post).toBe(true);

    const listPage = (await call("GET", "/episodes")).text;
    expect(listPage).toContain(`data-testid="menu-post"`);
    expect(listPage).toContain("Post video");
    expect(row(listPage, ep.id)).toEqual({ post: `/episodes/${ep.id}/post`, blocked: "" });
    const script = listPage.match(/<script>\s*(\(function \(\) \{\s*var menu = document\.getElementById\("episode-menu"\)[\s\S]*?)<\/script>/)?.[1];
    expect(script).toContain("postItem.disabled = blocked !== \"\"");
    expect(() => new Function(script!)).not.toThrow();
    // The episode page's title carries the same menu.
    expect((await call("GET", `/episodes/${ep.id}`)).text).toMatch(new RegExp(`<h1 [^>]*data-episode-post="/episodes/${ep.id}/post"`));

    const res = await pressPost(app, cookie, ep.id);
    expect(res.status).toBe(303);
    expect(decodeURIComponent(res.headers.get("location")!)).toContain("Posting to YouTube.");
    await waitIdle();
    expect((await episode(call, ep.id)).episode.status).toBe("posted");
    expect(fakeControl.youtubeUploads).toHaveLength(1);

    // Posted: greyed out with the reason, and a second post is refused without another upload.
    expect(row((await call("GET", "/episodes")).text, ep.id).blocked).toBe("This video is already on YouTube.");
    expect((await episode(call, ep.id)).actions.post).toBe(false);
    const again = await call("POST", `/api/episodes/${ep.id}/post`, { confirm: true });
    expect(again.status).toBe(409);
    expect(again.json.error).toBe("This video is already on YouTube.");
    const againForm = await pressPost(app, cookie, ep.id);
    expect(decodeURIComponent(againForm.headers.get("location")!)).toContain("kind=err");
    await waitIdle();
    expect(fakeControl.youtubeUploads).toHaveLength(1);
  });

  test("an episode still being made is greyed out and cannot be posted", async () => {
    const { call } = await fresh({ timeoutMinutes: 30 });
    fakeControl.heygenNeverFinish = true;
    const r = await call("POST", "/api/runs", {});
    const id = r.json.episode.id as string;
    for (let i = 0; i < 300 && (await episode(call, id)).episode.status !== "rendering"; i++) await Bun.sleep(20);
    expect((await episode(call, id)).actions.post).toBe(false);
    expect(row((await call("GET", "/episodes")).text, id).blocked).toBe("The video is not finished being made.");
    const res = await call("POST", `/api/episodes/${id}/post`, { confirm: true });
    expect(res.status).toBe(409);
    expect(res.json.error).toBe("The video is not finished being made.");
    expect(fakeControl.youtubeUploads).toHaveLength(0);
    fakeControl.heygenNeverFinish = false;
    await waitIdle();
  }, 20_000);

  test("an episode with no video (no news, skipped) is greyed out", async () => {
    const { call } = await fresh();
    fakeControl.newsMode = "empty";
    const { episode: ep, actions } = await runNowAndWait(call);
    expect(ep.video).toBeUndefined();
    expect(actions.post).toBe(false);
    expect(row((await call("GET", "/episodes")).text, ep.id).blocked).toBe("The video is not finished being made.");
  });

  test("a rejected video can still be posted", async () => {
    const { call } = await fresh({ preview: true });
    const { episode: ep } = await runNowAndWait(call);
    await call("POST", `/api/episodes/${ep.id}/reject`);
    const rejected = await episode(call, ep.id);
    expect(rejected.episode.status).toBe("rejected");
    expect(rejected.actions.post).toBe(true);
    expect(row((await call("GET", "/episodes")).text, ep.id).blocked).toBe("");
    expect((await call("POST", `/api/episodes/${ep.id}/post`, { confirm: true })).status).toBe(200);
    await waitIdle();
    expect((await episode(call, ep.id)).episode.status).toBe("posted");
    expect(fakeControl.youtubeUploads).toHaveLength(1);
  });

  test("a video whose posting failed can be posted once the problem is gone", async () => {
    const { call } = await fresh();
    fakeControl.youtubeExpired = true;
    const { episode: ep, actions } = await runNowAndWait(call);
    expect(ep.status).toBe("failed");
    expect(ep.video).toBeDefined();
    expect(actions.post).toBe(true);
    fakeControl.youtubeExpired = false;
    expect((await call("POST", `/api/episodes/${ep.id}/post`, { confirm: true })).status).toBe(200);
    await waitIdle();
    const after = (await episode(call, ep.id)).episode;
    expect(after.status).toBe("posted");
    expect(after.error).toBeUndefined();
    expect(fakeControl.youtubeUploads).toHaveLength(1);
  });

  test("while the schedule is off, Post video asks first, for a rejected video too", async () => {
    const { app, cookie, call } = await fresh({ runTime: "00:00" }, { live: false });
    const { episode: ep } = await runNowAndWait(call);
    expect(ep.status).toBe("review");
    await call("POST", `/api/episodes/${ep.id}/reject`);

    const ask = await call("POST", `/api/episodes/${ep.id}/post`, {});
    expect(ask.status).toBe(409);
    expect(ask.json.needsConfirm).toBe(true);
    const page = await pressPost(app, cookie, ep.id);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Post while not live?");
    await waitIdle();
    expect(fakeControl.youtubeUploads).toHaveLength(0);

    const yes = await pressPost(app, cookie, ep.id, "approve-anyway");
    expect(yes.status).toBe(303);
    await waitIdle();
    expect((await episode(call, ep.id)).episode.status).toBe("posted");
    expect(fakeControl.youtubeUploads).toHaveLength(1);
  });
});
