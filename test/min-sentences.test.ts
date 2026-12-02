// Sentences per story, a show setting (3 to 6 unless changed): how sentences are counted, the rule
// in the writing instructions, a story outside the range asked for again on its own, and what
// happens to one still outside it after the last try.
import { describe, expect, test } from "bun:test";
import { instructionsText, sentencesRule } from "../src/pipeline/compose";
import { budget, countSentences, MAX_DRAFTS, sentenceRange, splitSentences, takeDraft } from "../src/pipeline/script";
import { ShowFieldsSchema } from "../src/show-types";
import { fakeControl, fresh, runNowAndWait } from "./helpers";
import type { Run, Story } from "../src/types";

const story = (n: number, title: string): Story => ({ id: `s${n}`, title, summary: `${title}, the report said.`, publishedAt: "2026-01-01T00:00:00Z", sources: [{ outlet: "Car Wire", title, url: `https://e.example/${n}`, publishedAt: "2026-01-01T00:00:00Z" }] });
const stories = [story(1, "Battery plant opens in Ohio"), story(2, "Charging network doubles in size"), story(3, "Truck maker recalls ten thousand vans")];
const told = (s: Story, sentences: number) => [`${s.title}, Car Wire reports.`, ...Array.from({ length: sentences - 1 }, (_, i) => `Detail number ${i + 1} was given this week.`)].join(" ");
const block = (s: Story, words: string) => `HEADLINE: ${s.title}\nTICKER: NONE\n${words}`;
const draftOf = (counts: number[]) => stories.map((s, i) => block(s, told(s, counts[i]!))).join("\n---\n");
const b = { ...budget(150, 3, 0), minWords: 20, maxWords: 600 };
const range = { min: 3, max: 6 };

describe("sentences per story", () => {
  test("sentences are counted the way a listener hears them", () => {
    expect(countSentences("One. Two! Three? Four.")).toBe(4);
    expect(countSentences("Sales rose 3.5 percent to $2.1 billion. That beat forecasts.")).toBe(2);
    expect(countSentences("Dr. Smith of Acme Inc. spoke to U.S. regulators. They agreed.")).toBe(2);
    expect(countSentences('The chief said "we are ready." Then the plant opened.')).toBe(2);
    expect(countSentences("It opens at example.com today. No end mark here")).toBe(2);
    expect(countSentences("Wait... what happened? Nobody knows.")).toBe(3);
    expect(countSentences("**Big news** for the U.S.")).toBe(1);
    expect(countSentences("")).toBe(0);
    expect(splitSentences("Dr. Smith spoke.  They agreed! Why?")).toEqual(["Dr. Smith spoke.", "They agreed!", "Why?"]);
  });

  test("a show's settings: 3 and 6 unless changed, whole numbers from 1 to 12, the maximum never under the minimum", async () => {
    const d = ShowFieldsSchema.parse({ name: "X", prompt: "p" });
    expect([d.minSentences, d.maxSentences]).toEqual([3, 6]);
    expect(ShowFieldsSchema.safeParse({ name: "X", prompt: "p", minSentences: 0 }).success).toBe(false);
    expect(ShowFieldsSchema.safeParse({ name: "X", prompt: "p", maxSentences: 13 }).success).toBe(false);
    const { call } = await fresh();
    const page = (await call("GET", "/shows/ai-daily/settings")).text;
    expect(page).toMatch(/name="minSentences"[^>]*value="3"/);
    expect(page).toMatch(/name="maxSentences"[^>]*value="6"/);
    const saved = await call("PUT", "/api/shows/ai-daily", { minSentences: 2, maxSentences: 4 });
    expect([saved.json.show.minSentences, saved.json.show.maxSentences]).toEqual([2, 4]);
    const bad = await call("PUT", "/api/shows/ai-daily", { minSentences: 5, maxSentences: 4 });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toContain("the maximum sentences per story (4) cannot be less than the minimum (5)");
    expect((await call("PUT", "/api/shows/ai-daily", { maxSentences: 20 })).json.error).toContain("whole number from 1 to 12");
  });

  test("the writer is told the show's numbers, also when the show's own instructions leave the rule out", () => {
    const req = { prompt: "Cars", stories, date: "1 January 2026", minWords: 150, maxWords: 600, targetWords: 300, signOn: "Hi.", signOff: "Bye." };
    expect(instructionsText(req)).toContain(`- ${sentencesRule(3, 6)}`);
    expect(instructionsText({ ...req, minSentences: 2, maxSentences: 4 })).toContain("Each story's spoken words are 2 to 4 full sentences: no fewer than 2 and no more than 4.");
    const own = instructionsText({ ...req, minSentences: 5, maxSentences: 8, template: "Write {number of blocks} about {subject prompt}, separated by a line containing only ---." });
    expect(own.endsWith(sentencesRule(5, 8))).toBe(true);
    const placed = instructionsText({ ...req, minSentences: 5, maxSentences: 8, template: "Write {number of blocks}, {minimum sentences} to {maximum sentences} sentences each, separated by a line containing only ---." });
    expect(placed).toContain("5 to 8 sentences each");
  });

  test("with one or two stories the maximum is raised so the video can still reach a minute", () => {
    expect(sentenceRange({ minSentences: 3, maxSentences: 6 }, 5, 172)).toEqual({ min: 3, max: 6 });
    expect(sentenceRange(undefined, 5, 172)).toEqual({ min: 3, max: 6 });
    expect(sentenceRange({ minSentences: 3, maxSentences: 6 }, 1, 172).max).toBe(11);
    expect(sentenceRange({ minSentences: 2, maxSentences: 4 }, 2, 172).max).toBe(6);
  });

  test("a story with too few or too many sentences is asked for again on its own, and the others are kept", () => {
    const j = takeDraft(draftOf([4, 2, 9]), stories, b, 0, {}, 0, { sentences: range });
    if (!("again" in j)) throw new Error("expected a rewrite");
    expect(j.again.feedback).toContain("Every story must have 3 to 6 full sentences");
    expect(j.again.feedback).toContain('story 2 ("Charging network doubles in size") has 2');
    expect(j.again.feedback).toContain('story 3 ("Truck maker recalls ten thousand vans") has 9');
    expect(j.again.got!.map((p) => p.storyId)).toEqual(["s1"]);
    expect(j.again.thin!.map((p) => p.storyId)).toEqual(["s2", "s3"]);

    // The two stories written again inside the range finish the script, in the stories' order.
    const second = takeDraft([block(stories[1]!, told(stories[1]!, 3)), block(stories[2]!, told(stories[2]!, 6))].join("\n---\n"), stories, b, 0, j.again, 1, { sentences: range });
    if (!("done" in second)) throw new Error("expected a finished script");
    expect(second.done.parts.map((p) => countSentences(p.text))).toEqual([4, 3, 6]);
    expect(second.done.note).toBeUndefined();
    // Exactly the minimum and exactly the maximum are fine at once.
    expect("done" in takeDraft(draftOf([3, 6, 4]), stories, b, 0, {}, 0, { sentences: range })).toBe(true);
  });

  test("after the last try a story still too long is cut to its first sentences, and one still too short is kept, each with a note", () => {
    const first = takeDraft(draftOf([4, 2, 9]), stories, b, 0, {}, 0, { sentences: range });
    if (!("again" in first)) throw new Error("expected a rewrite");
    // The last try answers with nothing usable: the first versions are still there.
    const last = takeDraft("I have nothing more to add.", stories, b, 0, first.again, MAX_DRAFTS - 1, { sentences: range });
    if (!("done" in last)) throw new Error("expected the script to be finished");
    expect(last.done.parts.map((p) => countSentences(p.text))).toEqual([4, 2, 6]);
    expect(last.done.parts[1]!.text).toBe(told(stories[1]!, 2));
    expect(last.done.parts[2]!.text).toBe(told(stories[2]!, 6));
    expect(last.done.note).toContain("more than the 6 allowed, so story 3 was cut to the first 6");
    expect(last.done.note).toContain('Every story should have at least 3 sentences, but after 3 tries story 2 ("Charging network doubles in size") has 2');
    expect(last.done.words).toBe(last.done.parts.reduce((n, p) => n + p.text.split(/\s+/).length, 0));

    // A rewrite further from the range than the first version is not used.
    const worse = takeDraft(block(stories[1]!, "Sorry."), [stories[0]!, stories[1]!], b, 0, { got: first.again.got, thin: [first.again.thin![0]!] }, MAX_DRAFTS - 1, { sentences: range });
    if (!("done" in worse)) throw new Error("expected a finished script");
    expect(worse.done.parts[1]!.text).toBe(told(stories[1]!, 2));

    // Cutting is skipped when it would leave the video under a minute.
    const tight = takeDraft(draftOf([9, 9, 9]), stories, { ...b, minWords: 150 }, 0, {}, MAX_DRAFTS - 1, { sentences: range });
    if (!("done" in tight)) throw new Error("expected a finished script");
    expect(tight.done.parts.map((p) => countSentences(p.text))).toEqual([9, 9, 9]);
    expect(tight.done.note).toContain("kept as written, because cutting would leave the video under a minute");
  });

  test("when the length is off as well, everything is written again and the sentences are mentioned", () => {
    const j = takeDraft(draftOf([2, 2, 2]), stories, { ...b, minWords: 200 }, 0, {}, 0, { sentences: range });
    if (!("again" in j)) throw new Error("expected a rewrite");
    expect(j.again.feedback).toContain("it must have at least 200");
    expect(j.again.feedback).toContain("Also, every story must have 3 to 6 full sentences");
    expect(j.again.got).toBeUndefined();
  });

  test("an episode is written with its show's numbers: the request carries them and every story is inside them", async () => {
    const { call } = await fresh();
    await call("PUT", "/api/shows/ai-daily", { minSentences: 4, maxSentences: 5 });
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("posted");
    const req = fakeControl.writeRequests[0]!;
    expect([req.minSentences, req.maxSentences]).toEqual([4, 5]);
    expect(ep.show!.minSentences).toBe(4);
    for (const p of ep.parts!) {
      expect(countSentences(p.text)).toBeGreaterThanOrEqual(4);
      expect(countSentences(p.text)).toBeLessThanOrEqual(5);
    }
    expect(ep.writing!.attempts).toHaveLength(1);
  });
});
