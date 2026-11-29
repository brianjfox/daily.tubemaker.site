// Daily closing prices from Alpha Vantage's free tier (25 requests a day per key). One request per
// chart; the picture step counts requests per day and stops asking well before the limit (NFR-15).
import { PlainError, TransientError, withRetry } from "../retry";
import { store } from "../store";
import type { PriceSeries, PriceService } from "./types";

const AV = "https://www.alphavantage.co/query";
/** About three months of trading days. */
export const CHART_DAYS = 63;

async function key() {
  const k = await store.secret("priceApiKey");
  if (!k) throw new PlainError("No stock-price key saved. Add the free Alpha Vantage key in Settings.", "auth");
  return k;
}

async function ask(params: Record<string, string>) {
  const q = new URLSearchParams({ ...params, apikey: await key() });
  let res: Response;
  try {
    res = await fetch(`${AV}?${q}`, { signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new TransientError("The stock-price service did not answer");
  }
  if (res.status === 429 || res.status >= 500) throw new TransientError(`The stock-price service answered ${res.status}`);
  if (!res.ok) throw new PlainError(`The stock-price service rejected the request (${res.status}).`);
  const body = (await res.json()) as any;
  const info = String(body?.Information || body?.Note || "");
  if (/api key|apikey/i.test(info) && /invalid/i.test(info)) throw new PlainError("The stock-price service refused the key. Check it in Settings.", "auth");
  if (info) throw new PlainError(`The stock-price service's daily limit is reached: ${info.slice(0, 160)}`, "limit");
  return body;
}

/** Turn Alpha Vantage's daily series into dated closes, newest last, at most CHART_DAYS. */
export function parseDaily(ticker: string, body: any): PriceSeries | undefined {
  const series = body?.["Time Series (Daily)"];
  if (!series || typeof series !== "object") return undefined;
  const closes = Object.entries(series)
    .map(([date, v]: [string, any]) => ({ date, close: Number(v?.["4. close"]) }))
    .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.date) && Number.isFinite(x.close) && x.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-CHART_DAYS);
  return closes.length >= 2 ? { ticker: String(body?.["Meta Data"]?.["2. Symbol"] || ticker).toUpperCase(), closes } : undefined;
}

export const realPrices: PriceService = {
  async daily(ticker) {
    const symbol = ticker.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(symbol)) return undefined;
    const body = await withRetry("The stock-price service", () => ask({ function: "TIME_SERIES_DAILY", symbol, outputsize: "compact" }));
    if (body?.["Error Message"]) return undefined; // the service does not know this ticker
    return parseDaily(symbol, body);
  },
  async test() {
    const body = await withRetry("The stock-price service", () => ask({ function: "GLOBAL_QUOTE", symbol: "IBM" }));
    if (!body?.["Global Quote"]) throw new PlainError("The stock-price service answered, but without prices.");
    return "The stock-price service accepted the key (this test used 1 of its 25 free requests today).";
  },
};
