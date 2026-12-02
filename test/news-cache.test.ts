// A news feed read successfully is kept for 30 minutes: asked for again in that time it is answered
// from memory, by feed address, for every show; a failed read is never kept.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { clearNewsCache, newsCacheMs, realNews } from "../src/services/real";

const realFetch = globalThis.fetch;
const realNow = Date.now;
let now = realNow();
let reads: string[] = [];
let answer: (url: string) => Response;
const feed = (title: string) =>
  new Response(`<?xml version="1.0"?><rss version="2.0"><channel><title>T</title><item><title>${title}</title><link>https://e.example/${encodeURIComponent(title)}</link><pubDate>Mon, 30 Nov 2026 10:00:00 GMT</pubDate><description>About ${title}.</description></item></channel></rss>`, { headers: { "content-type": "application/rss+xml" } });

beforeEach(() => {
  clearNewsCache();
  delete process.env.NEWS_CACHE_MINUTES;
  now = realNow();
  reads = [];
  Date.now = () => now;
  globalThis.fetch = (async (input: any) => {
    reads.push(String(input));
    return answer(String(input));
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  Date.now = realNow;
  delete process.env.NEWS_CACHE_MINUTES;
  clearNewsCache();
});
const minutes = (m: number) => void (now += m * 60_000);
const A = { name: "Alpha Wire", url: "https://alpha.example/feed", enabled: true };

test("a feed read successfully is not read again for 30 minutes, then it is", async () => {
  expect(newsCacheMs()).toBe(30 * 60_000);
  answer = () => feed("First story");
  const first = await realNews.fetchSource(A);
  expect(first.map((i) => i.title)).toEqual(["First story"]);
  answer = () => feed("Second story");
  minutes(29);
  expect((await realNews.fetchSource(A)).map((i) => i.title)).toEqual(["First story"]);
  expect(reads).toHaveLength(1);
  minutes(2);
  expect((await realNews.fetchSource(A)).map((i) => i.title)).toEqual(["Second story"]);
  expect(reads).toHaveLength(2);
});

test("kept by feed address, so two shows share one read and each sees its own name for the outlet", async () => {
  answer = () => feed("Shared story");
  await realNews.fetchSource(A);
  const other = await realNews.fetchSource({ name: "Alpha (my name for it)", url: A.url, enabled: true });
  expect(reads).toHaveLength(1);
  expect(other[0]).toMatchObject({ outlet: "Alpha (my name for it)", title: "Shared story" });
  // A different feed is its own read; changing what came back does not change what is kept.
  other[0]!.title = "changed by the caller";
  await realNews.fetchSource({ name: "Beta", url: "https://beta.example/feed", enabled: true });
  expect(reads).toEqual([A.url, "https://beta.example/feed"]);
  expect((await realNews.fetchSource(A))[0]!.title).toBe("Shared story");
});

test("a failed read is never kept, an empty feed is, and the Test button's fresh read goes out and renews what is kept", async () => {
  answer = () => new Response("gone", { status: 404 });
  await expect(realNews.fetchSource(A)).rejects.toThrow();
  const failedReads = reads.length;
  answer = () => feed("Back again");
  expect((await realNews.fetchSource(A))[0]!.title).toBe("Back again");
  expect(reads.length).toBe(failedReads + 1);

  answer = () => feed("Fresher");
  expect((await realNews.fetchSource(A, { fresh: true }))[0]!.title).toBe("Fresher");
  expect(reads.length).toBe(failedReads + 2);
  expect((await realNews.fetchSource(A))[0]!.title).toBe("Fresher");
  expect(reads.length).toBe(failedReads + 2);

  const empty = { name: "Quiet", url: "https://quiet.example/feed", enabled: true };
  answer = () => new Response(`<?xml version="1.0"?><rss version="2.0"><channel><title>T</title></channel></rss>`);
  expect(await realNews.fetchSource(empty)).toEqual([]);
  expect(await realNews.fetchSource(empty)).toEqual([]);
  expect(reads.filter((u) => u === empty.url)).toHaveLength(1);
});

test("NEWS_CACHE_MINUTES sets how long, and 0 turns keeping off", async () => {
  answer = () => feed("Story");
  process.env.NEWS_CACHE_MINUTES = "90";
  await realNews.fetchSource(A);
  minutes(89);
  await realNews.fetchSource(A);
  expect(reads).toHaveLength(1);
  process.env.NEWS_CACHE_MINUTES = "0";
  await realNews.fetchSource(A);
  await realNews.fetchSource(A);
  expect(reads).toHaveLength(3);
});
