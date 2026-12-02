// The built-in publications every show can switch on: well-known outlets with a public feed, grouped by
// kind. A show keeps only the ones it has switched on (in its own list of sources, by feed address);
// any other feed a show has is one of its own and is listed apart, so nothing a show already reads is lost.
import type { Source } from "../types";

export const SOURCE_CATEGORIES = ["news", "science", "technology", "business", "health", "culture", "sport", "other"] as const;
export type SourceCategory = (typeof SOURCE_CATEGORIES)[number];

export const CATEGORY_LABEL: Record<SourceCategory, string> = {
  news: "General news",
  science: "Science",
  technology: "Technology",
  business: "Business",
  health: "Health",
  culture: "Culture",
  sport: "Sport",
  other: "Other",
};

export type CatalogSource = { id: string; name: string; description: string; category: SourceCategory; url: string };

export const SOURCE_CATALOG: CatalogSource[] = [
  {"id": "bbc-news", "name": "BBC News", "description": "World and UK news from the British public broadcaster.", "category": "news", "url": "https://feeds.bbci.co.uk/news/rss.xml"},
  {"id": "the-guardian", "name": "The Guardian", "description": "World news, opinion and features; free to read.", "category": "news", "url": "https://www.theguardian.com/world/rss"},
  {"id": "npr", "name": "NPR", "description": "US public radio's top news stories.", "category": "news", "url": "https://feeds.npr.org/1001/rss.xml"},
  {"id": "al-jazeera", "name": "Al Jazeera", "description": "International news with a Middle East and Global South focus.", "category": "news", "url": "https://www.aljazeera.com/xml/rss/all.xml"},
  {"id": "cbc-news", "name": "CBC News", "description": "Canada's public broadcaster: top stories at home and abroad.", "category": "news", "url": "https://www.cbc.ca/webfeed/rss/rss-topstories"},
  {"id": "abc-news-australia", "name": "ABC News Australia", "description": "Australia's public broadcaster: national and world news.", "category": "news", "url": "https://www.abc.net.au/news/feed/2942460/rss.xml"},
  {"id": "deutsche-welle", "name": "Deutsche Welle", "description": "Germany's international broadcaster, in English.", "category": "news", "url": "https://rss.dw.com/xml/rss-en-all"},
  {"id": "france-24", "name": "France 24", "description": "French international news channel, English edition.", "category": "news", "url": "https://www.france24.com/en/rss"},
  {"id": "the-independent", "name": "The Independent", "description": "UK-based world news and comment.", "category": "news", "url": "https://www.independent.co.uk/news/world/rss"},
  {"id": "cbs-news", "name": "CBS News", "description": "US network news: latest headlines.", "category": "news", "url": "https://www.cbsnews.com/latest/rss/main"},
  {"id": "nature", "name": "Nature", "description": "Research news and features from the science journal.", "category": "science", "url": "https://www.nature.com/nature.rss"},
  {"id": "sciencedaily", "name": "ScienceDaily", "description": "Research summaries from universities and labs, every day.", "category": "science", "url": "https://www.sciencedaily.com/rss/all.xml"},
  {"id": "phys-org", "name": "Phys.org", "description": "Physics, chemistry, biology and space research news.", "category": "science", "url": "https://phys.org/rss-feed/"},
  {"id": "science-news", "name": "Science News", "description": "Independent science journalism since 1921.", "category": "science", "url": "https://www.sciencenews.org/feed"},
  {"id": "quanta", "name": "Quanta Magazine", "description": "Deep stories on maths, physics, biology and computing.", "category": "science", "url": "https://api.quantamagazine.org/feed/"},
  {"id": "nasa", "name": "NASA", "description": "Space agency news releases: missions, launches, discoveries.", "category": "science", "url": "https://www.nasa.gov/news-release/feed/"},
  {"id": "live-science", "name": "Live Science", "description": "Science news explained plainly, from animals to archaeology.", "category": "science", "url": "https://www.livescience.com/feeds/all"},
  {"id": "ars-technica", "name": "Ars Technica", "description": "Technology, science and policy in depth.", "category": "technology", "url": "https://feeds.arstechnica.com/arstechnica/index"},
  {"id": "the-verge", "name": "The Verge", "description": "Consumer tech, gadgets and the companies behind them.", "category": "technology", "url": "https://www.theverge.com/rss/index.xml"},
  {"id": "techcrunch", "name": "TechCrunch", "description": "Start-ups, venture money and the tech industry.", "category": "technology", "url": "https://techcrunch.com/feed/"},
  {"id": "engadget", "name": "Engadget", "description": "Gadget news and reviews.", "category": "technology", "url": "https://www.engadget.com/rss.xml"},
  {"id": "cnet", "name": "CNET", "description": "Tech news, reviews and how-tos.", "category": "technology", "url": "https://www.cnet.com/rss/news/"},
  {"id": "zdnet", "name": "ZDNet", "description": "Business technology and IT news.", "category": "technology", "url": "https://www.zdnet.com/news/rss.xml"},
  {"id": "techradar", "name": "TechRadar", "description": "Tech news and buying advice, UK-based.", "category": "technology", "url": "https://www.techradar.com/rss"},
  {"id": "gizmodo", "name": "Gizmodo", "description": "Tech, science and culture with attitude.", "category": "technology", "url": "https://gizmodo.com/feed"},
  {"id": "cnbc", "name": "CNBC", "description": "Markets, business and finance headlines.", "category": "business", "url": "https://www.cnbc.com/id/100003114/device/rss/rss.html"},
  {"id": "marketwatch", "name": "MarketWatch", "description": "Stock market and personal finance news.", "category": "business", "url": "https://feeds.content.dowjones.io/public/rss/mw_topstories"},
  {"id": "fast-company", "name": "Fast Company", "description": "Business, innovation and design.", "category": "business", "url": "https://www.fastcompany.com/latest/rss"},
  {"id": "inc", "name": "Inc.", "description": "Small business, founders and management.", "category": "business", "url": "https://www.inc.com/rss/"},
  {"id": "entrepreneur", "name": "Entrepreneur", "description": "Advice and news for people running businesses.", "category": "business", "url": "https://www.entrepreneur.com/latest.rss"},
  {"id": "kiplinger", "name": "Kiplinger", "description": "Personal finance, retirement and tax.", "category": "business", "url": "https://www.kiplinger.com/feed/all"},
  {"id": "stat", "name": "STAT", "description": "Health, medicine and the life sciences.", "category": "health", "url": "https://www.statnews.com/feed/"},
  {"id": "kff-health-news", "name": "KFF Health News", "description": "Non-profit journalism on US health policy and care.", "category": "health", "url": "https://kffhealthnews.org/feed/"},
  {"id": "medical-xpress", "name": "Medical Xpress", "description": "Medical research news, daily.", "category": "health", "url": "https://medicalxpress.com/rss-feed/"},
  {"id": "news-medical", "name": "News-Medical", "description": "Medical and life-science news for a general reader.", "category": "health", "url": "https://www.news-medical.net/syndication.axd?format=rss"},
  {"id": "psychology-today", "name": "Psychology Today", "description": "Mind, behaviour and mental health.", "category": "health", "url": "https://www.psychologytoday.com/us/front/feed"},
  {"id": "pitchfork", "name": "Pitchfork", "description": "Music news and reviews.", "category": "culture", "url": "https://pitchfork.com/feed/feed-news/rss"},
  {"id": "rolling-stone", "name": "Rolling Stone", "description": "Music, film, TV and pop culture.", "category": "culture", "url": "https://www.rollingstone.com/feed/"},
  {"id": "variety", "name": "Variety", "description": "Film, TV and the entertainment business.", "category": "culture", "url": "https://variety.com/feed/"},
  {"id": "deadline", "name": "Deadline", "description": "Hollywood news as it breaks.", "category": "culture", "url": "https://deadline.com/feed/"},
  {"id": "polygon", "name": "Polygon", "description": "Games, film and TV for fans.", "category": "culture", "url": "https://www.polygon.com/rss/index.xml"},
  {"id": "hollywood-reporter", "name": "The Hollywood Reporter", "description": "Entertainment industry news and awards.", "category": "culture", "url": "https://www.hollywoodreporter.com/feed/"},
  {"id": "espn", "name": "ESPN", "description": "US and world sport headlines.", "category": "sport", "url": "https://www.espn.com/espn/rss/news"},
  {"id": "bbc-sport", "name": "BBC Sport", "description": "Football, cricket, rugby and more, from the UK.", "category": "sport", "url": "https://feeds.bbci.co.uk/sport/rss.xml"},
  {"id": "sky-sports", "name": "Sky Sports", "description": "UK sport news and results.", "category": "sport", "url": "https://www.skysports.com/rss/12040"},
  {"id": "cbs-sports", "name": "CBS Sports", "description": "US sport headlines and analysis.", "category": "sport", "url": "https://www.cbssports.com/rss/headlines/"},
  {"id": "yahoo-sports", "name": "Yahoo Sports", "description": "Scores, news and fantasy sport.", "category": "sport", "url": "https://sports.yahoo.com/rss/"},
  {"id": "atlas-obscura", "name": "Atlas Obscura", "description": "Curious places, food and history.", "category": "other", "url": "https://www.atlasobscura.com/feeds/latest"},
  {"id": "lifehacker", "name": "Lifehacker", "description": "Tips for life, work and tech.", "category": "other", "url": "https://lifehacker.com/feed/rss"},
  {"id": "smithsonian", "name": "Smithsonian Magazine", "description": "History, science, art and travel from the Smithsonian.", "category": "other", "url": "https://www.smithsonianmag.com/rss/latest_articles/"},
];

/** A feed address as compared: no scheme, no "www.", no trailing slash, host in lower case. */
export function feedKey(url: string): string {
  try {
    const u = new URL(url.trim());
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

const BY_KEY = new Map(SOURCE_CATALOG.map((c) => [feedKey(c.url), c]));
const BY_ID = new Map(SOURCE_CATALOG.map((c) => [c.id, c]));

export const catalogById = (id: string) => BY_ID.get(id);
/** The built-in publication with this feed address, if it is one. */
export const catalogFor = (url: string) => BY_KEY.get(feedKey(url));

/**
 * A show's sources as its page lists them: every built-in publication with whether the show has it
 * switched on, and the show's own sources (every feed that is not a built-in one) in their saved order.
 */
export function splitSources(sources: Source[]): { builtIn: (CatalogSource & { enabled: boolean })[]; own: Source[] } {
  const on = new Set(sources.filter((s) => s.enabled).map((s) => feedKey(s.url)));
  return {
    builtIn: SOURCE_CATALOG.map((c) => ({ ...c, enabled: on.has(feedKey(c.url)) })),
    own: sources.filter((s) => !catalogFor(s.url)),
  };
}
