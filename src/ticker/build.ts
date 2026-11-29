// What the scrolling ticker says (FR-56, FR-57): the day's headlines in story order with the show's
// stock prices spread between them, each price with its symbol, latest close, change and the date
// it is as of. Whenever prices appear, "Not investment advice" is in the ticker too.

export const DEFAULT_TICKER_SYMBOLS = ["NVDA", "MSFT", "GOOG", "AAPL", "AMZN", "META", "TSLA"];
export const MAX_TICKER_SYMBOLS = 12;
export const NOT_ADVICE = "Not investment advice";

/** One symbol's latest price: its close on `asOf` and the close before it. */
export type Quote = { symbol: string; close: number; previous?: number; asOf: string; basis: "previous close" | "delayed"; stale?: boolean };

export type TickerItem = { kind: "headline"; text: string } | { kind: "price"; text: string; change: "up" | "down" | "flat" } | { kind: "note"; text: string };

/** Clean a typed list of symbols: upper case, letters, digits, dot and dash, no repeats, at most 12. */
export function cleanSymbols(input: string | string[]): { symbols: string[]; problem?: string } {
  const raw = (Array.isArray(input) ? input : input.split(/[\s,;]+/)).map((s) => s.trim().toUpperCase()).filter(Boolean);
  const bad = raw.filter((s) => !/^[A-Z][A-Z0-9.-]{0,9}$/.test(s));
  if (bad.length) return { symbols: [], problem: `These are not stock symbols: ${bad.join(", ")}. Use symbols such as NVDA or MSFT.` };
  const symbols = [...new Set(raw)];
  if (symbols.length > MAX_TICKER_SYMBOLS) return { symbols: [], problem: `The ticker can show at most ${MAX_TICKER_SYMBOLS} stock symbols; ${symbols.length} were given.` };
  return { symbols };
}

const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** "NVDA 181.23 +1.2% (Nov 26 close)". */
export function priceText(q: Quote): { text: string; change: "up" | "down" | "flat" } {
  const pct = q.previous ? ((q.close - q.previous) / q.previous) * 100 : 0;
  const change = pct > 0.005 ? "up" : pct < -0.005 ? "down" : "flat";
  const sign = change === "up" ? "+" : change === "down" ? "-" : "";
  const when = q.basis === "delayed" ? `delayed, ${day(q.asOf)}` : `${day(q.asOf)} close`;
  return { text: `${q.symbol} ${q.close.toFixed(2)} ${sign}${Math.abs(pct).toFixed(1)}% (${when})`, change };
}

/**
 * Headlines in story order, with the prices spread evenly between them (about the same number after
 * each headline), and "Not investment advice" after each group of prices.
 */
export function buildTicker(headlines: string[], quotes: Quote[]): TickerItem[] {
  const items: TickerItem[] = [];
  const heads = headlines.map((h) => h.trim()).filter(Boolean);
  if (!heads.length && !quotes.length) return items;
  const per = heads.length ? Math.ceil(quotes.length / heads.length) : quotes.length;
  let q = 0;
  const pushPrices = () => {
    const group = quotes.slice(q, q + per);
    q += group.length;
    for (const g of group) items.push({ kind: "price", ...priceText(g) });
    if (group.length) items.push({ kind: "note", text: NOT_ADVICE });
  };
  if (!heads.length) pushPrices();
  for (const h of heads) {
    items.push({ kind: "headline", text: h });
    pushPrices();
  }
  return items;
}

/** The ticker as plain text, for the show editor's preview. */
export const tickerText = (items: TickerItem[]) => items.map((i) => i.text).join("  •  ");
