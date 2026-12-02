import { paceOf } from "../heygen/voice";
import { clock } from "../config";
import { chooseStories, DEFAULT_MIN_STORIES, gatherStories } from "../pipeline/gather";
import { budget, countWords, writeScript } from "../pipeline/script";
import { prettyDate, localDateTime } from "../pipeline/run";
import type { NewsService, WriterService } from "../services/types";
import type { Show } from "../show-types";
import type { Settings } from "../types";
import { savePreview, snapshotOf, type ScriptPreview } from "./store";

/**
 * Preview script (FR-41): the show's real pipeline up to the finished script, from the editor's
 * values (saved or not). It is given only the news and writing services, so it cannot ask HeyGen,
 * YouTube, the picture maker or the price service for anything (NFR-16). No episode is made.
 */
export async function previewScript(show: Show, s: Settings, svc: { news: NewsService; writer: WriterService }): Promise<ScriptPreview> {
  const sh = snapshotOf(show, s);
  const now = clock.now();
  const base = { at: now.toISOString(), showName: show.name, prompt: show.prompt, customTemplate: Boolean(show.template), signOn: sh.signOn, signOff: sh.signOff };
  const { stories, older, problems } = await gatherStories(svc.news, sh, now);
  if (!stories.length && !older.length) {
    const p: ScriptPreview = { ...base, stories: [], script: "", words: 0, estimatedMinutes: 0, withinLimit: false, sourceProblems: problems, note: "No stories were published by this show's sources in the last 24 hours or the 7 days before, so a real run would be skipped today." };
    await savePreview(show.id, p);
    return p;
  }
  const max = budget(paceOf(s.wordsPerMinute, sh), stories.length, countWords(sh.signOn) + countWords(sh.signOff)).maxStories;
  const min = Math.min(sh.minStories ?? DEFAULT_MIN_STORIES, max);
  const chosen = chooseStories(stories, sh.prompt, max, { older, minStories: min });
  const short =
    chosen.length < min
      ? `Only ${chosen.length} of the ${min} stories this show needs were found, even with less related stories and stories up to 7 days old. A real run would stop and wait for you to press "Proceed anyway"; this preview used the stories found.`
      : undefined;
  const date = localDateTime(now, s.timeZone).date;
  const { script, words, parts, dropped } = await writeScript(svc.writer, chosen, prettyDate(date), paceOf(s.wordsPerMinute, sh), { signOn: sh.signOn, signOff: sh.signOff, prompt: sh.prompt, template: sh.template ?? "", minSentences: sh.minSentences, maxSentences: sh.maxSentences, audience: sh.audience, humor: sh.humor, humorNotes: sh.humorNotes, ai: sh.ai?.write });
  const minutes = Math.round((words / paceOf(s.wordsPerMinute, sh)) * 10) / 10;
  const p: ScriptPreview = {
    ...base,
    stories: chosen.filter((st) => parts.some((x) => x.storyId === st.id)).map((st) => {
      const part = parts.find((x) => x.storyId === st.id);
      // The chart-or-card plan from the writer's marking only: no price request is made.
      const chart = Boolean(part?.ticker && sh.charts);
      return {
        title: st.title,
        ...(st.fillIn ? { fillIn: st.fillIn } : {}),
        ...(st.ageHours !== undefined ? { ageHours: st.ageHours } : {}),
        headline: part?.headline ?? st.title,
        sources: st.sources.map((x) => ({ outlet: x.outlet, title: x.title, url: x.url })),
        graphic: chart ? ("chart" as const) : ("card" as const),
        ...(chart ? { ticker: part!.ticker } : {}),
      };
    }),
    script,
    words,
    estimatedMinutes: minutes,
    withinLimit: minutes >= 1 && minutes <= 5,
    sourceProblems: problems,
    ...(short || dropped?.length
      ? { note: [short, dropped?.length ? `The writing service did not write ${dropped.length} of the chosen stories after 3 tries, so they were left out: ${dropped.map((d) => `"${d.title}"`).join(", ")}.` : ""].filter(Boolean).join(" ") }
      : {}),
  };
  await savePreview(show.id, p);
  return p;
}
