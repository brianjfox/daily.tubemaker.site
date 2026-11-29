// Every story has at least four sentences: how sentences are counted, a short story asked for
// again on its own, its first words kept when the new answer leaves it out, and a story still
// short after the last try kept with a note.
import { describe, expect, test } from "bun:test";
import { instructionsText, MIN_SENTENCES_RULE } from "../src/pipeline/compose";
import { budget, countSentences, MAX_DRAFTS, MIN_SENTENCES, takeDraft } from "../src/pipeline/script";
import type { Story } from "../src/types";

const story = (n: number, title: string): Story => ({ id: `s${n}`, title, summary: `${title}, the report said.`, publishedAt: "2026-01-01T00:00:00Z", sources: [{ outlet: "Car Wire", title, url: `https://e.example/${n}`, publishedAt: "2026-01-01T00:00:00Z" }] });
const stories = [story(1, "Battery plant opens in Ohio"), story(2, "Charging network doubles in size"), story(3, "Truck maker recalls ten thousand vans")];
const long = (s: Story) => `${s.title}, Car Wire reports. The plan was set out this week. It covers several sites. Work starts next year. More details are due soon.`;
const short = (s: Story) => `${s.title}, Car Wire reports. More details are due soon.`;
const block = (s: Story, words: string) => `HEADLINE: ${s.title}\nTICKER: NONE\n${words}`;
const b = { ...budget(150, 3, 0), minWords: 20, maxWords: 600 };

describe("at least four sentences a story", () => {
  test("sentences are counted the way a listener hears them", () => {
    expect(MIN_SENTENCES).toBe(4);
    expect(countSentences("One. Two! Three? Four.")).toBe(4);
    expect(countSentences("Sales rose 3.5 percent to $2.1 billion. That beat forecasts.")).toBe(2);
    expect(countSentences("Dr. Smith of Acme Inc. spoke to U.S. regulators. They agreed.")).toBe(2);
    expect(countSentences('The chief said "we are ready." Then the plant opened.')).toBe(2);
    expect(countSentences("It opens at example.com today. No end mark here")).toBe(2);
    expect(countSentences("Wait... what happened? Nobody knows.")).toBe(3);
    expect(countSentences("**Big news** for the U.S.")).toBe(1);
    expect(countSentences("")).toBe(0);
  });

  test("the writer is told, also when a show's own instructions leave the rule out", () => {
    const req = { prompt: "Cars", stories, date: "1 January 2026", minWords: 150, maxWords: 600, targetWords: 300, signOn: "Hi.", signOff: "Bye." };
    expect(instructionsText(req)).toContain(`- ${MIN_SENTENCES_RULE}`);
    const own = instructionsText({ ...req, template: "Write {number of blocks} about {subject prompt}, separated by a line containing only ---." });
    expect(own.endsWith(MIN_SENTENCES_RULE)).toBe(true);
  });

  test("a story with too few sentences is asked for again on its own, and the good ones are kept", () => {
    const draft = [block(stories[0]!, long(stories[0]!)), block(stories[1]!, short(stories[1]!)), block(stories[2]!, long(stories[2]!))].join("\n---\n");
    const j = takeDraft(draft, stories, b, 0, {}, 0);
    if (!("again" in j)) throw new Error("expected a rewrite");
    expect(j.again.feedback).toContain("Every story must have at least 4 full sentences");
    expect(j.again.feedback).toContain('story 2 ("Charging network doubles in size") has 2');
    expect(j.again.feedback).toContain("without inventing facts");
    expect(j.again.got!.map((p) => p.storyId)).toEqual(["s1", "s3"]);
    expect(j.again.thin!.map((p) => p.storyId)).toEqual(["s2"]);

    // The rewrite of that one story, now long enough, finishes the script in the stories' order.
    const second = takeDraft(block(stories[1]!, long(stories[1]!)), stories, b, 0, j.again, 1);
    if (!("done" in second)) throw new Error("expected a finished script");
    expect(second.done.parts.map((p) => p.storyId)).toEqual(["s1", "s2", "s3"]);
    expect(second.done.parts.every((p) => countSentences(p.text) >= 4)).toBe(true);
    expect(second.done.note).toBeUndefined();
  });

  test("a story still short after the last try, or left out of the rewrite, is kept as first written, with a note", () => {
    const first = takeDraft([block(stories[0]!, long(stories[0]!)), block(stories[1]!, short(stories[1]!)), block(stories[2]!, long(stories[2]!))].join("\n---\n"), stories, b, 0, {}, 0);
    if (!("again" in first)) throw new Error("expected a rewrite");
    // The last try answers with nothing usable for the story: its first words are still there.
    const last = takeDraft("I have nothing more to add.", stories, b, 0, first.again, MAX_DRAFTS - 1);
    if (!("done" in last)) throw new Error("expected the script to be finished with the short story kept");
    expect(last.done.parts.map((p) => p.storyId)).toEqual(["s1", "s2", "s3"]);
    expect(last.done.parts[1]!.text).toBe(short(stories[1]!));
    expect(last.done.note).toContain('after 3 tries story 2 ("Charging network doubles in size") has 2');
    expect(last.done.note).toContain("kept as written");

    // Short again on the last try: the newer words are used, with the same note.
    const again = takeDraft(block(stories[1]!, `${short(stories[1]!)} One more.`), stories, b, 0, first.again, MAX_DRAFTS - 1);
    if (!("done" in again)) throw new Error("expected a finished script");
    expect(again.done.parts[1]!.text).toContain("One more.");
    expect(again.done.note).toContain("has 3");
  });
});
