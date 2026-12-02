import { PlainError } from "../retry";
import type { Story, StoryPart } from "../types";
import type { WriterService } from "../services/types";
import type { AiChoice } from "../show-types";
import { DEFAULT_PROMPT } from "../shows/defaultPrompt";
import { tokens } from "./dedupe";
import { DEFAULT_MAX_SENTENCES, DEFAULT_MIN_SENTENCES } from "./compose";

/** HeyGen accepts at most 5,000 characters of script per scene; keep a margin. */
export const MAX_CHARS = 4800;
export const MIN_SECONDS = 60;
export const MAX_SECONDS = 300;

export const countWords = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

/**
 * Word budget for the story blocks. The whole spoken video, including the owner's sign-on and
 * sign-off (fixedWords), runs a little over 1 to a little under 5 minutes at the voice's pace.
 */
export function budget(wpm: number, storyCount: number, fixedWords = 0) {
  const totalMin = Math.ceil(wpm * 1.15); // a little over 1 minute
  const totalMax = Math.floor(wpm * 4.6); // a little under 5 minutes
  const minWords = Math.max(20, totalMin - fixedWords);
  const maxWords = totalMax - fixedWords;
  const targetWords = Math.max(minWords + 20, Math.min(maxWords - 40, 40 + 110 * storyCount));
  const maxStories = Math.max(1, Math.floor((maxWords - 40) / 90));
  return { minWords, maxWords, targetWords, maxStories };
}

/** How many sentences a story's spoken words may have. */
export type SentenceRange = { min: number; max: number };

/**
 * The range in force for an episode: the show's setting (3 to 6 unless changed). With very few
 * stories the maximum would keep the video under a minute, so it is raised to what the fewest
 * allowed words need, at about 18 words a sentence.
 */
export function sentenceRange(set: { minSentences?: number; maxSentences?: number } | undefined, stories: number, minWords: number): SentenceRange {
  const min = set?.minSentences ?? DEFAULT_MIN_SENTENCES;
  const asked = Math.max(min, set?.maxSentences ?? DEFAULT_MAX_SENTENCES);
  const needed = Math.ceil((minWords * 1.1) / (Math.max(1, stories) * 18));
  return { min, max: Math.max(asked, needed) };
}

const ABBREVIATION = /(?:^|[\s("“])(?:mr|mrs|ms|dr|prof|sen|rep|gov|gen|col|lt|sgt|st|jr|sr|inc|ltd|corp|co|vs|etc|no|approx|est|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|[a-z](?:\.[a-z])*)\.$/i;

/**
 * How many sentences a story's spoken words have. A full stop inside a number ("3.5"), after an
 * abbreviation or initials ("Dr.", "Inc.", "U.S.") or inside a web name does not end a sentence;
 * words left after the last full stop count as one more.
 */
export const countSentences = (text: string): number => splitSentences(spokenText(text)).length;

/** The sentences of a text, by the same rules as countSentences. */
export function splitSentences(text: string): string[] {
  const t = text.replace(/\s+/g, " ").trim();
  const out: string[] = [];
  if (!t) return out;
  let from = 0;
  const end = /[.!?]+["'”’)\]*_]*(?=\s|$)/g;
  for (let m = end.exec(t); m; m = end.exec(t)) {
    const stop = m.index + m[0].length;
    // "Dr. Smith", "U.S. regulators": not an end unless the text stops here.
    if (stop < t.length && m[0].startsWith(".") && !m[0].startsWith("..") && ABBREVIATION.test(t.slice(0, m.index + 1))) continue;
    const s = t.slice(from, stop).trim();
    if (/[\p{L}\p{N}]/u.test(s)) out.push(s);
    else if (out.length) out[out.length - 1] += s;
    from = stop;
  }
  const rest = t.slice(from).trim();
  if (/[\p{L}\p{N}]/u.test(rest)) out.push(rest);
  return out;
}

const sentencesOf = (text: string) => (text.match(/[^.!?]+[.!?]+["')]*\s*/g) || [text]).map((s) => s.trim()).filter(Boolean);

/** The first sentence (spoken looking at the camera) and the rest of a story's words. */
export function splitLeadIn(text: string): { leadIn: string; rest: string } {
  const s = sentencesOf(text);
  if (s.length > 1) return { leadIn: s[0]!, rest: s.slice(1).join(" ") };
  const comma = text.indexOf(", ");
  if (comma > 20 && comma < text.length - 20) return { leadIn: text.slice(0, comma + 1).trim(), rest: text.slice(comma + 2).trim() };
  return { leadIn: text.trim(), rest: "" };
}

/**
 * The words exactly as the presenter should say them: no separator lines ("---", "***", "==="),
 * no markdown (headings, bold and italic marks, bullets, code marks, links) and no stray dash runs.
 * Plain text comes back unchanged apart from trimming, so the sign-on and sign-off stay as written.
 */
export function spokenText(text: string): string {
  const lines = text.split(/\r?\n/).flatMap((raw) => {
    let line = raw;
    if (/^\s*([-*_=~#]\s*){3,}\s*$/.test(line)) return []; // a separator line
    line = line
      .replace(/^\s{0,3}#{1,6}\s+/, "") // heading marks
      .replace(/^\s*>\s?/, "") // quote marks
      .replace(/^\s*[-*+•]\s+/, "") // bullets
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // links and images keep their words
      .replace(/(\*\*|__)(?=\S)([^]*?\S)\1/g, "$2") // bold
      .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?!\w)/g, "$1$2") // italic with *
      .replace(/(^|\W)_(?=\S)([^_]*?\S)_(?!\w)/g, "$1$2") // italic with _
      .replace(/`+/g, "")
      .replace(/\s*(?:-{3,}|\*{3,}|_{3,}|={3,}|~{3,})\s*/g, " ")
      .replace(/\*\*/g, "");
    return line.trim() ? [line] : [];
  });
  return lines.join("\n").trim();
}

export const SEPARATOR = "---";
export const joinParts = (parts: StoryPart[]) => parts.map((p) => p.text).join(`\n\n${SEPARATOR}\n\n`);
export const splitBlocks = (text: string) => text.split(/^\s*-{3,}\s*$/m).map((b) => b.trim()).filter(Boolean);

function cleanTicker(raw: string | undefined): string | undefined {
  const t = (raw || "").trim().toUpperCase().replace(/^\$/, "").replace(/^(NASDAQ|NYSE|NYSEARCA|AMEX|OTC)\s*:\s*/, "");
  if (!t || t === "NONE" || t === "N/A") return undefined;
  return /^[A-Z][A-Z0-9.\-]{0,9}$/.test(t) ? t : undefined;
}

/** A line that only separates blocks: ---, ***, ___, ===, ~~~ (spaces allowed between the marks). */
const SEPARATOR_LINE = /^\s*(?:[-*_=~]\s*){3,}$/;
/** "Story 2", "**Story 2:**", "### Item 3 -": the writer numbering its blocks. */
const STORY_NO = /^[\s#>*_]*(?:story|item)\s*(\d{1,2})\b[\s:.)\-–—*_]*/i;
const HEADING = /^\s{0,3}#{1,6}\s+\S/;
const NUMBERED = /^[\s*_]*(\d{1,2})[.)]\s+(\S.*)$/;
const BOLD_TITLE = /^\s*(\*\*|__)[^*_]+\1\s*:?\s*$/;
const HEADLINE_LINE = /^[\s*_#>]*HEADLINE[*_\s]*:\s*(.*)$/i;
const TICKER_LINE = /^[\s*_#>]*TICKER[*_\s]*:\s*(.*)$/i;

type Block = { lines: string[]; number?: number; heading?: string };

/** A line that titles a story rather than being spoken: a heading, "Story N", a bold line or a short numbered title. */
function titleLine(line: string): { number?: number; heading: string } | undefined {
  if (HEADLINE_LINE.test(line) || TICKER_LINE.test(line)) return undefined;
  const n = STORY_NO.exec(line);
  const numbered = NUMBERED.exec(line);
  const isNumbered = numbered && line.length <= 120 && !/[.!?]["')*_]*\s*$/.test(line);
  if (!n && !HEADING.test(line) && !BOLD_TITLE.test(line) && !isNumbered) return undefined;
  const heading = spokenText(line.replace(STORY_NO, "").replace(/^[\s*_#]*\d{1,2}[.)]\s+/, ""))
    .replace(/^[\s:.\-–—]+|[\s:]+$/g, "")
    .trim();
  const number = n ? Number(n[1]) : isNumbered ? Number(numbered![1]) : undefined;
  return { ...(number !== undefined ? { number } : {}), heading };
}

const hasWords = (b: Block) => b.lines.some((l) => spokenText(l) && !HEADLINE_LINE.test(l) && !TICKER_LINE.test(l));

/**
 * The writer's answer cut into story blocks, whatever separates them: separator lines (---, ***,
 * ___ and the like), markdown headings, "Story N", bold or numbered titles, or a new HEADLINE: line.
 */
export function storyBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let cur: Block = { lines: [] };
  // A block without spoken words yet (only a title) carries on into the next lines.
  const close = () => {
    if (!hasWords(cur)) return;
    blocks.push(cur);
    cur = { lines: [] };
  };
  for (const line of text.split(/\r?\n/)) {
    if (SEPARATOR_LINE.test(line)) {
      close();
      continue;
    }
    if (HEADLINE_LINE.test(line)) {
      close();
      cur.lines.push(line);
      continue;
    }
    const title = titleLine(line);
    if (title) {
      close();
      if (title.heading) cur.heading = title.heading;
      if (title.number !== undefined) cur.number = title.number;
      continue;
    }
    cur.lines.push(line);
  }
  close();
  return blocks;
}

// ---- Keeping only story content -------------------------------------------------------------
// Whatever the prompt says, only the writer's story blocks may reach the script. Text around the
// blocks, notes and caveats, remarks about the selection, the show's subject or the news material,
// and any goodbye or sign-off of the writer's own are taken out here and listed for the episode page.

/** What the writer said to the owner rather than to the viewer: a note, an aside, an offer of more. */
const META_START =
  /^[\s(\[*_"“]*(?:(?:editor'?s |writer'?s |a |one |quick |important )?notes?|nb|n\.b\.|disclaimer|caveat|p\.?s\.?|aside|update|word count|total words)\s*[:\-–—]/i;
const META_OPENERS = new RegExp(
  "^[\\s(\\[*_\"“]*(?:" +
    [
      "please note",
      "note that",
      "i should (?:mention|note|point out|say|add|clarify|flag)",
      "i (?:must|want to|need to|have to|would like to|'d like to) (?:mention|note|point out|say|add|clarify|flag)",
      "i(?:'ve| have) (?:written|kept|included|focused|tried|left|covered|chosen|selected|treated)",
      "i (?:wrote|chose|selected|included|focused|treated|could ?n[o']t|could not|did ?n[o']t|did not|was unable|am unable|'m unable|can ?n[o']t|cannot)",
      "i hope",
      "let me know",
      "if you(?:'d)? (?:like|want|need|prefer)",
      "here (?:is|are|'s) (?:the |your |today'?s )?(?:\\d+ |one |two |three |four |five |six )?(?:stories|story blocks|blocks|script|news (?:stories|items|blocks)|items|summar)",
      "below (?:is|are)",
      "these (?:are the |were the )?(?:stories|items|articles|pieces|blocks|news items)",
      "the (?:stories|items|articles|blocks|pieces) (?:above|below|here|i)",
      "the above",
      "all (?:of )?(?:these|the) (?:stories|items|articles)",
      "none of (?:these|the|today'?s) (?:stories|items|articles)",
    ].join("|") +
    ")",
  "i",
);
/** Openers that are commentary only when the sentence is about the stories, the selection or the writer. */
const SOFT_OPENERS =
  /^[\s(\[*_"“]*(?:unfortunately|regrettably|apologies|sorry|however|while|although|since|given that|overall|in summary|to summari[sz]e|to be (?:clear|transparent|honest)|for (?:transparency|context|clarity)|it'?s worth (?:noting|mentioning)|it should be noted|as (?:requested|instructed|noted))\b/i;
/** Talk about the material the writer was given or the show's brief: never part of a story. */
const STRONG_TOPIC =
  /\bnews material\b|\b(?:material|information|stories|articles) (?:provided|given|supplied)\b|\bprovided (?:material|news|stories|articles)\b|\b(?:show|episode)'?s (?:subject|focus|theme|topic|criteria|brief|remit|scope)\b|\b(?:show|subject) prompt\b|\bfill[- ]?in (?:stor|item|piece)|\b(?:your|the requested|the stated|the given|the specified) (?:criteria|brief|subject|topic|focus)\b/i;
const WEAK_TOPIC = /\b(?:criteria|relevan(?:ce|t|cy)|selection|(?:these|the|today'?s|this|those|other|remaining|all|both|above) (?:stories|items|articles|news items|pieces|blocks))\b/i;
const STORIES_REF = /\b(?:(?:these|the|today'?s|those|other|remaining|all|both|none of the|any of the|some of the) (?:stories|items|articles|news items|pieces|blocks)|story selection)\b/i;
const FIRST_PERSON = /\b(?:i|i'm|i've|i'd|my)\b/i;
/** A goodbye or sign-off: the app says the show's own sign-off itself. */
const GOODBYE =
  /^[\s(\[*_"“]*(?:that'?s (?:all|it|everything|our show|the news|today'?s|your)|that wraps|that'?s a wrap|and that'?s (?:the|all|it|a wrap)|thanks?(?: you)?(?: so much)? for (?:watching|listening|tuning|joining|your time)|see you (?:tomorrow|next time|soon|then|again)|until (?:next time|tomorrow)|good ?bye|good night|bye\b|stay tuned|join us (?:again|tomorrow|next)|we'?ll see you|catch you|signing off|i'?m signing off|have a (?:great|good|nice|wonderful) (?:day|evening|night|weekend))/i;
/** Words that are commentary only when the stories do not use them themselves. */
const EXEMPTABLE = ["criteria", "relevance", "relevant", "relevancy", "selection", "brief", "subject", "material"];

const normal = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();

/** What the stories' own words make ordinary: "criteria" in a story about new criteria is news, not commentary. */
export type Context = { exempt: RegExp | undefined; signOn: string; signOff: string };
export function context(stories: Story[], messages: { signOn?: string; signOff?: string } = {}): Context {
  const own = normal(stories.map((s) => `${s.title} ${s.summary}`).join(" "));
  const words = EXEMPTABLE.filter((w) => new RegExp(`\\b${w}\\b`).test(own));
  return { exempt: words.length ? new RegExp(`\\b(?:${words.join("|")})\\b`, "gi") : undefined, signOn: normal(messages.signOn ?? ""), signOff: normal(messages.signOff ?? "") };
}

/** Why a paragraph or sentence is the writer's commentary rather than story content, or undefined. */
export function metaReason(text: string, ctx: Context): string | undefined {
  const t0 = text.replace(/[’‘]/g, "'").trim();
  if (!t0) return undefined;
  if (META_START.test(t0) || META_OPENERS.test(t0)) return "a note from the writer";
  if (GOODBYE.test(t0)) return "a goodbye of the writer's own";
  const t = ctx.exempt ? t0.replace(ctx.exempt, "~") : t0;
  if (STRONG_TOPIC.test(t)) return "a remark about the news material or the show's subject";
  if (SOFT_OPENERS.test(t) && (WEAK_TOPIC.test(t) || FIRST_PERSON.test(t))) return "a remark about the stories or their selection";
  if (/\b(?:criteria|relevan\w*|selection)\b/i.test(t) && STORIES_REF.test(t)) return "a remark about the stories or their selection";
  if (FIRST_PERSON.test(t) && STORIES_REF.test(t) && /\b(?:wrote|written|chose|chosen|selected|included|picked|found|provided|given)\b/i.test(t)) return "a remark about the stories or their selection";
  return undefined;
}

/** Sentences, keeping a last one that has no full stop. */
const sentencesAll = (text: string) => (text.match(/[^.!?]+(?:[.!?]+["')\]”’]*|$)\s*/g) || [text]).map((s) => s.trim()).filter(Boolean);

const snippet = (text: string) => {
  const s = text.replace(/\s+/g, " ").trim();
  return s.length > 300 ? `${s.slice(0, 300)}...` : s;
};

/**
 * One block's spoken paragraphs with the commentary taken out: whole paragraphs that are commentary,
 * then sentences at the start or end that are (and the show's sign-on or sign-off, said by the app).
 */
function cleanParagraphs(paragraphs: string[], ctx: Context, dropped: string[]): string[] {
  const kept: string[] = [];
  for (const p of paragraphs) {
    const sents = sentencesAll(p);
    const why = metaReason(sents[0] ?? p, ctx);
    const metaCount = sents.filter((x) => metaReason(x, ctx)).length;
    if (why && (sents.length <= 3 || metaCount * 2 >= sents.length)) dropped.push(`Inside a story block, ${why}: “${snippet(p)}”`);
    else kept.push(p);
  }
  const dropSentences = (s: string[], fromEnd: boolean) => {
    const out: string[] = [];
    while (s.length) {
      const one = fromEnd ? s[s.length - 1]! : s[0]!;
      const why = metaReason(one, ctx);
      if (!why) break;
      out.push(`${fromEnd ? "At the end" : "At the start"} of a story block, ${why}: “${snippet(one)}”`);
      fromEnd ? s.pop() : s.shift();
    }
    return out;
  };
  // The show's own sign-on or sign-off written into a block: the app says it itself.
  const dropFixed = (s: string[], fixed: string, fromEnd: boolean, what: string) => {
    if (!fixed) return;
    for (let k = 1; k <= Math.min(s.length, 4); k++) {
      const part = fromEnd ? s.slice(-k) : s.slice(0, k);
      if (normal(part.join(" ")).includes(fixed)) {
        dropped.push(`${fromEnd ? "At the end" : "At the start"} of a story block, the show's ${what} (the app says it itself): “${snippet(part.join(" "))}”`);
        if (fromEnd) s.splice(s.length - k, k);
        else s.splice(0, k);
        return;
      }
    }
  };
  if (kept.length) {
    const first = sentencesAll(kept[0]!);
    dropped.push(...dropSentences(first, false));
    dropFixed(first, ctx.signOn, false, "sign-on");
    kept[0] = first.join(" ");
  }
  while (kept.length) {
    const last = sentencesAll(kept[kept.length - 1]!);
    dropped.push(...dropSentences(last, true));
    dropFixed(last, ctx.signOff, true, "sign-off");
    dropped.push(...dropSentences(last, true));
    if (last.length) {
      kept[kept.length - 1] = last.join(" ");
      break;
    }
    kept.pop();
  }
  return kept.filter((p) => p.trim());
}

/** One block read: its headline, ticker and spoken words, with the writer's commentary taken out (into dropped). */
function readBlock(b: Block, ctx: Context, dropped: string[]) {
  let headline = "";
  let ticker: string | undefined;
  const paragraphs: string[][] = [[]];
  for (const line of b.lines) {
    const h = HEADLINE_LINE.exec(line);
    const t = TICKER_LINE.exec(line);
    if (h) headline = spokenText(h[1]!).trim();
    else if (t) ticker = cleanTicker(spokenText(t[1]!));
    else if (spokenText(line)) paragraphs.at(-1)!.push(spokenText(line));
    else if (paragraphs.at(-1)!.length) paragraphs.push([]);
  }
  if (!headline && b.heading) headline = b.heading;
  const kept = cleanParagraphs(
    paragraphs.map((x) => x.join(" ").replace(/\s+/g, " ").trim()).filter(Boolean),
    ctx,
    dropped,
  );
  return { headline, ticker, words: kept.join(" ").replace(/\s+/g, " ").trim(), number: b.number, hasHeadline: b.lines.some((l) => HEADLINE_LINE.test(l)) };
}

/** A title the writer gave a block of its own notes ("Note", "Notes", "Disclaimer"). */
const META_HEADING = /^(?:(?:editor'?s |writer'?s |a |important )?notes?|disclaimer|caveats?|aside|p\.?s\.?|summary|conclusion|introduction)\b/i;

/** How well a block fits a story: the share of the story's headline words in the block's opening, plus their share in its headline. */
function fit(block: { headline: string; words: string }, story: Story): number {
  const title = tokens(story.title);
  if (!title.size) return 0;
  const head = tokens(block.headline);
  const body = tokens(`${block.headline} ${block.words.slice(0, 400)}`);
  let shared = 0;
  let inHead = 0;
  for (const t of title) {
    if (body.has(t)) shared++;
    if (head.has(t)) inHead++;
  }
  return shared / title.size + inHead / title.size;
}

/** Whether a block shares any word with its story's title or summary (always, for a story with no such words). */
function related(block: { headline: string; words: string }, story: Story): boolean {
  const own = tokens(`${story.title} ${story.summary}`);
  if (!own.size) return true;
  for (const t of tokens(`${block.headline} ${block.words}`)) if (own.has(t)) return true;
  return false;
}

export type ReadResult = {
  /** The blocks matched to a story, in the stories' order. */
  parts: StoryPart[];
  /** The stories no usable block came back for. */
  missing: Story[];
  /** How many blocks the answer had. */
  blocks: number;
  /** What was wrong, in plain words, when a story is missing. */
  reason?: string;
  /** The writer's text that was not story content and was thrown away, each with where it was and why. */
  discarded: string[];
};

/**
 * Read the writer's blocks: one per story, each with HEADLINE: and TICKER: lines before the spoken
 * words. With one block per story they are taken in order; otherwise each block is matched to a
 * story by its number ("Story 2") and its headline, so the blocks that did come back are kept and
 * only the missing stories are asked for again. One block for several stories is a combined digest
 * and is not used.
 */
export function readParts(text: string, stories: Story[], messages: { signOn?: string; signOff?: string } = {}): ReadResult {
  const ctx = context(stories, messages);
  const discarded: string[] = [];
  const all = storyBlocks(text.trim());
  // Only blocks in the story format are kept: with HEADLINE: lines in the answer, a block needs one;
  // with titled blocks instead (a template without HEADLINE:), a block needs a title. Anything else is
  // the writer talking: before the first block, between blocks or after the last.
  const byHeadline = all.some((b) => b.lines.some((l) => HEADLINE_LINE.test(l)));
  const byTitle = !byHeadline && all.some((b) => b.heading || b.number !== undefined);
  const isStory = (b: Block) =>
    (byHeadline ? b.lines.some((l) => HEADLINE_LINE.test(l)) : byTitle ? !!(b.heading || b.number !== undefined) : true) && !(b.heading && META_HEADING.test(b.heading) && !b.lines.some((l) => HEADLINE_LINE.test(l)));
  const firstStory = all.findIndex(isStory);
  const lastStory = all.findLastIndex(isStory);
  let raw = all.filter((b, i) => {
    if (isStory(b)) return true;
    const where = i < firstStory || firstStory < 0 ? "Before the first story" : i > lastStory ? "After the last story" : "Between stories";
    const words = b.lines.map((l) => spokenText(l)).filter(Boolean).join(" ");
    discarded.push(`${where}, not a story block: “${snippet(`${b.heading ? `${b.heading}: ` : ""}${words}`)}”`);
    return false;
  });
  if (stories.length === 1 && raw.length > 1)
    raw = [{ lines: raw.flatMap((b, i) => [...(i === 0 && b.heading ? [`HEADLINE: ${b.heading}`] : []), ...b.lines, ""]) }];
  const read = raw
    .map((b) => {
      const r = readBlock(b, ctx, discarded);
      if (!r.words && r.headline) discarded.push(`A block with no story words left, headed “${snippet(r.headline)}”`);
      return r;
    })
    .filter((b) => b.words);
  const assigned = new Map<number, (typeof read)[number]>(); // story index -> block
  // In order when the count is right, as long as a headlined block shares at least one word with its
  // story; one that shares none is about something else and is not used.
  if (read.length === stories.length) read.forEach((b, i) => (!b.headline || related(b, stories[i]!)) && assigned.set(i, b));
  else if (read.length > 1) {
    const pairs: { b: number; s: number; score: number }[] = [];
    read.forEach((b, bi) =>
      stories.forEach((s, si) => {
        const score = fit(b, s) + (b.number === si + 1 ? 0.6 : 0);
        if (score >= 0.6) pairs.push({ b: bi, s: si, score });
      }),
    );
    pairs.sort((a, b) => b.score - a.score);
    const used = new Set<number>();
    for (const p of pairs) {
      if (used.has(p.b) || assigned.has(p.s)) continue;
      assigned.set(p.s, read[p.b]!);
      used.add(p.b);
    }
  }
  const usedBlocks = new Set(assigned.values());
  for (const b of read) if (!usedBlocks.has(b)) discarded.push(`Not matched to any of the stories, so left out: “${snippet(`${b.headline ? `${b.headline}: ` : ""}${b.words}`)}”`);
  const parts: StoryPart[] = [];
  const missing: Story[] = [];
  stories.forEach((story, i) => {
    const b = assigned.get(i);
    if (!b) return void missing.push(story);
    let headline = b.headline || story.title;
    if (headline.length > 80) headline = `${headline.slice(0, 77).trimEnd()}...`;
    parts.push({ storyId: story.id, headline, ...(b.ticker ? { ticker: b.ticker } : {}), text: b.words });
  });
  if (!missing.length) return { parts, missing, blocks: read.length, discarded };
  const why = parts.length
    ? `Blocks came back for ${parts.length} of the ${stories.length} stories; missing: ${missing.map((s) => `"${s.title}"`).join(", ")}.`
    : read.length === 1
      ? "It wrote one combined piece instead of a separate block for each story."
      : "None of its blocks could be matched to a story.";
  return {
    parts,
    missing,
    blocks: read.length,
    discarded,
    reason: `It had ${read.length} story block${read.length === 1 ? "" : "s"}; it must have exactly ${stories.length}, one per story in order, separated by a line containing only ---. ${why}`,
  };
}

/** The writer's blocks when there is one for every story, or the reason there is not. */
export function parseParts(text: string, stories: Story[]): StoryPart[] | string {
  const r = readParts(text, stories);
  return r.reason ?? r.parts;
}

/** The first 500 characters of a writer's answer, for the episode page, with anything like a key or token taken out. */
export function answerSnippet(text: string): string {
  const s = text
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, "[removed]")
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, "[removed]")
    .replace(/[A-Za-z0-9_\-+/=]{32,}/g, "[removed]")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > 500 ? `${s.slice(0, 500)}...` : s;
}

const partWords = (parts: StoryPart[]) => parts.reduce((a, p) => a + countWords(p.text), 0);

/** Shorten blocks that run too long, a sentence at a time from the longest block, so they fit. */
export function trimParts(parts: StoryPart[], maxWords: number): StoryPart[] {
  const sents = parts.map((p) => sentencesOf(p.text));
  const total = () => sents.reduce((a, s) => a + countWords(s.join(" ")), 0);
  while (total() > maxWords || sents.some((s) => s.join(" ").length > MAX_CHARS)) {
    let longest = 0;
    for (let i = 1; i < sents.length; i++) if (countWords(sents[i]!.join(" ")) > countWords(sents[longest]!.join(" "))) longest = i;
    const s = sents[longest]!;
    if (s.length > 1) s.pop();
    else {
      const w = s[0]!.split(/\s+/);
      s[0] = w.slice(0, Math.max(5, w.length - (total() - maxWords))).join(" ");
      if (w.length <= 5) break;
    }
  }
  return parts.map((p, i) => ({ ...p, text: sents[i]!.join(" ") }));
}

export type Messages = {
  signOn: string;
  signOff: string;
  /** The show's subject prompt. */
  prompt?: string;
  /** The show's whole template ("" the default). */
  template?: string;
  /** The show's sentences per story (3 to 6 when not given). */
  minSentences?: number;
  maxSentences?: number;
  /** The show's audience and humor (its Audience and Humor tabs). */
  audience?: string;
  humor?: "" | "none" | "light" | "moderate" | "strong";
  humorNotes?: string;
  /** The AI service and model the show picked for writing. */
  ai?: AiChoice;
};

export type Budget = ReturnType<typeof budget>;
export type Written = { parts: StoryPart[]; script: string; words: number; rewrites: number; /** Something the owner should know about the finished script, in plain words. */ note?: string };
/** How many drafts the writer is asked for at most (the first and up to two rewrites). */
export const MAX_DRAFTS = 3;

const doneWith = (parts: StoryPart[], fixed: number, rewrites: number): Written => ({ parts, script: joinParts(parts), words: partWords(parts) + fixed, rewrites });

/** The writing so far for one script: what to tell the writer, the last full draft, and the story blocks already kept. */
export type DraftState = {
  feedback?: string;
  last?: StoryPart[];
  got?: StoryPart[];
  /** Stories asked for again because they had too few or too many sentences, as first written: kept when the new answer leaves one out. */
  thin?: StoryPart[];
};

/** How many sentences a story is short of the minimum or over the maximum; 0 inside the range. */
const offBy = (p: StoryPart, r: SentenceRange) => {
  const n = countSentences(p.text);
  return n < r.min ? r.min - n : n > r.max ? n - r.max : 0;
};
const sentenceList = (stories: Story[], parts: StoryPart[]) =>
  parts.map((p) => `story ${stories.findIndex((s) => s.id === p.storyId) + 1} ("${p.headline}") has ${countSentences(p.text)}`).join(", ");
const rangeWords = (r: SentenceRange) => (r.min === r.max ? `${r.min}` : `${r.min} to ${r.max}`);

/**
 * After the last try: a story over the maximum is cut to its first sentences, as long as the script
 * stays long enough for a one-minute video; one under the minimum is kept as written. Returns the
 * parts and what to tell the owner.
 */
function settleSentences(stories: Story[], parts: StoryPart[], r: SentenceRange, minWords: number): { parts: StoryPart[]; note?: string } {
  const notes: string[] = [];
  const long = parts.filter((p) => countSentences(p.text) > r.max);
  if (long.length) {
    const cut = parts.map((p) => (long.includes(p) ? { ...p, text: splitSentences(p.text).slice(0, r.max).join(" ") } : p));
    const names = long.map((p) => `story ${stories.findIndex((s) => s.id === p.storyId) + 1}`).join(", ");
    if (partWords(cut) >= minWords) {
      parts = cut;
      notes.push(`After ${MAX_DRAFTS} tries ${sentenceList(stories, long)} sentences, more than the ${r.max} allowed, so ${names} ${long.length === 1 ? "was" : "were"} cut to the first ${r.max}.`);
    } else notes.push(`After ${MAX_DRAFTS} tries ${sentenceList(stories, long)} sentences, more than the ${r.max} allowed. ${long.length === 1 ? "It was" : "They were"} kept as written, because cutting would leave the video under a minute.`);
  }
  const thin = parts.filter((p) => countSentences(p.text) < r.min);
  if (thin.length)
    notes.push(
      `Every story should have at least ${r.min} sentences, but after ${MAX_DRAFTS} tries ${sentenceList(stories, thin)}. ${thin.length === 1 ? "It was" : "They were"} kept as written rather than left out or padded with facts that are not in the news.`,
    );
  return { parts, ...(notes.length ? { note: notes.join(" ") } : {}) };
}

const inOrder = (stories: Story[], parts: StoryPart[]) =>
  stories.flatMap((s) => {
    const p = parts.find((x) => x.storyId === s.id);
    return p ? [p] : [];
  });

/**
 * What to ask the writer for next: every story, or, when some blocks were already kept, only the
 * stories still missing with their share of the length.
 */
export function nextAsk(stories: Story[], b: Budget, got: StoryPart[] = []): { stories: Story[]; budget: Budget } {
  const missing = stories.filter((s) => !got.some((p) => p.storyId === s.id));
  if (!got.length || !missing.length) return { stories, budget: b };
  const have = partWords(got);
  const minWords = Math.max(20 * missing.length, b.minWords - have);
  const maxWords = Math.max(minWords + 40, b.maxWords - have);
  const targetWords = Math.min(maxWords, Math.max(minWords, Math.round((b.targetWords * missing.length) / stories.length)));
  return { stories: missing, budget: { ...b, minWords, maxWords, targetWords } };
}

export type Judged = (
  | { done: Written }
  | { again: DraftState }
  | { short: { parts: StoryPart[]; missing: Story[]; reason: string } }
) & {
  /** The writer's text that was not story content and was thrown away. */
  discarded: string[];
};

/**
 * Judge one draft (draft counts from 0): the finished script; or, with drafts left, what to ask for
 * next (only the missing stories when some blocks were kept, everything when the length is off);
 * or, after the last draft, the blocks there are and the stories still missing.
 */
export function takeDraft(
  text: string,
  stories: Story[],
  b: Budget,
  fixed: number,
  state: DraftState,
  draft: number,
  messages: { signOn?: string; signOff?: string; sentences?: SentenceRange } = {},
): Judged {
  const range = messages.sentences ?? sentenceRange(undefined, stories.length, b.minWords);
  const asked = nextAsk(stories, b, state.got).stories;
  const r = readParts(text, asked, messages);
  const { discarded } = r;
  // A story asked for again for its number of sentences keeps its first words when the new answer
  // leaves it out, or comes back further from the range (an apology, say, in place of the story).
  const before = state.thin ?? [];
  const better = r.parts.filter((p) => {
    const was = before.find((t) => t.storyId === p.storyId);
    return !was || offBy(p, range) <= offBy(was, range);
  });
  const fresh = inOrder(stories, [...(state.got ?? []), ...better]);
  const merged = inOrder(stories, [...fresh, ...before.filter((t) => !fresh.some((p) => p.storyId === t.storyId))]);
  const missing = stories.filter((s) => !merged.some((p) => p.storyId === s.id));
  const lastDraft = draft + 1 >= MAX_DRAFTS;
  if (missing.length) {
    const reason = r.reason ?? `Blocks are missing for ${missing.length} of the ${stories.length} stories.`;
    if (lastDraft) return { short: { parts: merged, missing, reason }, discarded };
    return {
      discarded,
      again: {
        feedback: merged.length ? `${reason} Write only the stories in the news material below, one block each.` : `${reason} Write a separate block for every story.`,
        got: merged.length ? merged : undefined,
        last: state.last,
      },
    };
  }
  // Every story has the show's number of sentences. When the length as a whole is right, only the
  // stories outside the range are asked for again; when it is not, everything is written again (below).
  const wrong = merged.filter((p) => offBy(p, range) > 0);
  const total = partWords(merged);
  const lengthOk = total >= b.minWords && total <= b.maxWords && !merged.some((p) => p.text.length > MAX_CHARS);
  if (wrong.length && lengthOk && !lastDraft) {
    const keep = merged.filter((p) => !wrong.includes(p));
    const some = wrong.length === 1 ? "that story" : "those stories";
    return {
      discarded,
      again: {
        feedback:
          `Every story must have ${rangeWords(range)} full sentences, but ${sentenceList(stories, wrong)}. Write ${some} again with ${rangeWords(range)} sentences each. ` +
          "For one that is too short, say more about what the news material gives (what happened, who is involved, the details and why it matters) without inventing facts; for one that is too long, keep the most important points.",
        got: keep.length ? keep : undefined,
        thin: wrong,
        last: state.last,
      },
    };
  }
  const settled = lastDraft ? settleSentences(stories, merged, range, b.minWords) : { parts: merged };
  const final = settled.parts;
  const withNote = (w: Written): Written => (settled.note ? { ...w, note: settled.note } : w);
  const words = partWords(final);
  const tooLong = final.some((p) => p.text.length > MAX_CHARS);
  if (words >= b.minWords && words <= b.maxWords && !tooLong) return { done: withNote(doneWith(final, fixed, draft)), discarded };
  if (lastDraft) return { done: withNote(finishDrafts(final, undefined, b, fixed)), discarded };
  return {
    discarded,
    again: {
      last: merged,
      feedback:
        (words < b.minWords
          ? `It had ${words} spoken words; it must have at least ${b.minWords}. Go into more depth on the same stories without inventing facts.`
          : `It had ${words} spoken words; it must have at most ${b.maxWords} words, and no block over ${MAX_CHARS} characters.`) +
        (wrong.length ? ` Also, every story must have ${rangeWords(range)} full sentences, but ${sentenceList(stories, wrong)}.` : ""),
    },
  };
}

/** After the last draft: shorten one that runs long, or say in plain words why there is no script. */
export function finishDrafts(last: StoryPart[] | undefined, feedback: string | undefined, b: Budget, fixed: number): Written {
  if (!last?.length) throw new PlainError(`The writing service did not return one block per story after ${MAX_DRAFTS} tries. ${feedback ?? ""}`.trim(), "format");
  const words = partWords(last);
  if (words >= b.minWords && words <= b.maxWords && !last.some((p) => p.text.length > MAX_CHARS)) return doneWith(last, fixed, MAX_DRAFTS - 1);
  if (words > b.maxWords || last.some((p) => p.text.length > MAX_CHARS)) {
    const trimmed = trimParts(last, b.maxWords);
    if (partWords(trimmed) >= b.minWords) return doneWith(trimmed, fixed, MAX_DRAFTS);
  }
  throw new PlainError(
    `The script came out at ${words + fixed} words after ${MAX_DRAFTS} tries, outside the ${b.minWords + fixed} to ${b.maxWords + fixed} words needed for a 1 to 5 minute video.`,
    "length",
  );
}

/**
 * Write the story blocks, asking again when blocks are missing (only for those stories) or the
 * length is off (FR-6); used by Preview script. A run writes one draft per turn instead
 * (pipeline/run.ts). The length is checked here in code, so a prompt asking for more or less cannot
 * change it (FR-39). Stories still missing after the last draft are left out; with none written the
 * reason and the start of the writer's answer are given.
 */
export async function writeScript(
  writer: WriterService,
  stories: Story[],
  date: string,
  wpm: number,
  messages: Messages = { signOn: "", signOff: "" },
): Promise<Written & { dropped?: Story[]; discarded?: string[] }> {
  const prompt = messages.prompt ?? DEFAULT_PROMPT;
  const fixed = countWords(messages.signOn) + countWords(messages.signOff);
  const b = budget(wpm, stories.length, fixed);
  let state: DraftState = {};
  const discarded: string[] = [];
  const sentences = sentenceRange(messages, stories.length, b.minWords);
  for (let draft = 0; draft < MAX_DRAFTS; draft++) {
    const ask = nextAsk(stories, b, state.got);
    const text = await writer.write({ prompt, template: messages.template ?? "", stories: ask.stories, date, ...ask.budget, minSentences: sentences.min, maxSentences: sentences.max, audience: messages.audience, humor: messages.humor, humorNotes: messages.humorNotes, ai: messages.ai, signOn: messages.signOn, signOff: messages.signOff, feedback: state.feedback });
    const j = takeDraft(text, stories, b, fixed, state, draft, { signOn: messages.signOn, signOff: messages.signOff, sentences });
    discarded.push(...j.discarded);
    if ("done" in j) return { ...j.done, ...(discarded.length ? { discarded } : {}) };
    if ("short" in j) {
      if (!j.short.parts.length) throw new PlainError(`The writing service did not return one block per story after ${MAX_DRAFTS} tries. ${j.short.reason} Its answer began: "${answerSnippet(text)}"`, "format");
      return { ...finishDrafts(j.short.parts, j.short.reason, b, fixed), dropped: j.short.missing, ...(discarded.length ? { discarded } : {}) };
    }
    state = j.again;
  }
  return finishDrafts(state.last, state.feedback, b, fixed);
}
