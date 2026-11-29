// Stock prices fetched at most once a day per symbol and shared by every show and video (NFR-15).
// When the service fails or the day's allowance is used up, the last prices kept are used, marked
// with their own date.
import { clock } from "../config";
import { PlainError } from "../retry";
import { services } from "../services";
import type { PriceSeries } from "../services/types";
import { storage, store } from "../store";
import type { Quote } from "../ticker/build";

/** Requests a day to the free price service (it allows 25); charts and the ticker share them. */
export const PRICE_REQUESTS_PER_DAY = 20;

type Entry = { day: string; fetchedAt: string; series: PriceSeries | null };
type Cache = Record<string, Entry>;

const readCache = async () => ((await storage().getDoc("priceCache")) as Cache | undefined) ?? {};
const saveEntry = async (symbol: string, e: Entry) => storage().putDoc("priceCache", { ...(await readCache()), [symbol]: e });

export type SeriesResult = { series?: PriceSeries; stale?: boolean; problem?: string; unknown?: boolean };

/** A symbol's daily prices: today's cached copy, a new fetch (once a day), or the last copy kept. */
export async function cachedSeries(symbol: string): Promise<SeriesResult> {
  const sym = symbol.trim().toUpperCase();
  const today = clock.now().toISOString().slice(0, 10);
  const cache = await readCache();
  const have = cache[sym];
  if (have && have.day === today) return have.series ? { series: have.series } : { unknown: true, problem: `The stock-price service does not know the symbol ${sym}.` };
  const stale = (problem: string): SeriesResult => (have?.series ? { series: have.series, stale: true, problem } : { problem });
  if (!(await store.secret("priceApiKey"))) return stale(`No stock-price key is saved, so ${sym} has no fresh price. Add the free key in Settings.`);
  const use = (await store.state()).priceUse;
  const count = use?.date === today ? use.count : 0;
  if (count >= PRICE_REQUESTS_PER_DAY) return stale(`Today's stock-price requests are used up, so ${sym} uses its last saved price.`);
  await store.saveState({ priceUse: { date: today, count: count + 1 } });
  try {
    const series = (await services().prices.daily(sym)) ?? null;
    await saveEntry(sym, { day: today, fetchedAt: clock.now().toISOString(), series });
    return series ? { series } : { unknown: true, problem: `The stock-price service does not know the symbol ${sym}.` };
  } catch (e) {
    return stale(`The stock-price service could not give prices for ${sym} (${e instanceof PlainError ? e.message : "no answer"}).`);
  }
}

/** The latest close and the one before, dated, for the ticker. */
export function quoteOf(series: PriceSeries, stale = false): Quote | undefined {
  const last = series.closes.at(-1);
  if (!last) return undefined;
  const prev = series.closes.at(-2);
  return { symbol: series.ticker, close: last.close, ...(prev ? { previous: prev.close } : {}), asOf: last.date, basis: "previous close", ...(stale ? { stale } : {}) };
}

/** Quotes for a show's ticker list; symbols with no price are left out and named in the problems. */
export async function tickerQuotes(symbols: string[]): Promise<{ quotes: Quote[]; problems: string[] }> {
  const quotes: Quote[] = [];
  const problems: string[] = [];
  if (symbols.length && !(await store.secret("priceApiKey"))) {
    const cache = await readCache();
    for (const s of symbols) {
      const kept = cache[s.toUpperCase()]?.series;
      const q = kept ? quoteOf(kept, true) : undefined;
      if (q) quotes.push(q);
    }
    return { quotes, problems: [`No stock-price key is saved, so the ticker shows ${quotes.length ? "the last saved prices" : "headlines only"}. Add the free key in Settings.`] };
  }
  for (const s of symbols) {
    const r = await cachedSeries(s);
    const q = r.series ? quoteOf(r.series, r.stale) : undefined;
    if (q) quotes.push(q);
    if (r.problem) problems.push(r.problem);
  }
  return { quotes, problems };
}
