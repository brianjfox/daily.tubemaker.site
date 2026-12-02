import { PlainError } from "../retry";
import type { NewsService, WriterService } from "../services/types";
import type { Source } from "../types";
import type { AiChoice } from "../show-types";

/** At most this many suggested feeds are checked, each for at most this long. */
export const MAX_CANDIDATES = 12;
const CHECK_MS = 8000;

export type Suggested = { feeds: Source[]; terms: string[]; dropped: string[] };

/**
 * Feeds and search terms for a subject (FR-47): the writing service proposes them, each feed is read
 * once, and those that cannot be read or have no stories are dropped. They are only suggestions:
 * the owner sees the list and edits it before saving.
 */
export async function suggestSources(writer: WriterService, news: NewsService, prompt: string, ai?: AiChoice): Promise<Suggested> {
  if (!writer.suggestSources) throw new PlainError("The writing service cannot suggest sources.");
  const raw = await writer.suggestSources(prompt, ai);
  const seen = new Set<string>();
  const candidates: Source[] = [];
  for (const f of raw.feeds) {
    let url: URL;
    try {
      url = new URL(f.url);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    if (seen.has(url.toString())) continue;
    seen.add(url.toString());
    candidates.push({ name: (f.name || url.hostname).trim().slice(0, 80), url: url.toString(), enabled: true });
    if (candidates.length >= MAX_CANDIDATES) break;
  }
  const checked = await Promise.all(
    candidates.map(async (src) => {
      try {
        const items = await Promise.race([
          news.fetchSource(src),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error("too slow")), CHECK_MS)),
        ]);
        return { src, ok: items.length > 0 };
      } catch {
        return { src, ok: false };
      }
    }),
  );
  const terms = [...new Set(raw.terms.map((t) => t.trim()).filter((t) => t && t.length <= 200))].slice(0, 5);
  return { feeds: checked.filter((c) => c.ok).map((c) => c.src), terms, dropped: checked.filter((c) => !c.ok).map((c) => c.src.name) };
}
