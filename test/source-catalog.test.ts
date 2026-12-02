// The built-in publications: the catalog itself, how a show's sources are split into built-in and
// its own, and the show page's grouped list with switches, where saving keeps every source a show had.
import { describe, expect, test } from "bun:test";
import { catalogFor, feedKey, SOURCE_CATALOG, SOURCE_CATEGORIES, splitSources } from "../src/shows/catalog";
import type { Show } from "../src/show-types";
import { fresh } from "./helpers";

type App = Awaited<ReturnType<typeof fresh>>["app"];
const post = async (app: App, cookie: string, path: string, fields: Record<string, string>) => {
  const res = await app.request(path, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
  return { status: res.status, location: decodeURIComponent(res.headers.get("location") ?? ""), text: await res.text() };
};
/** The show form as the page sends it: every named field with its value, checkboxes only when ticked. */
function formOf(html: string): Record<string, string> {
  const form = html.match(/<form method="post" action="[^"]*" id="show-form">[\s\S]*?<\/form>/)![0];
  const out: Record<string, string> = {};
  const un = (v: string) => v.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  for (const m of form.matchAll(/<input\b[^>]*>/g)) {
    const tag = m[0];
    const name = /\bname="([^"]*)"/.exec(tag)?.[1];
    if (!name) continue;
    const type = /\btype="([^"]*)"/.exec(tag)?.[1] ?? "text";
    if ((type === "checkbox" || type === "radio") && !/\bchecked\b/.test(tag)) continue;
    out[name] = un(/\bvalue="([^"]*)"/.exec(tag)?.[1] ?? "");
  }
  for (const m of form.matchAll(/<textarea\b[^>]*\bname="([^"]*)"[^>]*>([\s\S]*?)<\/textarea>/g)) out[m[1]!] = un(m[2]!);
  for (const m of form.matchAll(/<select\b[^>]*\bname="([^"]*)"[^>]*>([\s\S]*?)<\/select>/g)) out[m[1]!] = un(/<option value="([^"]*)" selected/.exec(m[2]!)?.[1] ?? /<option value="([^"]*)"/.exec(m[2]!)?.[1] ?? "");
  return out;
}

describe("the built-in publications", () => {
  test("50 publications, each with a name, a description, a kind and its own https feed address", () => {
    expect(SOURCE_CATALOG).toHaveLength(50);
    expect(new Set(SOURCE_CATALOG.map((s) => s.id)).size).toBe(50);
    expect(new Set(SOURCE_CATALOG.map((s) => feedKey(s.url))).size).toBe(50);
    for (const s of SOURCE_CATALOG) {
      expect(s.name && s.description).toBeTruthy();
      expect(SOURCE_CATEGORIES).toContain(s.category);
      expect(new URL(s.url).protocol).toBe("https:");
      expect(s.id).toMatch(/^[a-z0-9-]+$/);
    }
    for (const c of SOURCE_CATEGORIES) expect(SOURCE_CATALOG.some((s) => s.category === c)).toBe(true);
  });

  test("a feed is told apart by its address, whatever the scheme, www or closing slash; anything else is the show's own", () => {
    expect(catalogFor("http://www.techcrunch.com/feed")?.id).toBe("techcrunch");
    expect(catalogFor("https://techcrunch.com/category/artificial-intelligence/feed/")).toBeUndefined();
    const split = splitSources([
      { name: "TechCrunch AI", url: "https://techcrunch.com/category/artificial-intelligence/feed/", enabled: true },
      { name: "BBC", url: "https://feeds.bbci.co.uk/news/rss.xml", enabled: true },
      { name: "NPR", url: "https://feeds.npr.org/1001/rss.xml", enabled: false },
    ]);
    expect(split.own.map((s) => s.name)).toEqual(["TechCrunch AI"]);
    expect(split.builtIn.filter((s) => s.enabled).map((s) => s.id)).toEqual(["bbc-news"]);
    expect(split.builtIn).toHaveLength(50);
  });
});

describe("a show's news sources", () => {
  test("the page groups the built-in publications by kind with switches, and lists the feeds the show already had as its own", async () => {
    const { call } = await fresh();
    const before = (await call("GET", "/api/shows/ai-daily")).json.show as Show;
    expect(before.sources.length).toBeGreaterThan(0);
    const page = (await call("GET", "/shows/ai-daily/settings")).text;
    for (const c of SOURCE_CATEGORIES) expect(page).toContain(`data-testid="sources-${c}-card"`);
    expect(page.match(/<input type="checkbox" class="switch" name="cat_/g)).toHaveLength(50);
    expect(page.match(/data-testid="own-source"/g)).toHaveLength(before.sources.length);
    for (const s of before.sources) expect(page).toContain(`value="${s.url}"`);
    expect(page).toContain('data-testid="sources-search"');
    expect(page).toContain('data-testid="sources-filter-own"');
    expect(page).toContain(`0</span> of 50 built-in publications are on`);
    expect((await call("GET", "/api/sources/catalog")).json.sources).toHaveLength(50);
  });

  test("saving the page as it is loses nothing; switching publications on adds them, off removes them, and the show's own stay", async () => {
    const { call, app, cookie } = await fresh();
    const before = (await call("GET", "/api/shows/ai-daily")).json.show as Show;
    const fields = formOf((await call("GET", "/shows/ai-daily/settings")).text);
    expect((await post(app, cookie, "/shows/ai-daily", fields)).location).toContain("Show saved");
    expect((await call("GET", "/api/shows/ai-daily")).json.show.sources).toEqual(before.sources);

    const on = await post(app, cookie, "/shows/ai-daily", { ...fields, "cat_bbc-news": "1", cat_nasa: "1" });
    expect(on.location).toContain("Show saved");
    const withTwo = (await call("GET", "/api/shows/ai-daily")).json.show as Show;
    expect(withTwo.sources).toEqual([
      ...before.sources,
      { name: "BBC News", url: "https://feeds.bbci.co.uk/news/rss.xml", enabled: true },
      { name: "NASA", url: "https://www.nasa.gov/news-release/feed/", enabled: true },
    ]);
    const page = (await call("GET", "/shows/ai-daily/settings")).text;
    expect(page).toMatch(/name="cat_bbc-news" value="1" checked=""/);
    expect(page).toMatch(/name="cat_nasa" value="1" checked=""/);
    expect(page).not.toMatch(/name="cat_npr" value="1" checked/);
    expect(page).toContain(`2</span> of 50 built-in publications are on`);
    // Built-in ones are not listed a second time among the show's own.
    expect(page.match(/data-testid="own-source"/g)).toHaveLength(before.sources.length);

    // Saved again from the page: NASA switched off, one feed of the show's own switched off, a new one typed in.
    const next = formOf(page);
    delete next.cat_nasa;
    delete next.src_on_0;
    const n = before.sources.length;
    next[`src_name_${n}`] = "";
    next[`src_url_${n}`] = "https://Example.org/feed.xml";
    expect((await post(app, cookie, "/shows/ai-daily", next)).location).toContain("Show saved");
    const after = (await call("GET", "/api/shows/ai-daily")).json.show as Show;
    expect(after.sources).toEqual([
      { ...before.sources[0]!, enabled: false },
      ...before.sources.slice(1),
      { name: "example.org", url: "https://example.org/feed.xml", enabled: true },
      { name: "BBC News", url: "https://feeds.bbci.co.uk/news/rss.xml", enabled: true },
    ]);
  });

  test("a new show can pick built-in publications when it is created", async () => {
    const { call, app, cookie } = await fresh();
    const page = (await call("GET", "/shows/new")).text;
    expect(page.match(/<input type="checkbox" class="switch" name="cat_/g)).toHaveLength(50);
    const made = await post(app, cookie, "/shows", { name: "Health Daily", prompt: "Health news.", privacy: "private", runTime: "", cat_stat: "1" });
    const id = made.location.split("/shows/")[1]!.split("/settings?")[0]!;
    expect((await call("GET", `/api/shows/${id}`)).json.show.sources).toEqual([{ name: "STAT", url: "https://www.statnews.com/feed/", enabled: true }]);
  });
});
