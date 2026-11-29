import { describe, expect, test } from "bun:test";
import { budget, countWords, MAX_CHARS, writeScript } from "../src/pipeline/script";
import { dedupe, rank } from "../src/pipeline/dedupe";
import type { WriterService } from "../src/services/types";
import type { Story } from "../src/types";

const story = (i: number): Story => ({ id: `s${i}`, title: `Story ${i}`, summary: "x", publishedAt: new Date().toISOString(), sources: [] });
/** n words in sentences of 45, so a one-story script of a few hundred words stays inside the sentences allowed for one story. */
const words = (n: number) => Array.from({ length: n }, (_, i) => ((i + 1) % 45 === 0 || i === n - 1 ? "word." : "word")).join(" ");

function scripted(lengths: number[]): WriterService & { calls: number; feedback: (string | undefined)[] } {
  const w = {
    calls: 0,
    feedback: [] as (string | undefined)[],
    async write(req: { feedback?: string }) {
      w.feedback.push(req.feedback);
      return words(lengths[Math.min(w.calls++, lengths.length - 1)]!);
    },
    async test() {
      return "";
    },
  };
  return w;
}

describe("script length (AC-3)", () => {
  test("budget keeps scripts between about 1 and 5 minutes at the voice pace", () => {
    for (const wpm of [120, 150, 180]) {
      for (const n of [1, 3, 10]) {
        const b = budget(wpm, n);
        expect(b.minWords / wpm).toBeGreaterThan(1);
        expect(b.maxWords / wpm).toBeLessThan(5);
        expect(b.targetWords).toBeGreaterThanOrEqual(b.minWords);
        expect(b.targetWords).toBeLessThanOrEqual(b.maxWords);
      }
    }
  });

  test("a script in range is used as written", async () => {
    const w = scripted([400]);
    const r = await writeScript(w, [story(1)], "today", 150);
    expect(r.words).toBe(400);
    expect(w.calls).toBe(1);
  });

  test("a script too short or too long is rewritten with feedback", async () => {
    const w = scripted([50, 900, 450]);
    const r = await writeScript(w, [story(1)], "today", 150);
    expect(w.calls).toBe(3);
    expect(w.feedback[1]).toContain("at least");
    expect(w.feedback[2]).toContain("at most");
    expect(r.words).toBe(450);
  });

  test("a script still too long after rewrites is trimmed to fit, within HeyGen's character cap", async () => {
    const w = scripted([2000]);
    const r = await writeScript(w, [story(1)], "today", 150);
    const b = budget(150, 1);
    expect(r.words).toBeLessThanOrEqual(b.maxWords);
    expect(r.words).toBeGreaterThanOrEqual(b.minWords);
    expect(r.script.length).toBeLessThanOrEqual(MAX_CHARS);
  });

  test("a script still too short after rewrites fails with a plain reason", async () => {
    await expect(writeScript(scripted([20]), [story(1)], "today", 150)).rejects.toThrow(/outside the/);
  });

  test("countWords", () => expect(countWords("  one two\nthree ")).toBe(3));
});

describe("duplicate merging (AC-2)", () => {
  const now = new Date("2026-01-02T12:00:00Z");
  const since = new Date(now.getTime() - 24 * 3600_000);
  const item = (outlet: string, title: string, hoursAgo: number, url = `https://x/${outlet}/${title.length}`) => ({
    outlet,
    title,
    summary: `${outlet} summary`,
    url,
    publishedAt: new Date(now.getTime() - hoursAgo * 3600_000).toISOString(),
  });

  test("same event from two outlets becomes one story with both sources; old items are left out", () => {
    const stories = dedupe(
      [
        item("TechCrunch", "OpenAI launches GPT-6 for developers", 2),
        item("The Verge", "OpenAI launches GPT-6 for developers today", 1),
        item("Wired", "EU agrees on new AI liability rules", 5),
        item("Wired", "An old story about robots", 30),
      ],
      since,
      now,
    );
    expect(stories).toHaveLength(2);
    const gpt = stories.find((s) => s.title.includes("GPT-6"))!;
    expect(gpt.sources.map((s) => s.outlet).sort()).toEqual(["TechCrunch", "The Verge"]);
    expect(stories.some((s) => s.title.includes("old story"))).toBe(false);
    expect(rank(stories)[0]!.title).toContain("GPT-6");
  });
});

describe("news sources", () => {
  test("saved Guardian and VentureBeat addresses that stopped working are replaced when settings are read", async () => {
    const { SettingsSchema } = await import("../src/types");
    const s = SettingsSchema.parse({
      sources: [
        { name: "VentureBeat", url: "https://venturebeat.com/category/ai/feed/", enabled: true },
        { name: "The Guardian", url: "https://www.theguardian.com/technology/artificialintelligence/rss", enabled: false },
        { name: "Mine", url: "https://example.com/feed", enabled: true },
      ],
    });
    expect(s.sources).toEqual([
      { name: "VentureBeat", url: "https://feeds.feedburner.com/venturebeat/SZYF", enabled: true },
      { name: "The Guardian", url: "https://www.theguardian.com/technology/artificialintelligenceai/rss", enabled: false },
      { name: "Mine", url: "https://example.com/feed", enabled: true },
    ]);
  });
});
