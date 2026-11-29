// Gathering and choosing for one show: used by a real run and by Preview script alike.
import { PlainError } from "../retry";
import type { FeedItem, NewsService } from "../services/types";
import type { ShowSnapshot } from "../show-types";
import type { Story } from "../types";
import { dedupe, isRoundup, rank, sameStory, tokens } from "./dedupe";

/** How many stories a show needs unless its owner set another number. */
export const DEFAULT_MIN_STORIES = 4;
/** How far back the app looks for fill-in stories, step by step, in hours (7 days at most). */
export const WIDER_WINDOWS = [36, 48, 72, 96, 120, 144, 168];
const HOUR = 3600_000;

/**
 * stories: the last 24 hours, as always. older: stories from 24 hours to 7 days before, not the same
 * event as a recent one, gathered only when the last 24 hours are short of the show's minimum.
 */
export type Gathered = { stories: Story[]; older: Story[]; problems: string[] };

const withAge = (stories: Story[], until: Date): Story[] =>
  stories.map((s) => ({ ...s, ageHours: Math.max(0, Math.round(((until.getTime() - new Date(s.publishedAt).getTime()) / HOUR) * 10) / 10) }));

/**
 * The last 24 hours of stories from the show's switched-on feeds and search terms (FR-2, FR-3). When
 * those are fewer than the show's minimum, older stories (up to 7 days) are gathered as well, and the
 * news service is asked again for the whole week.
 */
export async function gatherStories(
  news: NewsService,
  show: Pick<ShowSnapshot, "sources" | "searchTerms"> & { minStories?: number },
  until: Date,
): Promise<Gathered> {
  const sources = show.sources.filter((x) => x.enabled);
  const terms = show.searchTerms.filter((t) => t.enabled).map((t) => t.text);
  if (!sources.length && !terms.length) throw new PlainError("No news sources are switched on for this show. Add or switch on sources on the show's page.");
  const since = new Date(until.getTime() - 24 * HOUR);
  const problems: string[] = [];
  const results = await Promise.all(
    sources.map((src) =>
      news.fetchSource(src).catch(() => {
        problems.push(`${src.name} could not be read`);
        return [] as FeedItem[];
      }),
    ),
  );
  const keyed = await news.fetchKeyed(sources, since, terms).catch(() => {
    problems.push("The news service could not be read");
    return [] as FeedItem[];
  });
  if (sources.length && problems.length >= sources.length && !keyed.length && results.every((r) => !r.length))
    throw new PlainError("None of the news sources could be read. Check your internet connection and the source list.");
  const items = [...results.flat(), ...keyed.filter((k) => k.title && k.url)];
  const stories = withAge(dedupe(items, since, until), until);
  let older: Story[] = [];
  if (stories.length < (show.minStories ?? DEFAULT_MIN_STORIES)) {
    const weekAgo = new Date(until.getTime() - WIDER_WINDOWS.at(-1)! * HOUR);
    const wider = terms.length ? await news.fetchKeyed(sources, weekAgo, terms).catch(() => [] as FeedItem[]) : [];
    const all = [...items, ...wider.filter((k) => k.title && k.url)];
    older = withAge(dedupe(all, weekAgo, new Date(since.getTime() - 1)), until)
      .filter((o) => !stories.some((s) => sameStory(s, o)))
      .map((s, i) => ({ ...s, id: `o${i + 1}` }));
  }
  return { stories, older, problems };
}

/** Words that say how to write rather than what about, so they never count as the subject. */
const SCAFFOLD = new Set(
  (
    "you your writer write writing daily weekly news video videos read newscaster avatar host plain spoken english words word no not bullet points stage directions " +
    "emojis urls mention which outlet outlets reported report each story stories if there little go more depth on what rather than inventing invent cover skip " +
    "audience tone prefer about biggest most widely first kinds matter matters leave out example for they already know who watching watches calm clear upbeat dry factual " +
    "style angle show episode today minutes minute short long length do don't should must only also like any all some other others make sure keep use"
  ).split(" "),
);

/** The subject words of a prompt: what its stories should be about. */
export function subjectWords(prompt: string): Set<string> {
  return new Set([...tokens(prompt)].filter((w) => !SCAFFOLD.has(w) && !/^\d+$/.test(w)));
}

/** How closely a story fits the subject: how many of the subject's words it uses (all fit when the prompt names none). */
export function relevance(s: Story, words: Set<string>): number {
  if (!words.size) return 1;
  return [...tokens(`${s.title} ${s.summary}`)].filter((t) => words.has(t)).length;
}

const newer = (a: Story, b: Story) => b.publishedAt.localeCompare(a.publishedAt);

/**
 * Highlights for the show (FR-4): the stories of the last 24 hours that touch the show's subject,
 * biggest and newest first, as many as fit the time limit. When those are fewer than the show's
 * minimum, real fill-in stories make up the difference, the more relevant always first: the other
 * stories of the last 24 hours, then older ones, the window widened step by step up to 7 days. The
 * result can still be short of the minimum; the run then asks the owner.
 */
export function chooseStories(stories: Story[], prompt: string, maxStories: number, opts: { older?: Story[]; minStories?: number } = {}): Story[] {
  const words = subjectWords(prompt);
  const min = Math.min(opts.minStories ?? DEFAULT_MIN_STORIES, maxStories);
  // Single stories first; roundups and newsletters only when the single stories fall short of the minimum.
  const related = rank(stories.filter((s) => relevance(s, words) > 0));
  const single = related.filter((s) => !isRoundup(s.title)).slice(0, maxStories);
  const on = single.length >= min ? single : [...single, ...related.filter((s) => isRoundup(s.title)).slice(0, min - single.length)];
  if (on.length >= min) return on;
  const picked = [...on];
  const take = (pool: Story[], fillIn: Story["fillIn"]) => {
    const order = [...pool].sort((a, b) => Number(isRoundup(a.title)) - Number(isRoundup(b.title)) || relevance(b, words) - relevance(a, words) || newer(a, b));
    for (const s of order) {
      if (picked.length >= min) return;
      if (!picked.some((p) => p.id === s.id)) picked.push({ ...s, fillIn });
    }
  };
  take(stories, "less related");
  const older = opts.older ?? [];
  for (const hours of WIDER_WINDOWS) {
    if (picked.length >= min) break;
    take(older.filter((s) => (s.ageHours ?? 0) <= hours), "older");
  }
  return picked;
}
