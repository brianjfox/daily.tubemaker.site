import { describe, expect, test } from "bun:test";
import { parseFeed } from "../src/services/feed";

describe("feed reader", () => {
  test("reads RSS 2.0 items with CDATA, entities and dates", () => {
    const items = parseFeed(`<?xml version="1.0"?><rss version="2.0"><channel><title>Site</title>
      <item><title><![CDATA[AI & <b>chips</b>]]></title><link>https://ex.com/a?x=1&amp;y=2</link>
      <description>&lt;p&gt;Big &amp; news&lt;/p&gt;</description><pubDate>Tue, 24 Nov 2026 10:00:00 GMT</pubDate></item>
      <item><title>Second</title><link>https://ex.com/b</link><content:encoded><![CDATA[<p>Body</p>]]></content:encoded><dc:date>2026-11-23T08:00:00Z</dc:date></item>
    </channel></rss>`);
    expect(items).toEqual([
      { title: "AI & <b>chips</b>", link: "https://ex.com/a?x=1&y=2", summary: "<p>Big & news</p>", date: "Tue, 24 Nov 2026 10:00:00 GMT" },
      { title: "Second", link: "https://ex.com/b", summary: "<p>Body</p>", date: "2026-11-23T08:00:00Z" },
    ]);
  });

  test("reads Atom entries, preferring the alternate link", () => {
    const items = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom"><title>Blog</title>
      <entry><title type="html">Model &#8220;launch&#8221;</title><link rel="self" href="https://ex.com/self"/>
      <link rel="alternate" href="https://ex.com/post"/><summary>Short</summary><updated>2026-11-20T00:00:00Z</updated></entry></feed>`);
    expect(items).toEqual([{ title: "Model \u201claunch\u201d", link: "https://ex.com/post", summary: "Short", date: "2026-11-20T00:00:00Z" }]);
  });

  test("an empty feed has no items; text that is no feed is an error", () => {
    expect(parseFeed(`<rss><channel><title>x</title></channel></rss>`)).toEqual([]);
    expect(() => parseFeed("<html><body>Not found</body></html>")).toThrow();
  });
});
