// The writer's answer is read tolerantly: blocks separated by ***, headings or numbers are accepted,
// blocks are matched to stories by headline, only missing stories are asked for again, and stories
// still missing after the last try are left out while the show's minimum is met. Below the minimum
// the episode waits for "Proceed anyway" instead of failing, with the start of the writer's answer
// on the page. Also: several items from one outlet are never merged into one story, and newsletter
// roundups come after single stories.
import { describe, expect, test } from "bun:test";
import { episode, fakeControl, fresh, waitIdle } from "./helpers";
import { readParts } from "../src/pipeline/script";
import { dedupe, isRoundup } from "../src/pipeline/dedupe";
import { chooseStories } from "../src/pipeline/gather";
import type { FeedItem, WriteRequest } from "../src/services/types";
import type { Run, Story } from "../src/types";

type Call = Awaited<ReturnType<typeof fresh>>["call"];

const TITLES = [
  "Carmaker opens a battery plant for electric trucks",
  "Charging network adds fast chargers on highways",
  "Solid state batteries pass a winter road test",
  "City buses switch to electric drive next spring",
  "Used electric cars get cheaper as supply grows",
];
const FEED = { name: "Car Wire", url: "https://cars.example.com/feed", enabled: true };

const story = (i: number): Story => ({
  id: `s${i + 1}`,
  title: TITLES[i]!,
  summary: `${TITLES[i]}, the report said.`,
  publishedAt: new Date().toISOString(),
  sources: [{ outlet: "Car Wire", title: TITLES[i]!, url: `https://cars.example.com/${i}`, publishedAt: new Date().toISOString() }],
});
const five = TITLES.map((_, i) => story(i));
/** n words in three sentences, so a story (with its opening sentence) has four: inside the 3 to 6 a show allows unless changed. */
const words = (n: number) => Array.from({ length: n }, (_, i) => (i === n - 1 || i === Math.floor(n / 3) - 1 || i === Math.floor((2 * n) / 3) - 1 ? "detail." : "detail")).join(" ");
const block = (s: Story, n = 30) => `HEADLINE: ${s.title}\nTICKER: NONE\n${s.title}, Car Wire reports. ${words(n)}`;

describe("reading the writer's blocks", () => {
  test("one combined piece for five stories is not used, and says why", () => {
    const r = readParts(`HEADLINE: Today's electric car news\nTICKER: NONE\n${five.map((s) => s.title).join(". ")}. ${words(100)}`, five);
    expect(r.parts).toHaveLength(0);
    expect(r.missing).toHaveLength(5);
    expect(r.reason).toContain("one combined piece");
  });

  test("blocks separated by *** or headings are all read", () => {
    const stars = readParts(five.map((s) => block(s)).join("\n\n***\n\n"), five);
    expect(stars.parts.map((p) => p.storyId)).toEqual(["s1", "s2", "s3", "s4", "s5"]);
    const spaced = readParts(five.map((s) => block(s)).join("\n- - -\n"), five);
    expect(spaced.missing).toHaveLength(0);
    const headings = readParts(five.map((s, i) => `## Story ${i + 1}: ${s.title}\n${s.title}, Car Wire reports. ${words(20)}`).join("\n\n"), five);
    expect(headings.missing).toHaveLength(0);
    expect(headings.parts[2]!.headline).toBe(TITLES[2]);
    const numbered = readParts(five.map((s, i) => `**${i + 1}. ${s.title}**\n${s.title}, Car Wire reports. ${words(20)}`).join("\n\n"), five);
    expect(numbered.missing).toHaveLength(0);
  });

  test("three of five blocks, out of order, are matched by headline", () => {
    const r = readParts([block(five[3]!), block(five[0]!), block(five[2]!)].join("\n---\n"), five);
    expect(r.parts.map((p) => p.storyId)).toEqual(["s1", "s3", "s4"]);
    expect(r.missing.map((s) => s.id)).toEqual(["s2", "s5"]);
    expect(r.reason).toContain("3 of the 5");
  });
});

/** A good answer for whatever stories the request holds, at about the target length. */
const good = (req: WriteRequest) => req.stories.map((s) => block(s, Math.ceil(req.targetWords / req.stories.length))).join("\n---\n");

async function setup(writer: (req: WriteRequest, n: number) => string, minStories = 4) {
  const { call } = await fresh();
  fakeControl.feedItems = (source, now) =>
    source.name !== FEED.name
      ? []
      : TITLES.map((title, i) => ({ outlet: FEED.name, title, summary: `${title}, the report said.`, url: `https://cars.example.com/story-${i}`, publishedAt: new Date(now - (i + 1) * 3600_000).toISOString() }));
  let n = 0;
  fakeControl.writeVia = async (req) => writer(req, n++);
  const r = await call("POST", "/api/shows", { name: "Volt Daily", prompt: "A daily show about electric cars, buses, chargers and batteries.", avatarId: "avatar-anna", voiceId: "voice-clear", sources: [FEED], minStories });
  expect(r.status).toBe(201);
  return { call, showId: r.json.show.id as string };
}

async function run(call: Call, showId: string) {
  const r = await call("POST", "/api/runs", { showId, confirm: true });
  expect(r.status).toBe(202);
  await waitIdle();
  return r.json.episode.id as string;
}
const ep = async (call: Call, id: string) => (await episode(call, id)) as { episode: Run; actions: Record<string, boolean> };
const page = async (call: Call, id: string) => (await call("GET", `/episodes/${id}`)).text.replace(/&#39;/g, "'").replace(/&quot;/g, '"');

describe("writing an episode with an unreliable writer", () => {
  test("one combined block, then a proper answer: the episode is made, and the rejected answer is shown", async () => {
    const { call, showId } = await setup((req, n) => (n === 0 ? `HEADLINE: Electric Intelligence Brief\nTICKER: NONE\nA combined digest of everything today. ${words(200)}` : good(req)));
    const id = await run(call, showId);
    const { episode: e } = await ep(call, id);
    expect(["review", "posted"]).toContain(e.status);
    expect(e.parts).toHaveLength(5);
    expect(e.writing!.attempts[0]!.answer).toContain("A combined digest of everything today");
    expect(await page(call, id)).toContain("The writer's answer began: “HEADLINE: Electric Intelligence Brief");
  });

  test("blocks separated by *** are accepted at once", async () => {
    const { call, showId } = await setup((req) => good(req).replaceAll("\n---\n", "\n\n***\n\n"));
    const { episode: e } = await ep(call, await run(call, showId));
    expect(["review", "posted"]).toContain(e.status);
    expect(e.writing!.attempts).toHaveLength(1);
  });

  test("three of five: only the two missing stories are asked for again, and all five are used", async () => {
    const asked: string[][] = [];
    const { call, showId } = await setup((req, n) => {
      asked.push(req.stories.map((s) => s.title));
      return n === 0 ? req.stories.slice(0, 3).map((s) => block(s, 60)).join("\n---\n") : good(req);
    });
    const { episode: e } = await ep(call, await run(call, showId));
    expect(["review", "posted"]).toContain(e.status);
    expect(asked[1]).toHaveLength(2);
    expect(e.parts!.map((p) => p.headline)).toEqual(e.chosen!.map((s) => s.title));
    expect(e.parts).toHaveLength(5);
  });

  test("three of five every time with a minimum of 3: the two missing stories are left out", async () => {
    const { call, showId } = await setup((req) => req.stories.slice(0, Math.min(3, req.stories.length === 2 ? 0 : 3)).map((s) => block(s, 90)).join("\n---\n") || "Sorry.", 3);
    const { episode: e } = await ep(call, await run(call, showId));
    expect(["review", "posted"]).toContain(e.status);
    expect(e.chosen).toHaveLength(3);
    expect(e.parts).toHaveLength(3);
  });

  test("below the minimum the episode needs attention, not failed, and Proceed anyway uses the blocks written", async () => {
    const { call, showId } = await setup((req) => (req.stories.length === 5 ? req.stories.slice(0, 3).map((s) => block(s, 90)).join("\n---\n") : "I could not write those."));
    const id = await run(call, showId);
    let { episode: e, actions } = await ep(call, id);
    expect(e.status).toBe("needs_attention");
    expect(actions.proceed).toBe(true);
    expect(e.error!.message).toContain("wrote 3 of the 5 stories");
    expect(e.error!.message).toContain('Its last answer began: "I could not write those."');
    expect(await page(call, id)).toContain("Proceed anyway");
    expect((await call("POST", `/api/episodes/${id}/proceed`)).status).toBeLessThan(300);
    await waitIdle();
    ({ episode: e } = await ep(call, id));
    expect(["review", "posted"]).toContain(e.status);
    expect(e.parts).toHaveLength(3);
  });

  test("a writer that only ever returns one block: needs attention with the reason and its answer", async () => {
    const { call, showId } = await setup(() => `Here is today's digest. ${words(200)}`);
    const id = await run(call, showId);
    const { episode: e, actions } = await ep(call, id);
    expect(e.status).toBe("needs_attention");
    expect(actions.proceed).toBe(true);
    expect(e.error!.message).toContain("one combined piece");
    expect(e.error!.message).toContain("Here is today's digest.");
  });
});

describe("grouping stories", () => {
  const now = Date.now();
  const item = (outlet: string, title: string, url: string, h = 1): FeedItem => ({ outlet, title, summary: title, url, publishedAt: new Date(now - h * 3600_000).toISOString() });
  const window = [new Date(now - 24 * 3600_000), new Date(now)] as const;

  test("several items from one outlet are never merged, however alike their titles", () => {
    const items = [1, 2, 3, 4, 5].map((i) => item("Automotive World", "E-Mobility Intelligence Brief – November 26, 2026", `https://aw.example.com/${i}`, i));
    const stories = dedupe(items, ...window);
    expect(stories).toHaveLength(5);
    expect(stories.every((s) => s.sources.length === 1)).toBe(true);
  });

  test("the same story from different outlets, or the same link, is merged", () => {
    const stories = dedupe(
      [
        item("Car Wire", "Tesla recalls 10,000 cars over brake fault", "https://a.example.com/1"),
        item("Auto Daily", "Tesla recalls 10,000 cars over a brake fault", "https://b.example.com/9"),
        item("Car Wire", "Tesla recalls cars", "https://a.example.com/1"),
      ],
      ...window,
    );
    expect(stories).toHaveLength(1);
    expect(stories[0]!.sources).toHaveLength(2);
  });

  test("with many stories found, single stories are chosen before newsletter roundups", () => {
    const WORDS = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango".split(" ");
    const singles = WORDS.map((w, i) => item(`Outlet ${i}`, `Electric car ${w} ${w}ville unveils ${w}power battery`, `https://n.example.com/${i}`, 2));
    const briefs = Array.from({ length: 6 }, (_, i) => item("Automotive World", `Electric Vehicle Intelligence Brief – edition ${i}`, `https://aw.example.com/b${i}`, 1));
    const stories = dedupe([...briefs, ...singles], ...window);
    expect(stories).toHaveLength(26);
    const chosen = chooseStories(stories, "A daily show about electric cars.", 6, { minStories: 4 });
    expect(chosen).toHaveLength(6);
    expect(chosen.some((s) => isRoundup(s.title))).toBe(false);
    expect(isRoundup("Software-Defined Vehicle Intelligence Brief")).toBe(true);
    expect(isRoundup("Tesla recalls 10,000 cars")).toBe(false);
  });
});
