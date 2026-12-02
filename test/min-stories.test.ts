// The minimum number of stories per episode: fill-ins from the show's own sources (less related ones
// from the last 24 hours first, then older ones up to 7 days), told honestly by age to the writer;
// too few even then and the episode waits for the owner's "Proceed anyway". Driven through the app's
// API with stand-in feeds the tests write themselves.
import { describe, expect, test } from "bun:test";
import { episode, fakeControl, fresh, waitIdle } from "./helpers";
import { gatherStories } from "../src/pipeline/gather";
import { composePrompt } from "../src/pipeline/compose";
import type { FeedItem, NewsService } from "../src/services/types";
import type { Run } from "../src/types";

type Call = Awaited<ReturnType<typeof fresh>>["call"];

const FEED = { name: "Car Wire", url: "https://cars.example.com/feed", enabled: true };
const PROMPT = "A daily show about electric cars and batteries.";

/** Story stand-ins: on-subject ones name electric cars or batteries; off-subject ones do not. */
const ON = [
  "Carmaker opens a battery plant for electric trucks",
  "Charging network adds fast chargers for electric cars on highways",
  "Solid state batteries pass a road test in winter",
  "City buses switch to electric drive next spring",
  "Used electric cars get cheaper as supply grows",
  "Recycling firm recovers lithium from old batteries",
  "Electric scooters return to the capital after a ban",
  "Battery swap stations open for delivery vans",
];
const OFF = ["Local bakery wins a national bread award", "Museum reopens its dinosaur hall after repairs", "Rain expected over the weekend across the north", "Orchestra announces a free summer concert series", "Chess club celebrates its hundredth anniversary"];

type Item = { title: string; hoursAgo: number };
function feed(items: Item[]) {
  fakeControl.feedItems = (source, now) =>
    source.name !== FEED.name
      ? []
      : items.map((it, i) => ({
          outlet: FEED.name,
          title: it.title,
          summary: `${it.title}, the report said.`,
          url: `https://cars.example.com/story-${i}`,
          publishedAt: new Date(now - it.hoursAgo * 3600_000).toISOString(),
        }));
}

async function makeShow(call: Call, fields: Record<string, unknown> = {}) {
  const r = await call("POST", "/api/shows", { name: "Volt Daily", prompt: PROMPT, avatarId: "avatar-anna", voiceId: "voice-clear", sources: [FEED], ...fields });
  expect(r.status).toBe(201);
  return r.json.show as { id: string; minStories: number };
}

async function run(call: Call, showId: string): Promise<{ ep: Run; actions: Record<string, boolean> }> {
  const r = await call("POST", "/api/runs", { showId, confirm: true });
  expect(r.status).toBe(202);
  await waitIdle();
  const d = await episode(call, r.json.episode.id);
  return { ep: d.episode, actions: d.actions };
}

const titles = (ep: Run) => ep.chosen!.map((s) => s.title);

describe("minimum number of stories", () => {
  test("6 relevant stories: all six are used, no fill-ins, nothing older, and the writer is told they are all from the last 24 hours", async () => {
    const { call } = await fresh();
    const show = await makeShow(call);
    expect(show.minStories).toBe(4);
    feed([...ON.slice(0, 6).map((title, i) => ({ title, hoursAgo: 2 + i * 3 })), ...OFF.slice(0, 3).map((title, i) => ({ title, hoursAgo: 1 + i })), { title: ON[6]!, hoursAgo: 40 }]);
    const { ep } = await run(call, show.id);
    expect(ep.status).toBe("posted");
    expect(ep.chosen).toHaveLength(6);
    expect(titles(ep).sort()).toEqual(ON.slice(0, 6).sort());
    expect(ep.chosen!.some((s) => s.fillIn)).toBe(false);
    expect(ep.chosen!.every((s) => s.ageHours! < 24)).toBe(true);
    const req = fakeControl.writeRequests.at(-1)!;
    const sent = composePrompt(req);
    expect(sent).toContain("Published: within the last 24 hours");
    expect(sent).not.toContain("older than 24 hours");
    expect(sent).not.toContain("STORY AGES");
    const html = (await call("GET", `/episodes/${ep.id}`)).text;
    expect(html).not.toContain('data-testid="fill-in"');
  });

  test("2 relevant stories: two fill-ins make four, the less related one from today first, then the newest older one; both shown and told by age", async () => {
    const { call } = await fresh();
    const show = await makeShow(call);
    feed([
      { title: ON[0]!, hoursAgo: 3 },
      { title: ON[1]!, hoursAgo: 10 },
      { title: OFF[0]!, hoursAgo: 5 },
      { title: OFF[1]!, hoursAgo: 40 }, // older and off-subject: not needed
      { title: ON[2]!, hoursAgo: 30 }, // older, on-subject, inside the 36-hour step
      { title: ON[3]!, hoursAgo: 80 },
      { title: ON[4]!, hoursAgo: 24 * 9 }, // more than 7 days old: never used
    ]);
    const { ep } = await run(call, show.id);
    expect(ep.status).toBe("posted");
    expect(titles(ep)).toEqual([ON[0], ON[1], OFF[0], ON[2]]);
    expect(ep.chosen!.map((s) => s.fillIn ?? "")).toEqual(["", "", "less related", "older"]);
    expect(ep.chosen![3]!.ageHours).toBeGreaterThanOrEqual(30);
    // The writer gets each story's age and is told to call the older one earlier news.
    const sent = composePrompt(fakeControl.writeRequests.at(-1)!);
    expect(sent).toContain("Published: about 1 day ago (older than 24 hours, so not today's news)");
    expect(sent).toContain("STORY AGES: Story 4 is from about 1 day ago. Speak of it honestly as earlier news");
    expect(sent).toContain("never as today's news");
    // The facts rule still stands.
    expect(sent).toContain("Use ONLY facts stated in the news material");
    // The episode page says which stories are fill-ins and how old they are.
    const html = (await call("GET", `/episodes/${ep.id}`)).text;
    expect(html).toContain("Fill-in: less closely related to the show&#39;s subject, 5 hours old");
    expect(html).toContain("Fill-in: older than 24 hours, 1 day old");
    expect(html).toContain('data-testid="fill-in-note"');
    // Every source, fill-ins too, is linked under the video.
    const up = fakeControl.youtubeUploads.at(-1)!;
    for (const s of ep.chosen!) expect(up.description).toContain(s.sources[0]!.url);
  });

  test("0 relevant stories: four real stories from the show's sources in the last 24 hours fill the episode, newest first", async () => {
    const { call } = await fresh();
    const show = await makeShow(call);
    feed(OFF.map((title, i) => ({ title, hoursAgo: 1 + i * 4 })));
    const { ep } = await run(call, show.id);
    expect(ep.status).toBe("posted");
    expect(titles(ep)).toEqual(OFF.slice(0, 4));
    expect(ep.chosen!.every((s) => s.fillIn === "less related")).toBe(true);
    expect(ep.video!.durationSec).toBeGreaterThanOrEqual(60);
    expect(ep.video!.durationSec).toBeLessThanOrEqual(300);
  });

  test("only old stories, fewer than four even over 7 days: Needs attention with the count, nothing made; Proceed anyway makes it with those stories told as earlier news", async () => {
    const { call } = await fresh();
    const show = await makeShow(call);
    feed([
      { title: ON[0]!, hoursAgo: 30 },
      { title: ON[1]!, hoursAgo: 55 },
      { title: ON[2]!, hoursAgo: 100 },
      { title: ON[3]!, hoursAgo: 24 * 10 },
    ]);
    const { ep, actions } = await run(call, show.id);
    expect(ep.status).toBe("needs_attention");
    expect(ep.error!.message).toContain("Only 3 stories were found for Volt Daily, and this show needs at least 4");
    expect(ep.chosen).toBeUndefined();
    expect(ep.found!.map((s) => s.title)).toEqual([ON[0], ON[1], ON[2]]);
    expect(fakeControl.writeRequests).toHaveLength(0);
    expect(fakeControl.heygenRequests).toHaveLength(0);
    expect(fakeControl.youtubeUploads).toHaveLength(0);
    expect(actions).toMatchObject({ proceed: true, startOver: true, retry: false });
    let html = (await call("GET", `/episodes/${ep.id}`)).text;
    expect(html).toContain('data-testid="btn-proceed"');
    expect(html).toContain("Proceed anyway");
    expect(html).toContain("Only 3 stories were found");
    expect(html).toContain('data-testid="found"');

    // Proceed anyway through the page's button.
    const res = await call("POST", `/episodes/${ep.id}/proceed`);
    expect([200, 302, 303]).toContain(res.status);
    await waitIdle();
    const done: Run = (await episode(call, ep.id)).episode;
    expect(done.status).toBe("posted");
    expect(titles(done)).toEqual([ON[0], ON[1], ON[2]]);
    expect(done.chosen!.every((s) => s.fillIn === "older")).toBe(true);
    const sent = composePrompt(fakeControl.writeRequests.at(-1)!);
    expect(sent).toContain("STORY AGES: Story 1 is from about 1 day ago; Story 2 is from about 2 days ago; Story 3 is from about 4 days ago. Speak of them honestly as earlier news");
    expect(sent).not.toContain("The other stories are from the last 24 hours");
    expect(fakeControl.youtubeUploads).toHaveLength(1);
    html = (await call("GET", `/episodes/${ep.id}`)).text;
    expect(html).not.toContain('data-testid="btn-proceed"');
    expect(html).toContain("Fill-in: older than 24 hours, 4 days old");
    // Proceed anyway is refused once the episode is no longer waiting for it.
    expect((await call("POST", `/api/episodes/${ep.id}/proceed`)).status).toBe(409);
  });

  test("the minimum is a per-show setting: saved from the form and the API, checked, and a show set to 2 uses its 2 stories with no fill-ins", async () => {
    const { call } = await fresh();
    const show = await makeShow(call);
    for (const bad of [0, 8, 2.5]) {
      const r = await call("PUT", `/api/shows/${show.id}`, { minStories: bad });
      expect(r.status).toBe(400);
      expect(r.json.error).toContain("The minimum number of stories must be a whole number from 1 to 7");
    }
    const edit = (await call("GET", `/shows/${show.id}/settings`)).text;
    expect(edit).toContain('name="minStories"');
    expect((await call("PUT", `/api/shows/${show.id}`, { minStories: 2 })).json.show.minStories).toBe(2);
    // Another show keeps the default.
    expect((await makeShow(call, { name: "Other" })).minStories).toBe(4);
    feed([{ title: ON[0]!, hoursAgo: 3 }, { title: ON[1]!, hoursAgo: 6 }, { title: OFF[0]!, hoursAgo: 2 }, { title: ON[2]!, hoursAgo: 30 }]);
    const { ep } = await run(call, show.id);
    expect(ep.status).toBe("posted");
    expect(titles(ep)).toEqual([ON[0], ON[1]]);
    expect(ep.chosen!.some((s) => s.fillIn)).toBe(false);
  });

  test("a custom template can place {story ages}; one without it still gets the ages in the news material and the earlier-news note", async () => {
    const { call } = await fresh();
    const custom = "Write {number of blocks} for {episode date} about {subject prompt}. Ages: {story ages} Separate stories with a line containing only ---.";
    const show = await makeShow(call, { template: custom });
    feed([{ title: ON[0]!, hoursAgo: 3 }, { title: ON[1]!, hoursAgo: 4 }, { title: ON[2]!, hoursAgo: 5 }, { title: ON[3]!, hoursAgo: 50 }]);
    await run(call, show.id);
    let sent = composePrompt(fakeControl.writeRequests.at(-1)!);
    expect(sent).toContain("Ages: Story 4 is from about 2 days ago. Speak of it honestly as earlier news");
    expect(sent).toContain("The other stories are from the last 24 hours.");
    expect(sent).not.toContain("STORY AGES:");
    expect(sent).not.toContain("{story ages}");

    const bare = "Write {number of blocks} about {subject prompt}. Separate stories with a line containing only ---.";
    expect((await call("PUT", `/api/shows/${show.id}`, { template: bare })).status).toBe(200);
    await run(call, show.id);
    sent = composePrompt(fakeControl.writeRequests.at(-1)!);
    expect(sent).toContain("STORY AGES: Story 4 is from about 2 days ago");
    expect(sent).toContain("Published: about 2 days ago (older than 24 hours, so not today's news)");
    // The ages come before the news material, which stays last.
    expect(sent.indexOf("STORY AGES")).toBeLessThan(sent.indexOf("<<<NEWS MATERIAL START>>>"));

    // All recent: the placeholder says so, and no note is added.
    feed(ON.slice(0, 4).map((title, i) => ({ title, hoursAgo: 1 + i })));
    expect((await call("PUT", `/api/shows/${show.id}`, { template: custom })).status).toBe(200);
    await run(call, show.id);
    sent = composePrompt(fakeControl.writeRequests.at(-1)!);
    expect(sent).toContain("Ages: All stories are from the last 24 hours.");
  });

  test("the news service is asked for the whole week only when the last 24 hours are short", async () => {
    const asked: number[] = [];
    const until = new Date("2026-03-10T12:00:00Z");
    const item = (title: string, hours: number): FeedItem => ({ outlet: "Wire", title, summary: title, url: `https://w.example.com/${encodeURIComponent(title)}`, publishedAt: new Date(until.getTime() - hours * 3600_000).toISOString() });
    const news = (recent: number): NewsService => ({
      async fetchSource() {
        return ON.slice(0, recent).map((t, i) => item(t, 1 + i));
      },
      async fetchKeyed(_s, since) {
        asked.push((until.getTime() - since.getTime()) / 3600_000);
        return asked.length > 1 ? [item(ON[7]!, 70), item(OFF[4]!, 24 * 8)] : [];
      },
    });
    const show = { sources: [FEED], searchTerms: [{ text: "electric cars", enabled: true }] };
    const full = await gatherStories(news(5), show, until);
    expect(asked).toEqual([24]);
    expect(full.older).toEqual([]);
    const short = await gatherStories(news(2), show, until);
    expect(asked).toEqual([24, 24, 168]);
    expect(short.stories).toHaveLength(2);
    expect(short.older.map((s) => s.title)).toEqual([ON[7]]);
    expect(short.older[0]!.ageHours).toBe(70);
  });
});
