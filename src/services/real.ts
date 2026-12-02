import { parseFeed } from "./feed";
import { composePrompt } from "../pipeline/compose";
import { config, writeTimeoutMs } from "../config";
import { checkResponse, PlainError, TransientError, withRetry, WriterError } from "../retry";
import { store } from "../store";
import type { AiChoice, AiProvider } from "../show-types";
import { PROVIDERS, resolveChoice } from "./ai-providers";
import type { Source } from "../types";
import { mailer } from "./mailer";
import { realPrices } from "./prices";
import { realFootage } from "./footage";
import type { SmtpServer } from "./mailer";
import type { Choice, ClipRequest, FeedItem, HeygenRequest, HeygenService, HeygenVideo, MailService, NewsService, Services, WriterService, YoutubeService } from "./types";

const UA = "DailyAINewsBot/1.0";
const timeout = (ms: number) => AbortSignal.timeout(ms);

async function get(service: string, url: string, init: RequestInit = {}) {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: init.signal ?? timeout(30_000) });
  } catch (e) {
    throw new TransientError(`${service} did not answer`);
  }
  return checkResponse(service, res);
}

const strip = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

/**
 * What each feed gave the last time it was read, by feed address. A feed read successfully is not
 * read again for NEWS_CACHE_MINUTES (30 unless set; 0 turns this off), so several shows with the
 * same sources, a preview followed by a run, and a retry all share one read. A read that fails is
 * never kept: the next ask tries the feed again. Kept in memory only, so a restart starts empty.
 */
const feedCache = new Map<string, { at: number; items: Omit<FeedItem, "outlet">[] }>();
export const newsCacheMs = () => {
  const m = Number(process.env.NEWS_CACHE_MINUTES ?? 30);
  return Number.isFinite(m) && m > 0 ? m * 60_000 : 0;
};
/** Forget every kept feed (tests; nothing else needs it). */
export const clearNewsCache = () => feedCache.clear();

export const realNews: NewsService = {
  async fetchSource(source: Source, opts: { fresh?: boolean } = {}) {
    const ttl = newsCacheMs();
    const kept = feedCache.get(source.url);
    // The outlet's name is the show's own name for the feed, so it is put on each time.
    if (kept && !opts.fresh && ttl && Date.now() - kept.at < ttl) return kept.items.map((i) => ({ outlet: source.name, ...i }));
    const res = await withRetry(source.name, () => get(source.name, source.url, { headers: { "user-agent": UA } }), 3);
    const items = parseFeed(await res.text())
      .filter((i) => i.title && i.link)
      .map((i) => {
        const when = new Date(i.date || 0);
        return {
          title: strip(i.title),
          summary: strip(i.summary).slice(0, 600),
          url: i.link,
          publishedAt: (Number.isNaN(when.getTime()) ? new Date(0) : when).toISOString(),
        };
      });
    if (ttl) feedCache.set(source.url, { at: Date.now(), items });
    return items.map((i) => ({ outlet: source.name, ...i }));
  },
  async fetchKeyed(sources: Source[], since: Date, terms: string[] = []) {
    // The show's search terms make the query; a show without terms asks the news service nothing.
    if (!terms.length) return [];
    const key = await store.secret("newsApiKey");
    if (!key) return [];
    const domains = sources
      .map((s) => new URL(s.url).hostname.replace(/^(www|feeds)\./, ""))
      .filter((d) => d !== "feedburner.com") // a feed relay, not an outlet's own site
      .join(",");
    const q = terms.join(" OR ").slice(0, 500);
    const url = `https://newsapi.org/v2/everything?q=${encodeURIComponent(q)}&language=en&sortBy=popularity&pageSize=50&from=${since.toISOString()}${domains ? `&domains=${domains}` : ""}`;
    const res = await withRetry("News service", () => get("News service", url, { headers: { "x-api-key": key } }), 3);
    const body = (await res.json()) as any;
    return (body.articles || []).map(
      (a: any): FeedItem => ({
        outlet: a.source?.name || "News service",
        title: a.title || "",
        summary: a.description || "",
        url: a.url,
        publishedAt: a.publishedAt,
      }),
    );
  },
};

/** The writing model when a show picks none: Anthropic's default; ANTHROPIC_MODEL overrides it. */
export const WRITER_MODEL = () => PROVIDERS.anthropic.defaultModel();

/** Room for the longest allowed script (about 1.6 tokens a word with headlines and separators), and no more. */
export const scriptMaxTokens = (maxWords: number, stories: number) => Math.min(4096, Math.ceil(maxWords * 1.6 + stories * 40 + 300));

const apiMessage = (body: any) => String((typeof body?.error === "string" ? body.error : body?.error?.message) || body?.message || "").slice(0, 300);

/** Claude models that only think when asked to; every other model may think before it answers, which uses up answer room. */
const NO_THINKING_BY_DEFAULT = /^claude-(3|sonnet-4-[0-6]|opus-4-[0-8]|haiku-4-5|sonnet-4($|-\d{8})|opus-4($|-\d{8}))/;
/** Extra room for a model's own thinking, so the answer is not cut short by it. */
const THINKING_ROOM = 12_000;

/** One picture or piece of text in a request, in the shape Anthropic takes; turned into each other service's own shape. */
type Part = { type: "text"; text: string } | { type: "image"; source: { type: "url"; url: string } | { type: "base64"; media_type: string; data: string } };
const imageAddress = (s: Extract<Part, { type: "image" }>["source"]) => (s.type === "url" ? s.url : `data:${s.media_type};base64,${s.data}`);

/** The web request for one answer from the chosen service: where, with which headers, and the body. */
function requestFor(provider: AiProvider, base: string, key: string, model: string, prompt: string | unknown[], maxTokens: number): { url: string; headers: Record<string, string>; body: unknown } {
  if (provider === "anthropic")
    return {
      url: `${base}/messages`,
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: { model, max_tokens: NO_THINKING_BY_DEFAULT.test(model) ? maxTokens : maxTokens + THINKING_ROOM, messages: [{ role: "user", content: prompt }] },
    };
  // OpenAI and Venice take the same chat request; pictures go as image_url parts.
  const content =
    typeof prompt === "string"
      ? prompt
      : (prompt as Part[]).map((p) => (p.type === "image" ? { type: "image_url", image_url: { url: imageAddress(p.source) } } : { type: "text", text: p.text }));
  return {
    url: `${base}/chat/completions`,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: {
      model,
      messages: [{ role: "user", content }],
      // Reasoning models count their thinking against this limit, so they get room for it.
      max_completion_tokens: maxTokens + THINKING_ROOM,
      // Venice: no system prompt of its own, and a reasoning model's thinking kept out of the answer.
      ...(provider === "venice" ? { venice_parameters: { include_venice_system_prompt: false, strip_thinking_response: true } } : {}),
    },
  };
}

/** The answer's text and why the service stopped, from either answer shape. */
function answerOf(provider: AiProvider, body: any): { text: string; refused: boolean; cutShort: boolean } {
  if (provider === "anthropic") {
    const text = Array.isArray(body?.content) ? body.content.map((c: any) => (c?.type === "text" && typeof c.text === "string" ? c.text : "")).join("").trim() : "";
    return { text, refused: body?.stop_reason === "refusal", cutShort: body?.stop_reason === "max_tokens" };
  }
  const choice = body?.choices?.[0];
  const content = choice?.message?.content;
  const text = (typeof content === "string" ? content : Array.isArray(content) ? content.map((c: any) => (typeof c?.text === "string" ? c.text : "")).join("") : "").trim();
  return { text, refused: Boolean(choice?.message?.refusal) || choice?.finish_reason === "content_filter", cutShort: choice?.finish_reason === "length" };
}

/**
 * One request to the AI service a show chose for the job (Anthropic and its default model when none
 * is given), given up after writeTimeoutMs (reading the answer included). Every failure is a
 * WriterError with its status, a plain message and the time it took; nothing here waits or tries
 * again, so the caller decides (a run tries again on a later turn, see run.ts).
 */
export async function askWriterOnce(prompt: string | unknown[], maxTokens: number, limit = writeTimeoutMs(), ai?: AiChoice): Promise<string> {
  const { provider, model, info } = resolveChoice(ai);
  // The app's first writing service keeps its plain name in messages; the others are named.
  const name = provider === "anthropic" ? "The AI writing service" : `The AI writing service (${info.label})`;
  const key = await store.secret(info.secret);
  if (!key) throw new PlainError(provider === "anthropic" ? "No key for the AI writing service. Add it in Settings." : `No key is saved for ${info.label}, the AI service this show uses here. Add it in Settings, or choose another service on the show's Settings tab.`, "auth");
  const started = Date.now();
  const secs = () => Math.round((Date.now() - started) / 100) / 10;
  const fail = (message: string, retryable: boolean, status?: number, retryAfterMs?: number) =>
    new WriterError(message, retryable, status, Date.now() - started, retryAfterMs);
  const req = requestFor(provider, info.baseUrl(), key, model, prompt, maxTokens);
  let res: Response;
  let raw: string;
  try {
    res = await fetch(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(req.body), signal: timeout(limit) });
    raw = await res.text();
  } catch (e) {
    const errName = (e as Error)?.name;
    if (errName === "TimeoutError" || errName === "AbortError" || Date.now() - started >= limit)
      throw fail(`${name} did not answer within ${Math.round(limit / 1000)} seconds, so the request was given up.`, true);
    throw fail(`${name} could not be reached (${(e as Error)?.message || "no connection"}).`, true);
  }
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {}
  if (!res.ok) {
    const detail = apiMessage(body);
    const ra = Number(res.headers.get("retry-after"));
    const retryAfter = ra > 0 ? ra * 1000 : undefined;
    const tail = detail ? `: ${detail}` : "";
    if (res.status === 429) throw fail(`${name} is limiting requests (429)${tail}.`, true, 429, retryAfter);
    if (res.status === 529) throw fail(`${name} is overloaded (529)${tail}.`, true, 529, retryAfter);
    if (res.status >= 500) throw fail(`${name} had a problem (${res.status})${tail}.`, true, res.status, retryAfter);
    if (res.status === 401 || res.status === 403)
      throw fail(`${name} refused the key (${res.status})${tail}. Check the key and the account's credit in Settings.`, false, res.status);
    if (res.status === 402) throw fail(`${name} says the account has no credit left (402)${tail}.`, false, 402);
    if (res.status === 404) throw fail(`${name} does not know the model "${model}" (404)${tail}.`, false, 404);
    throw fail(`${name} rejected the request (${res.status})${tail}.`, false, res.status);
  }
  const answer = answerOf(provider, body);
  if (answer.refused) throw fail(`${name} declined to answer this request (model "${model}"). Try another model or service on the show's Settings tab.`, false, res.status);
  if (!answer.text)
    throw fail(
      answer.cutShort
        ? `${name} ran out of room before it wrote anything (model "${model}" used its whole answer on thinking). It is tried again; if it keeps happening, choose another model.`
        : `${name} answered after ${secs()} seconds with something that was not a script (${body ? "no text in it" : "not readable"}).`,
      true,
      res.status,
    );
  return answer.text;
}

const between = (s: string) => s.replace(/<<<|>>>/g, "").replace(/\s+/g, " ").trim();

/** Asks for one stock-library search phrase per story. */
export function footageTermsPrompt(stories: { headline: string; text: string }[]): string {
  return `A news video shows a few seconds of stock video (from a free library such as Pexels) during some of its stories. For each story below, give one search phrase of 1 to 3 plain English words naming something that can be filmed and that a stock library is sure to have, fitting the story's subject: a place, an object or an activity (for example "data center", "robot arm", "stock exchange", "doctor laptop", "wind turbines"). Never use names of companies, products or people, and never words that would have to appear as text on screen.
The stories are between the markers, one per line, numbered.
<<<STORIES
${stories.map((s, i) => `${i + 1}. ${between(s.headline)}: ${between(s.text).slice(0, 300)}`).join("\n")}
STORIES>>>
Answer with JSON only, in this shape, one phrase per story in the same order: {"terms":["phrase for story 1","phrase for story 2"]}`;
}

/** The phrases from the answer; a missing or unusable one is "" (the caller then makes its own). */
export function parseFootageTerms(text: string, count: number): string[] {
  let terms: unknown[] = [];
  try {
    const parsed = JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] || "{}");
    if (Array.isArray(parsed.terms)) terms = parsed.terms;
  } catch {}
  return Array.from({ length: count }, (_, i) => {
    const t = typeof terms[i] === "string" ? (terms[i] as string) : "";
    return t.replace(/[^\p{L}\p{N} '-]/gu, " ").replace(/\s+/g, " ").trim().split(" ").slice(0, 4).join(" ").slice(0, 60);
  });
}

/** Asks which preview picture fits a story, preferring ones with no words on them. */
export function pickFootagePrompt(req: { headline: string; text: string; kind: "video" | "photo"; previews: string[] }): string {
  const what = req.kind === "video" ? "stock video clips (each picture above is a frame from one clip)" : "stock photos";
  return `Above are ${req.previews.length} numbered ${what}. One of them will be shown in a news video during the story between the markers, while the presenter reads it.
<<<STORY
${between(req.headline)}: ${between(req.text).slice(0, 600)}
STORY>>>
Choose the one that fits the story's subject best and would not mislead a viewer. Strongly prefer one with no words, captions, subtitles, logos, watermarks or brand names visible in it; choose one with visible words only when no other fits. Do not choose one that shows a recognizable real person, something unsuitable for a general audience, or something unrelated to the story. If none fits, answer 0.
Answer with JSON only, in this shape: {"pick": 2, "text": false}  ("pick" is the picture's number, or 0 for none; "text" says whether words are visible in the picked one.)`;
}

/** Asks which of a video's frames shows a story's subject best, so that part of the video is the part shown. */
export function pickMomentPrompt(req: { headline: string; text: string; term: string; frames: unknown[] }): string {
  return `Above are ${req.frames.length} numbered frames taken at even steps through one video, in order. A few seconds of that video will be shown in a news video during the story between the markers, while the presenter reads it. The video was found by searching for "${between(req.term).slice(0, 100)}".
<<<STORY
${between(req.headline)}: ${between(req.text).slice(0, 600)}
STORY>>>
Choose the frame whose part of the video shows the story's subject best. Prefer a frame with no words, captions, subtitles, title cards, logos or watermarks, and without a person talking to the camera. If no frame shows the subject, answer 0.
Answer with JSON only, in this shape: {"pick": 3}  ("pick" is the frame's number, or 0 for none.)`;
}

/** The picked position (from 0), or undefined for none or an unreadable answer. */
export function parseFootagePick(text: string, count: number): number | undefined {
  try {
    const n = Number(JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] || "{}").pick);
    return Number.isInteger(n) && n >= 1 && n <= count ? n - 1 : undefined;
  } catch {
    return undefined;
  }
}

/** For short requests from the dashboard (source suggestions): a few quick tries. */
async function askWriter(prompt: string, maxTokens: number, ai?: AiChoice) {
  return withRetry(
    "AI writing service",
    async () => {
      try {
        return await askWriterOnce(prompt, maxTokens, undefined, ai);
      } catch (e) {
        if (e instanceof WriterError) throw e.retryable ? new TransientError(e.message, e.retryAfterMs && Math.min(e.retryAfterMs, 10_000)) : new PlainError(e.message);
        throw e;
      }
    },
    3,
  );
}

export const realWriter: WriterService = {
  async write(req) {
    return askWriterOnce(composePrompt(req), scriptMaxTokens(req.maxWords, req.stories.length), undefined, req.ai);
  },
  async suggestSources(subject, ai) {
    const text = await askWriter(
      `Suggest news sources for a daily news video show. The show's subject prompt is between the markers.
<<<SUBJECT
${subject.replace(/<<<|>>>/g, "")}
SUBJECT>>>
List up to 10 RSS or Atom feed addresses of well-known, reputable news outlets or official sources that publish often about this subject, and up to 5 short search terms for a news search service.
Answer with JSON only, in this shape: {"feeds":[{"name":"Outlet name","url":"https://..."}],"terms":["term"]}`,
      1200,
      ai,
    );
    const json = /\{[\s\S]*\}/.exec(text)?.[0];
    try {
      const parsed = JSON.parse(json || "{}");
      return {
        feeds: (Array.isArray(parsed.feeds) ? parsed.feeds : []).filter((f: any) => f && typeof f.url === "string").map((f: any) => ({ name: String(f.name || f.url), url: String(f.url) })),
        terms: (Array.isArray(parsed.terms) ? parsed.terms : []).map(String),
      };
    } catch {
      throw new PlainError("The AI writing service did not answer with a list of sources. Try again.");
    }
  },
  async footageTerms(stories, ai) {
    const text = await askWriterOnce(footageTermsPrompt(stories), 60 * stories.length + 200, 45_000, ai);
    return parseFootageTerms(text, stories.length);
  },
  async pickFootage(req) {
    // The preview pictures are read by the service from their web addresses, each after its number.
    const content: unknown[] = [];
    req.previews.forEach((url, i) => content.push({ type: "text", text: `Picture ${i + 1}:` }, { type: "image", source: { type: "url", url } }));
    content.push({ type: "text", text: pickFootagePrompt(req) });
    return parseFootagePick(await askWriterOnce(content, 200, 45_000, req.ai), req.previews.length);
  },
  async pickMoment(req) {
    const content: unknown[] = [];
    req.frames.forEach((bytes, i) => content.push({ type: "text", text: `Frame ${i + 1}:` }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: Buffer.from(bytes).toString("base64") } }));
    content.push({ type: "text", text: pickMomentPrompt(req) });
    return parseFootagePick(await askWriterOnce(content, 200, 45_000, req.ai), req.frames.length);
  },
  async test(provider = "anthropic") {
    const info = PROVIDERS[provider];
    const key = await store.secret(info.secret);
    if (provider === "anthropic") {
      if (!key) throw new PlainError("No key saved for the AI writing service.");
      await withRetry("AI writing service", () => get("AI writing service", `${info.baseUrl()}/models`, { headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } }));
      return "The AI writing service accepted the key.";
    }
    if (!key) throw new PlainError(`No key saved for ${info.label}.`);
    // Venice lists its models to anyone, so its key is proved by a request only a key can make.
    const path = provider === "venice" ? "/api_keys/rate_limits" : "/models";
    await withRetry(info.label, () => get(info.label, `${info.baseUrl()}${path}`, { headers: { authorization: `Bearer ${key}` } }));
    return `${info.label} accepted the key.`;
  },
};

// HeyGen's current API (developers.heygen.com, v3). A key sent in X-Api-Key is billed to the prepaid
// API balance (the USD wallet on HeyGen's developer platform) of the account the key was made in.
const HG = "https://api.heygen.com";
async function heygenHeaders() {
  const key = await store.secret("heygenKey");
  if (!key) throw new PlainError("No HeyGen key saved. Add it in Settings.", "auth");
  return { "X-Api-Key": key, "Content-Type": "application/json", Accept: "application/json" };
}

const money = (n: unknown, currency?: string) =>
  typeof n === "number" ? (String(currency || "usd").toLowerCase() === "usd" ? `$${n.toFixed(2)}` : `${n} ${currency}`) : "an unknown amount";

/** One plain sentence on which HeyGen balance a key draws from, read from GET /v3/users/me. */
export function describeHeygenBilling(body: any): string {
  const d = body?.data ?? body ?? {};
  const type = String(d.billing_type || "").toLowerCase();
  if (type === "wallet" || (!type && d.wallet)) {
    const w = d.wallet || {};
    const reload = w.auto_reload?.enabled ? ", auto top-up on" : "";
    return `This key draws from a prepaid API balance of ${money(w.remaining_balance, w.currency)}${reload}.`;
  }
  if (type === "subscription" || (!type && d.subscription)) {
    const s = d.subscription || {};
    const left = s.credits?.premium_credits?.remaining;
    return `This key draws from the credits of a HeyGen ${s.plan || "web"} plan${typeof left === "number" ? ` (${left} left)` : ""}, not from a dollar API balance.`;
  }
  if (type === "usage_based" || (!type && d.usage_based)) {
    const u = d.usage_based || {};
    return `This key is billed by usage: ${money(u.spending_current_usd)} spent${typeof u.spending_cap_usd === "number" ? ` of a ${money(u.spending_cap_usd)} cap` : ""}.`;
  }
  return "HeyGen did not say which balance this key draws from.";
}

async function heygenBilling(): Promise<string | undefined> {
  try {
    const res = await fetch(`${HG}/v3/users/me`, { headers: await heygenHeaders(), signal: timeout(15_000) });
    if (!res.ok) return undefined;
    const body = (await res.json()) as any;
    const who = body?.data?.email || body?.data?.username;
    return `${describeHeygenBilling(body)}${who ? ` The key belongs to ${who}.` : ""}`;
  } catch {
    return undefined;
  }
}

/** One HeyGen call. A 402 (payment needed) becomes a message saying which balance the key is billed to. */
async function heygen(path: string, init: RequestInit = {}) {
  // Read the key outside the try: a missing or unreadable key is said plainly, not as "did not answer".
  const keyHeaders = await heygenHeaders();
  let res: Response;
  try {
    res = await fetch(`${HG}${path}`, {
      ...init,
      headers: { ...keyHeaders, ...((init.headers as Record<string, string>) || {}) },
      signal: init.signal ?? timeout(30_000),
    });
  } catch {
    throw new TransientError("HeyGen did not answer");
  }
  if (res.status !== 402) return checkResponse("HeyGen", res);
  let code = "";
  let detail = "";
  try {
    const body = (await res.json()) as any;
    code = body?.error?.code || "";
    detail = body?.error?.message || body?.message || "";
  } catch {}
  const billing = await heygenBilling();
  throw new PlainError(
    `HeyGen refused to make the video for lack of payment (402${code ? `, ${code}` : ""})${detail ? `: "${detail}"` : ""}. ` +
      "Check which HeyGen balance this key is billed to: a key draws only from the account and workspace it was created in, so create the key in the HeyGen developer platform account that holds your API balance and paste it into Settings." +
      (billing ? ` ${billing}` : "") +
      (code === "plan_upgrade_required" ? " HeyGen also says the chosen presenter, voice or engine needs a higher plan; try another presenter or engine in Settings." : "") +
      (code === "usage_limit_reached" ? " A spending limit set on this key or workspace member was reached; a HeyGen workspace admin can raise it." : ""),
    "heygen_payment",
  );
}

/** The language the public voice list is filtered to. */
export const VOICE_LANGUAGE = "English";

const LANGUAGE_NAMES: Record<string, string> = {
  english: "en", spanish: "es", french: "fr", german: "de", italian: "it", portuguese: "pt", dutch: "nl",
  polish: "pl", russian: "ru", japanese: "ja", korean: "ko", chinese: "zh", mandarin: "zh", arabic: "ar",
  hindi: "hi", turkish: "tr", swedish: "sv", norwegian: "no", danish: "da", finnish: "fi", greek: "el",
  czech: "cs", ukrainian: "uk", indonesian: "id", vietnamese: "vi", thai: "th", hebrew: "he", romanian: "ro",
  hungarian: "hu", filipino: "fil", malay: "ms", tamil: "ta", bengali: "bn",
};

/**
 * HeyGen's v3 voice list wants a bare language code such as "en" (2-8 characters).
 * Accepts "en", "en-US", "en_GB", "English" or "English (US)"; returns undefined when the value
 * is empty or not understood, so the list is sent without a language filter rather than refused.
 */
export function heygenLanguageCode(value: string | undefined | null): string | undefined {
  const v = (value || "").trim().toLowerCase();
  if (!v) return undefined;
  const named = LANGUAGE_NAMES[v.replace(/\s*\(.*\)\s*$/, "").trim()];
  if (named) return named;
  const m = /^([a-z]{2,3})(?:[-_][a-z0-9]{2,8})*$/.exec(v);
  return m ? m[1] : undefined;
}

export const NO_CUTOUT =
  "HeyGen cannot cut this presenter out of their own backdrop, so the room and story graphics would be hidden. In Settings pick a photo avatar, or a look trained with background removal, then press Retry.";

/**
 * The multi-scene ("studio") request: one avatar scene per scene of the episode, each with its own
 * look, words and background picture. remove_background cuts the presenter out of their own footage so
 * the picture shows behind them. HeyGen places the presenter itself; the request has no size or position.
 */
export function studioRequest(req: HeygenRequest) {
  return {
    type: "studio",
    title: req.title,
    aspect_ratio: "16:9",
    resolution: "1080p",
    scenes: req.scenes.map((s) => ({
      type: "avatar_video",
      input: {
        type: "avatar",
        avatar_id: s.avatarId,
        script: s.script,
        ...(req.voiceId ? { voice_id: req.voiceId } : {}),
        ...(req.voiceSettings ? { voice_settings: req.voiceSettings } : {}),
        engine: { type: req.engine },
        background: { type: "image", source: { type: "asset_id", asset_id: s.backgroundAssetId } },
        remove_background: true,
      },
    })),
    ...(req.brandGlossaryId ? { brand_glossary_id: req.brandGlossaryId } : {}),
  };
}

/**
 * One presenter-only clip (FR-8): see-through WebM (output_format "webm", which removes the
 * presenter's own backdrop) or the presenter on plain green, for the app to key out.
 */
export function clipRequest(req: ClipRequest) {
  return {
    type: "avatar",
    title: req.title,
    avatar_id: req.avatarId,
    script: req.script,
    ...(req.voiceId ? { voice_id: req.voiceId } : {}),
    ...(req.voiceSettings ? { voice_settings: req.voiceSettings } : {}),
    ...(req.brandGlossaryId ? { brand_glossary_id: req.brandGlossaryId } : {}),
    engine: { type: req.engine },
    aspect_ratio: "16:9",
    resolution: "1080p",
    ...(req.mode === "transparent" ? { output_format: "webm" } : { output_format: "mp4", background: { type: "color", value: "#00B140" }, remove_background: true }),
  };
}

/** A multipart upload to HeyGen's asset store (POST /v3/assets). */
async function heygenUpload(form: FormData) {
  const { "Content-Type": _drop, ...headers } = await heygenHeaders();
  let res: Response;
  try {
    res = await fetch(`${HG}/v3/assets`, { method: "POST", headers, body: form, signal: timeout(60_000) });
  } catch {
    throw new TransientError("HeyGen did not answer");
  }
  return checkResponse("HeyGen", res);
}

const list = (body: any): any[] => (Array.isArray(body?.data) ? body.data : body?.data?.items || body?.data?.avatars || body?.data?.voices || []);

export const realHeygen: HeygenService = {
  async listAvatars() {
    const out: Choice[] = [];
    for (const ownership of ["private", "public"]) {
      const res = await withRetry("HeyGen", () => heygen(`/v3/avatars/looks?ownership=${ownership}&limit=50`));
      for (const a of list(await res.json()))
        out.push({
          id: a.id,
          name: a.name || a.id,
          detail: ownership === "private" ? "yours" : a.gender || "",
          ...(a.preview_image_url ? { preview: a.preview_image_url } : {}),
          ...(a.avatar_type ? { type: String(a.avatar_type) } : {}),
          ...(a.default_voice_id ? { defaultVoiceId: String(a.default_voice_id) } : {}),
          ...(Array.isArray(a.supported_api_engines) ? { engines: a.supported_api_engines.map(String) } : {}),
        });
    }
    return out;
  },
  async listVoices() {
    const out: Choice[] = [];
    const language = heygenLanguageCode(VOICE_LANGUAGE);
    for (const type of ["private", "public"]) {
      const q = new URLSearchParams({ type, limit: "50" });
      if (type === "public" && language) q.set("language", language);
      const res = await withRetry("HeyGen", () => heygen(`/v3/models/audio/voices?${q}`));
      for (const v of list(await res.json())) {
        const sample = v.preview_audio_url || v.preview_audio;
        out.push({
          id: v.voice_id,
          name: v.name || v.voice_id,
          detail: [v.gender, v.locale].filter(Boolean).join(", "),
          ...(typeof sample === "string" && sample ? { sample } : {}),
          ...(v.language || v.locale ? { language: String(v.language || v.locale) } : {}),
        });
      }
    }
    return out;
  },
  async glossaryId() {
    const res = await withRetry("HeyGen", () => heygen("/v3/brand-glossaries?limit=1"));
    const first = list(await res.json())[0];
    return typeof first?.brand_glossary_id === "string" && first.brand_glossary_id ? first.brand_glossary_id : undefined;
  },
  async create(req) {
    const res = await withRetry("HeyGen", () =>
      heygen("/v3/videos", {
        method: "POST",
        headers: { "Idempotency-Key": req.requestKey },
        body: JSON.stringify(studioRequest(req)),
      }).catch((e) => {
        if (e instanceof PlainError && /background removal|matting|native alpha/i.test(e.message)) throw new PlainError(NO_CUTOUT, "heygen_cutout");
        throw e;
      }),
    );
    const body = (await res.json()) as any;
    const id = body?.data?.video_id || body?.data?.id;
    if (!id) throw new PlainError("HeyGen did not return a video number.");
    return id;
  },
  async uploadAsset(bytes, name, mime) {
    const res = await withRetry("HeyGen", () => {
      const form = new FormData();
      form.append("file", new Blob([bytes as BlobPart], { type: mime }), name);
      return heygenUpload(form);
    });
    const body = (await res.json()) as any;
    const id = body?.data?.asset_id || body?.data?.id;
    if (!id) throw new PlainError("HeyGen did not return an id for the uploaded picture.");
    return id;
  },
  async lookPreview(avatarId) {
    if (!avatarId) return undefined;
    const res = await withRetry("HeyGen", () => heygen(`/v3/avatars/looks/${encodeURIComponent(avatarId)}`));
    const d = ((await res.json()) as any)?.data || {};
    return d.preview_image_url || d.image_url || undefined;
  },
  async status(videoId) {
    const res = await withRetry("HeyGen", () => heygen(`/v3/videos/${encodeURIComponent(videoId)}`));
    const d = ((await res.json()) as any)?.data || {};
    const s = d.status === "completed" || d.status === "failed" || d.status === "processing" ? d.status : "pending";
    return {
      status: s,
      url: d.video_url || undefined,
      durationSec: typeof d.duration === "number" ? d.duration : undefined,
      thumbnailUrl: d.thumbnail_url || undefined,
      failure: d.failure_message || d.failure_code || undefined,
    } satisfies HeygenVideo;
  },
  async createClip(req) {
    const res = await withRetry("HeyGen", () =>
      heygen("/v3/videos", {
        method: "POST",
        headers: { "Idempotency-Key": req.requestKey },
        body: JSON.stringify(clipRequest(req)),
      }).catch((e) => {
        if (e instanceof PlainError && /webm|matting|background removal|native alpha/i.test(e.message)) throw new PlainError(`HeyGen cannot film this presenter ${req.mode === "transparent" ? "see-through" : "on green"}: ${e.message}`, "heygen_cutout");
        throw e;
      }),
    );
    const body = (await res.json()) as any;
    const id = body?.data?.video_id || body?.data?.id;
    if (!id) throw new PlainError("HeyGen did not return a video number.");
    return id;
  },
  async download(url, path) {
    const res = await withRetry("HeyGen clip download", () => get("HeyGen clip download", url, { signal: timeout(600_000) }));
    await Bun.write(`${path}.part`, res);
    const { renameSync } = await import("node:fs");
    renameSync(`${path}.part`, path);
  },
  async test() {
    const res = await withRetry("HeyGen", () => heygen("/v3/users/me"));
    return `HeyGen accepted the key. ${describeHeygenBilling(await res.json())}`;
  },
};

const GOOGLE_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
export class YoutubeAuthError extends PlainError {
  constructor() {
    super("YouTube permission has expired or was removed. Press \"Reconnect YouTube\" in Settings; the post will continue after that.", "youtube_auth");
  }
}

async function googleAccessToken() {
  const refresh = await store.secret("youtubeRefreshToken");
  const id = await store.secret("googleClientId");
  const secret = await store.secret("googleClientSecret");
  if (!id || !secret) throw new PlainError("Google sign-in details are missing. Add them in Settings.", "youtube_setup");
  if (!refresh) throw new YoutubeAuthError();
  let res: Response;
  try {
    res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: id, client_secret: secret, refresh_token: refresh, grant_type: "refresh_token" }),
      signal: timeout(30_000),
    });
  } catch {
    throw new TransientError("Google sign-in did not answer");
  }
  if (res.status === 400 || res.status === 401) throw new YoutubeAuthError();
  await checkResponse("Google sign-in", res);
  return ((await res.json()) as any).access_token as string;
}

/** Google takes resumable uploads in pieces of a multiple of 256 KiB; 8 MiB keeps memory low. */
export const UPLOAD_CHUNK = 32 * 256 * 1024;

/**
 * Send the video to YouTube piece by piece as it downloads, so the whole file is never held in
 * memory. After a dropped piece it asks YouTube how much
 * arrived and carries on from there.
 */
async function uploadInChunks(location: string, stream: ReadableStream<Uint8Array> | null, length: number): Promise<any> {
  if (!stream) throw new PlainError("The HeyGen video could not be downloaded.");
  const reader = stream.getReader();
  let buffer = new Uint8Array(0);
  let sent = 0;
  let ended = false;
  const fill = async () => {
    const parts: Uint8Array[] = [buffer];
    let size = buffer.byteLength;
    while (size < UPLOAD_CHUNK && !ended) {
      const { done, value } = await reader.read();
      if (done) ended = true;
      else {
        parts.push(value);
        size += value.byteLength;
      }
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.byteLength;
    }
    buffer = all;
  };
  for (;;) {
    await fill();
    const last = ended && buffer.byteLength <= UPLOAD_CHUNK;
    const piece = last ? buffer : buffer.subarray(0, UPLOAD_CHUNK);
    if (!piece.byteLength && sent === 0) throw new PlainError("The HeyGen video was empty.");
    const total = last ? String(sent + piece.byteLength) : length ? String(length) : "*";
    let accepted = 0;
    const r = await withRetry("YouTube", async () => {
      // After a dropped attempt, ask how much YouTube already has and send only the rest.
      const body = piece.slice(accepted);
      const from = sent + accepted;
      const range = body.byteLength ? `bytes ${from}-${from + body.byteLength - 1}/${total}` : `bytes */${total}`;
      const res = await fetch(location, { method: "PUT", headers: { "content-type": "video/mp4", "content-range": range }, body: body.byteLength ? (body as BodyInit) : null }).catch(async () => {
        const status = await fetch(location, { method: "PUT", headers: { "content-range": `bytes */${total}` } }).catch(() => undefined);
        const got = status?.headers.get("range")?.match(/bytes=0-(\d+)/);
        if (got) accepted = Math.max(0, Number(got[1]) + 1 - sent);
        throw new TransientError("YouTube upload was interrupted");
      });
      if (res.status === 308) return res;
      return checkResponse("YouTube", res);
    });
    if (r.status !== 308) return r.json();
    const got = r.headers.get("range")?.match(/bytes=0-(\d+)/);
    const upTo = got ? Number(got[1]) + 1 : sent + piece.byteLength;
    if (upTo <= sent || (last && !got)) throw new PlainError("YouTube did not finish the upload.");
    buffer = buffer.subarray(upTo - sent);
    sent = upTo;
  }
}

export const realYoutube: YoutubeService = {
  async authUrl(state, redirectUri) {
    const p = new URLSearchParams({
      client_id: await store.secret("googleClientId"),
      redirect_uri: redirectUri,
      response_type: "code",
      scope: GOOGLE_SCOPE,
      access_type: "offline",
      prompt: "consent",
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
  },
  async exchangeCode(code, redirectUri) {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: await store.secret("googleClientId"),
        client_secret: await store.secret("googleClientSecret"),
        code,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    });
    await checkResponse("Google sign-in", res);
    const body = (await res.json()) as any;
    if (!body.refresh_token) throw new PlainError("Google did not grant lasting permission. Remove the app's access in your Google account and connect again.");
    await store.saveSecrets({ youtubeRefreshToken: body.refresh_token });
  },
  async upload(req) {
    const token = await withRetry("Google sign-in", googleAccessToken);
    // A composed video is read from the server's disk; HeyGen's own finished video from its address.
    const file = req.filePath ? Bun.file(req.filePath) : undefined;
    const download = file ? undefined : await withRetry("HeyGen video download", () => get("HeyGen video download", req.videoUrl, { signal: timeout(600_000) }));
    const length = file ? file.size : Number(download!.headers.get("content-length")) || 0;
    // The episode's number goes in the description, so an interrupted upload can be found on the channel (FR-16).
    const description = req.runId ? `${req.description}\n\nEpisode ${req.runId}` : req.description;
    const meta = {
      snippet: { title: req.title.slice(0, 100), description: description.slice(0, 5000), categoryId: "25" },
      status: { privacyStatus: req.privacy, containsSyntheticMedia: true, selfDeclaredMadeForKids: false },
    };
    const start = await withRetry("YouTube", async () => {
      const r = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json; charset=UTF-8",
          "x-upload-content-type": "video/mp4",
          ...(length ? { "x-upload-content-length": String(length) } : {}),
        },
        body: JSON.stringify(meta),
      }).catch(() => {
        throw new TransientError("YouTube did not answer");
      });
      if (r.status === 401) throw new YoutubeAuthError();
      return checkResponse("YouTube", r);
    });
    const location = start.headers.get("location");
    if (!location) throw new PlainError("YouTube did not accept the upload.");
    const body = await uploadInChunks(location, file ? file.stream() : download!.body, length);
    if (!body.id) throw new PlainError("YouTube did not return a video number.");
    return { videoId: body.id };
  },
  async recentUploads() {
    const token = await withRetry("Google sign-in", googleAccessToken);
    const r = await withRetry("YouTube", async () => {
      const res = await fetch("https://www.googleapis.com/youtube/v3/search?part=snippet&forMine=true&type=video&order=date&maxResults=25", { headers: { authorization: `Bearer ${token}` } });
      if (res.status === 401) throw new YoutubeAuthError();
      return checkResponse("YouTube", res);
    });
    const body = (await r.json()) as any;
    return (body.items ?? []).map((i: any) => ({ videoId: String(i.id?.videoId ?? ""), title: String(i.snippet?.title ?? ""), description: String(i.snippet?.description ?? "") }));
  },
  async test() {
    await withRetry("Google sign-in", googleAccessToken);
    return "YouTube permission is working.";
  },
};

/**
 * How email is sent now: through the email server entered in Settings, else through the SMTP_URL
 * the server was started with; undefined when neither is set. The sender is the one from Settings,
 * else MAIL_FROM, else the user name when it is an email address.
 */
export async function mailSetup(): Promise<{ smtp?: SmtpServer; smtpUrl?: string; from: string; via: string } | undefined> {
  const s = await store.settings();
  if (s.smtpHost) {
    const from = s.mailFrom || process.env.MAIL_FROM || (s.smtpUser.includes("@") ? `Daily AI News <${s.smtpUser}>` : config.mailFrom);
    const password = s.smtpUser ? ((await store.secret("smtpPassword")) ?? "") : "";
    return { smtp: { host: s.smtpHost, port: s.smtpPort, security: s.smtpSecurity, user: s.smtpUser, password }, from, via: `${s.smtpHost}, port ${s.smtpPort}` };
  }
  if (config.smtpUrl) return { smtpUrl: config.smtpUrl, from: s.mailFrom || config.mailFrom, via: "the SMTP_URL the server was started with" };
  return undefined;
}

/** A sending problem in plain words, with the email server's own words and nothing that looks like a password. */
function mailProblem(e: unknown, password = ""): string {
  const err = e as { code?: string; responseCode?: number; response?: string; message?: string };
  let detail = String(err?.response || err?.message || e).replace(/\s+/g, " ").slice(0, 240);
  if (password) detail = detail.replaceAll(password, "***");
  if (err?.code === "EAUTH" || err?.responseCode === 535) return `The email server refused the user name or password: ${detail}`;
  if (err?.code === "ETIMEDOUT" || err?.code === "ECONNECTION" || err?.code === "ESOCKET" || err?.code === "EDNS" || err?.code === "ECONNREFUSED" || err?.code === "ENOTFOUND")
    return `The email server could not be reached; check its name, port and security setting (465 goes with SSL/TLS, 587 with STARTTLS): ${detail}`;
  if (err?.code === "ETLS") return `The email server and the security setting do not match (465 goes with SSL/TLS, 587 with STARTTLS): ${detail}`;
  return `The email was not sent: ${detail}`;
}

export const realMail: MailService = {
  async send(to, subject, text) {
    const setup = await mailSetup();
    if (!setup || !to) return;
    try {
      await mailer()({ ...(setup.smtp ? { smtp: setup.smtp } : { smtpUrl: setup.smtpUrl! }), from: setup.from, to, subject, text });
    } catch (e) {
      throw new PlainError(mailProblem(e, setup.smtp?.password));
    }
  },
  async test(to) {
    const setup = await mailSetup();
    if (!setup) throw new PlainError("Email sending is not set up. Fill in the email server in Settings (Email server), save, and test again.");
    if (!to) throw new PlainError("Enter an alert email address first.");
    await realMail.send(to, "Daily AI News: test email", "Alerts from your daily AI news video app will arrive like this.");
    return `A test email was sent to ${to} through ${setup.via}, from ${setup.from}.`;
  },
};

export const realServices: Services = { news: realNews, writer: realWriter, heygen: realHeygen, youtube: realYoutube, mail: realMail, prices: realPrices, footage: realFootage };
