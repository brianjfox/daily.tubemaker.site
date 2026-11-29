// Only story content may reach the script. The writer is told to write no commentary, and, whatever
// it writes, the app keeps only story blocks matched to real stories: notes before the first block,
// after the last or inside a block, remarks about the selection or the show's subject, and any
// goodbye or sign-off of the writer's own are thrown away and listed, folded away, on the episode
// page. A story whose own news is about criteria keeps its words.
import { describe, expect, test } from "bun:test";
import { episode, fakeControl, fresh, waitIdle } from "./helpers";
import { readParts } from "../src/pipeline/script";
import { composePrompt, NO_COMMENTARY_RULE } from "../src/pipeline/compose";
import type { WriteRequest } from "../src/services/types";
import type { Run, Story } from "../src/types";

const TITLES = [
  "Carmaker opens a battery plant for electric trucks",
  "Charging network adds fast chargers on highways",
  "Solid state batteries pass a winter road test",
  "City buses switch to electric drive next spring",
  "Used electric cars get cheaper as supply grows",
];
const FEED = { name: "Car Wire", url: "https://cars.example.com/feed", enabled: true };
const SIGN_OFF = "That's all for today on Volt Daily.";

const story = (title: string, i: number, summary = `${title}, the report said.`): Story => ({
  id: `s${i + 1}`,
  title,
  summary,
  publishedAt: new Date().toISOString(),
  sources: [{ outlet: "Car Wire", title, url: `https://cars.example.com/${i}`, publishedAt: new Date().toISOString() }],
});
const five = TITLES.map((t, i) => story(t, i));
/** n words in three sentences, so a story (with its opening sentence) has four: inside the 3 to 6 a show allows unless changed. */
const words = (n: number) => Array.from({ length: n }, (_, i) => (i === n - 1 || i === Math.floor(n / 3) - 1 || i === Math.floor((2 * n) / 3) - 1 ? "detail." : "detail")).join(" ");
const block = (s: Story, n = 30) => `HEADLINE: ${s.title}\nTICKER: NONE\n${s.title}, Car Wire reports. ${words(n)}`;
const blocks = (stories: Story[], n = 30) => stories.map((s) => block(s, n)).join("\n---\n");

/** The commentary the writer added in the episode that showed the bug, and others like it. */
const TRAILING = "Note: None of today's stories matched the show's criteria, so I have written the closest ones as normal stories.";
const LEADING = "Here are the 5 stories for today's episode. None of them is strictly about the show's subject, but they are the most relevant available.";
const COMMENT_WORDS = /criteria|show's subject|relevant available|Note:|Here are|fill-in|Unfortunately|See you tomorrow|That's all for today/;

const spoken = (r: ReturnType<typeof readParts>) => r.parts.map((p) => p.text).join(" ");

describe("reading only story content from the writer's answer", () => {
  test("trailing commentary after the last block, on its own or after a --- line, is thrown away and listed", () => {
    for (const answer of [`${blocks(five)}\n\n${TRAILING}`, `${blocks(five)}\n---\n${TRAILING}`, `${blocks(five)}\n\n***\n\n**Note:**\n${TRAILING}`]) {
      const r = readParts(answer, five);
      expect(r.missing).toHaveLength(0);
      expect(r.parts).toHaveLength(5);
      expect(spoken(r)).not.toMatch(COMMENT_WORDS);
      expect(r.parts[4]!.text).toBe(`${TITLES[4]}, Car Wire reports. ${words(30)}`);
      expect(r.discarded.join(" ")).toContain("None of today's stories matched the show's criteria");
    }
    expect(readParts(`${blocks(five)}\n---\n${TRAILING}`, five).discarded[0]).toStartWith("After the last story");
  });

  test("leading commentary before the first block, and chatter between blocks, are thrown away", () => {
    const r = readParts(`${LEADING}\n\n${blocks(five.slice(0, 2))}\n---\nA quick word before the next one.\n---\n${blocks(five.slice(2))}`, five);
    expect(r.parts.map((p) => p.storyId)).toEqual(["s1", "s2", "s3", "s4", "s5"]);
    expect(spoken(r)).not.toMatch(COMMENT_WORDS);
    expect(spoken(r)).not.toContain("A quick word");
    expect(r.discarded[0]).toStartWith("Before the first story");
    expect(r.discarded[0]).toContain("None of them is strictly about the show's subject");
    expect(r.discarded[1]).toStartWith("Between stories");
  });

  test("commentary inside the last block, as paragraphs or trailing sentences, and the writer's own goodbye are stripped", () => {
    const last = `${block(five[4]!)} Unfortunately, these stories do not match the criteria for this show.\n\nThe stories above are fill-in stories because nothing fit the show's subject today.\n\n${SIGN_OFF} See you tomorrow!`;
    const r = readParts(`${blocks(five.slice(0, 4))}\n---\n${last}`, five, { signOff: SIGN_OFF });
    expect(r.parts).toHaveLength(5);
    expect(r.parts[4]!.text).toBe(`${TITLES[4]}, Car Wire reports. ${words(30)}`);
    expect(spoken(r)).not.toMatch(COMMENT_WORDS);
    expect(r.discarded.length).toBeGreaterThanOrEqual(3);
    expect(r.discarded.join("\n")).toContain("goodbye");
    // The show's own sign-off, whatever its words, is taken off the end: the app says it itself.
    const own = readParts(`${blocks(five)} Keep your batteries charged, friends.`, five, { signOff: "Keep your batteries charged, friends." });
    expect(own.parts[4]!.text).toBe(`${TITLES[4]}, Car Wire reports. ${words(30)}`);
    expect(own.discarded.join(" ")).toContain("the show's sign-off");
    // A goodbye is taken off whatever the show's sign-off says.
    const bye = readParts(`${blocks(five)}\n\nThanks for watching, and see you tomorrow.`, five);
    expect(bye.parts[4]!.text).toBe(`${TITLES[4]}, Car Wire reports. ${words(30)}`);
  });

  test("a story whose own news is about criteria and relevance keeps every word", () => {
    const eu = story("EU sets new criteria for high risk AI in cars", 0, "The EU published criteria that decide which AI systems in cars count as high risk, and carmakers must meet them by 2027.");
    const stories = [eu, ...five.slice(1, 3)];
    const text =
      "The European Union has published the criteria that decide which AI systems in cars count as high risk, Car Wire reports. " +
      "Carmakers must meet the criteria by 2027, and the relevance of the rules for driver assistance is large, officials said.\n\n" +
      "Under the criteria, a system that steers or brakes on its own needs an outside check before it is sold. Officials said these criteria will be reviewed next year.";
    const r = readParts(`HEADLINE: EU sets AI criteria for cars\nTICKER: NONE\n${text}\n---\n${blocks(stories.slice(1))}`, stories);
    expect(r.parts).toHaveLength(3);
    expect(r.parts[0]!.text).toBe(text.replace(/\s+/g, " "));
    expect(r.discarded).toEqual([]);
    // The same story followed by the writer's remark: the remark goes, the story stays.
    const withNote = readParts(`HEADLINE: EU sets AI criteria for cars\nTICKER: NONE\n${text}\n---\n${blocks(stories.slice(1))}\n\n${TRAILING}`, stories);
    expect(withNote.parts[0]!.text).toBe(text.replace(/\s+/g, " "));
    expect(withNote.parts[2]!.text).not.toMatch(COMMENT_WORDS);
    expect(withNote.discarded).toHaveLength(1);
  });

  test("an extra block that matches no story is left out and listed", () => {
    const r = readParts(`${blocks(five.slice(0, 3))}\n---\nHEADLINE: Quantum computer breaks a record\nTICKER: NONE\nA quantum computer broke a record, Lab News reports. ${words(20)}`, five.slice(0, 3).concat(five[3]!));
    expect(r.parts.map((p) => p.storyId)).toEqual(["s1", "s2", "s3"]);
    expect(r.discarded.join(" ")).toContain("Not matched to any of the stories");
    expect(spoken(r)).not.toContain("quantum");
  });
});

const REQ: WriteRequest = { prompt: "Electric cars.", stories: five.slice(0, 2), date: "Monday 2 March 2026", minWords: 150, maxWords: 600, targetWords: 300, signOn: "Hi.", signOff: "Bye." };

describe("the writing instructions", () => {
  test("the built-in text and any custom template ask for the stories only, with no commentary", () => {
    expect(composePrompt(REQ)).toContain(`- ${NO_COMMENTARY_RULE}`);
    const custom = composePrompt({ ...REQ, template: "Write {subject prompt} stories separated by a line containing only ---." });
    expect(custom).toContain(NO_COMMENTARY_RULE);
    expect(custom.indexOf(NO_COMMENTARY_RULE)).toBeLessThan(custom.indexOf("<<<NEWS MATERIAL START>>>"));
  });
});

type Call = Awaited<ReturnType<typeof fresh>>["call"];

async function setup(writer: (req: WriteRequest, n: number) => string, template?: string) {
  const { call } = await fresh({ signOn: "Hello and welcome to Volt Daily.", signOff: SIGN_OFF });
  fakeControl.feedItems = (source, now) =>
    source.name !== FEED.name
      ? []
      : TITLES.map((title, i) => ({ outlet: FEED.name, title, summary: `${title}, the report said.`, url: `https://cars.example.com/story-${i}`, publishedAt: new Date(now - (i + 1) * 3600_000).toISOString() }));
  let n = 0;
  fakeControl.writeVia = async (req) => writer(req, n++);
  const r = await call("POST", "/api/shows", { name: "Volt Daily", prompt: "A daily show about quantum computing breakthroughs.", avatarId: "avatar-anna", voiceId: "voice-clear", sources: [FEED], minStories: 4 });
  expect(r.status).toBe(201);
  const showId = r.json.show.id as string;
  if (template) expect((await call("PUT", `/api/shows/${showId}`, { template })).status).toBe(200);
  return { call, showId };
}

async function run(call: Call, showId: string) {
  const r = await call("POST", "/api/runs", { showId, confirm: true });
  expect(r.status).toBe(202);
  await waitIdle();
  const id = r.json.episode.id as string;
  const e = (await episode(call, id)) as { episode: Run };
  const page = (await call("GET", `/episodes/${id}`)).text.replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  return { e: e.episode, page };
}

/** Everything that would be spoken: the script, the story blocks and what was sent to HeyGen. */
const allSpoken = (e: Run) => [e.script ?? "", ...(e.parts ?? []).map((p) => p.text), ...fakeControl.heygenRequests.map((h) => h.script)].join("\n");

describe("an episode whose writer adds commentary", () => {
  test("trailing commentary and a goodbye never reach the script; the episode page lists them folded away", async () => {
    const { call, showId } = await setup((req) => `${blocks(req.stories, Math.ceil(req.targetWords / req.stories.length))}\n\n${TRAILING}\n\n${SIGN_OFF} See you tomorrow!`);
    const { e, page } = await run(call, showId);
    expect(["review", "posted"]).toContain(e.status);
    expect(e.chosen!.length).toBeGreaterThanOrEqual(4);
    expect(e.parts).toHaveLength(e.chosen!.length);
    expect(allSpoken(e).replaceAll(SIGN_OFF, "")).not.toMatch(COMMENT_WORDS);
    expect(e.writing!.attempts).toHaveLength(1);
    expect(e.writing!.attempts[0]!.discarded!.join(" ")).toContain("None of today's stories matched the show's criteria");
    expect(page).toMatch(/<details[^>]*data-testid="writing-discarded"[^>]*><summary>Left out of the script: \d+ pieces/);
    expect(page).toContain("None of today's stories matched the show's criteria");
  });

  test("with a custom template, commentary is stripped on the first draft and on the retry for the missing stories", async () => {
    const template = "Write today's {subject prompt} news like a cheerful pirate, {number of blocks}, separated by a line containing only ---. Each block: HEADLINE: a headline, TICKER: NONE, then the words.";
    const asked: number[] = [];
    const { call, showId } = await setup((req, n) => {
      asked.push(req.stories.length);
      const each = Math.ceil(req.targetWords / req.stories.length);
      return n === 0
        ? `${LEADING}\n\n${blocks(req.stories.slice(0, 3), each)}\n\nUnfortunately, I could only write three of the stories.`
        : `${blocks(req.stories, each)} Unfortunately, these stories do not match the criteria for this show.\n---\nThe stories above are fill-in stories.`;
    }, template);
    const { e, page } = await run(call, showId);
    expect(["review", "posted"]).toContain(e.status);
    expect(asked).toEqual([e.chosen!.length, e.chosen!.length - 3]);
    expect(e.parts).toHaveLength(e.chosen!.length);
    expect(allSpoken(e).replaceAll(SIGN_OFF, "")).not.toMatch(COMMENT_WORDS);
    expect(e.writing!.attempts[0]!.discarded!.join(" ")).toContain("None of them is strictly about the show's subject");
    expect(e.writing!.attempts[1]!.discarded!.join(" ")).toContain("fill-in stories");
    expect(fakeControl.writeRequests.at(-1)!.template).toBe(template);
    expect(page.match(/data-testid="writing-discarded"/g)).toHaveLength(2);
  });
});
