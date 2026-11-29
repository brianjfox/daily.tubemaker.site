import type { Story } from "../types";
import type { FeedItem } from "../services/types";

const STOP = new Set("a an the and or of to in on for with by at from as is are be its it this that new says said after over into about how why what will can".split(" "));

export function tokens(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 1 && !STOP.has(w)),
  );
}

function similarity(a: Set<string>, b: Set<string>) {
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  const union = a.size + b.size - shared;
  return union === 0 ? 0 : shared / union;
}

const outletKey = (o: string) => o.trim().toLowerCase().replace(/^the\s+/, "").replace(/\s+/g, " ");
const sameUrl = (a: string, b: string) => a === b || a.replace(/[?#].*$/, "").replace(/\/$/, "") === b.replace(/[?#].*$/, "").replace(/\/$/, "");

/**
 * Keep items from the window and merge the same event reported by several outlets into one story:
 * items with the same link, or with mostly the same headline words from different outlets. Several
 * items from one outlet are never merged, however alike their headlines (a newsletter's dated
 * "Intelligence Brief" items, for example, are each their own story).
 */
export function dedupe(items: FeedItem[], since: Date, until: Date): Story[] {
  const recent = items.filter((i) => {
    const t = new Date(i.publishedAt).getTime();
    return t >= since.getTime() && t <= until.getTime();
  });
  const groups: { items: FeedItem[]; toks: Set<string>[] }[] = [];
  for (const item of recent) {
    if (groups.some((g) => g.items.some((x) => sameUrl(x.url, item.url)))) continue;
    const toks = tokens(item.title);
    const outlet = outletKey(item.outlet || "");
    const g = groups.find(
      (g) => !(outlet && g.items.some((x) => outletKey(x.outlet || "") === outlet)) && g.toks.some((t) => similarity(t, toks) >= 0.5),
    );
    if (g) {
      g.items.push(item);
      g.toks.push(toks);
    } else groups.push({ items: [item], toks: [toks] });
  }
  return groups.map((g, i) => {
    const first = [...g.items].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt))[0]!;
    const longest = g.items.reduce((a, b) => (b.summary.length > a.summary.length ? b : a));
    return {
      id: `s${i + 1}`,
      title: first.title,
      summary: longest.summary,
      publishedAt: first.publishedAt,
      sources: g.items.map((x) => ({ outlet: x.outlet, title: x.title, url: x.url, publishedAt: x.publishedAt })),
    };
  });
}

/** A newsletter, roundup or digest rather than one story ("E-Mobility Intelligence Brief – November 26"). */
export function isRoundup(title: string): boolean {
  return /\b(intelligence brief|briefing|brief(?:s)?\s*[–—:-]|news in brief|in brief|round-?up|digest|newsletter|recap|week in review|this week in|weekly (?:wrap|update|news)|daily (?:wrap|update|news)|top \d+ (?:stories|news)|what we(?:'|’)re reading|headlines? (?:of|for) the (?:day|week))\b/i.test(
    title,
  );
}

/** Biggest stories first: single stories before roundups, then reported by more outlets, then newer. */
export function rank(stories: Story[]): Story[] {
  const outlets = (s: Story) => new Set(s.sources.map((x) => outletKey(x.outlet || ""))).size;
  const roundup = (s: Story) => (isRoundup(s.title) ? 1 : 0);
  return [...stories].sort((a, b) => roundup(a) - roundup(b) || outlets(b) - outlets(a) || b.publishedAt.localeCompare(a.publishedAt));
}

/** Whether two stories are the same event (a shared link, or mostly the same headline words). */
export function sameStory(a: Story, b: Story): boolean {
  if (a.sources.some((x) => b.sources.some((y) => y.url === x.url))) return true;
  return similarity(tokens(a.title), tokens(b.title)) >= 0.5;
}
