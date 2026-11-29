// The YouTube upload sent in pieces, so a large video is never held in memory, and carried on from
// what arrived after a dropped piece.
import { afterEach, expect, test } from "bun:test";
import { fresh, store } from "./helpers";
import { realYoutube, UPLOAD_CHUNK } from "../src/services/real";


const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("YouTube upload goes in pieces with the right ranges, and carries on from what arrived after a dropped piece", async () => {
  await fresh();
  await store.saveSecrets({ googleClientId: "cid", googleClientSecret: "csec", youtubeRefreshToken: "rt" });
  const size = UPLOAD_CHUNK * 2 + 10;
  const video = new Uint8Array(size).map((_, i) => i % 251);
  const received = new Uint8Array(size);
  let have = 0;
  let dropped = false;
  const ranges: string[] = [];
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    if (url.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "at" });
    if (url === "https://cdn/v.mp4") {
      // Arrives in small parts, as a download does.
      let at = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (at >= size) return c.close();
          c.enqueue(video.slice(at, at + 1_000_000));
          at += 1_000_000;
        },
      });
      return new Response(body, { headers: { "content-length": String(size) } });
    }
    if (url.includes("uploadType=resumable")) {
      expect(new Headers(init.headers).get("x-upload-content-length")).toBe(String(size));
      return new Response(null, { status: 200, headers: { location: "https://upload/session" } });
    }
    if (url === "https://upload/session") {
      const range = new Headers(init.headers).get("content-range")!;
      ranges.push(range);
      const m = range.match(/^bytes (\d+)-(\d+)\/(\d+|\*)$/);
      if (m) {
        const from = Number(m[1]);
        const bytes = new Uint8Array(init.body);
        expect(bytes.byteLength).toBe(Number(m[2]) - from + 1);
        if (from >= UPLOAD_CHUNK && !dropped) {
          // The connection drops after YouTube kept 1,000 bytes of this piece.
          dropped = true;
          received.set(bytes.subarray(0, 1000), from);
          have = from + 1000;
          throw new TypeError("fetch failed: connection reset");
        }
        expect(from).toBe(have);
        received.set(bytes, from);
        have = from + bytes.byteLength;
      }
      if (have < size) return new Response(null, { status: 308, headers: { range: `bytes=0-${have - 1}` } });
      return Response.json({ id: "yt-big" });
    }
    return new Response("?", { status: 404 });
  }) as typeof fetch;
  const r = await realYoutube.upload({ videoUrl: "https://cdn/v.mp4", title: "T", description: "D", privacy: "private" });
  expect(r.videoId).toBe("yt-big");
  expect(ranges[0]).toBe(`bytes 0-${UPLOAD_CHUNK - 1}/${size}`);
  expect(ranges).toContain(`bytes */${size}`);
  expect(ranges).toContain(`bytes ${UPLOAD_CHUNK + 1000}-${2 * UPLOAD_CHUNK - 1}/${size}`);
  expect(ranges[ranges.length - 1]).toBe(`bytes ${2 * UPLOAD_CHUNK}-${size - 1}/${size}`);
  expect(Buffer.from(received).equals(Buffer.from(video))).toBe(true);
});

