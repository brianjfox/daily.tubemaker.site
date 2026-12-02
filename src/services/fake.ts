// Stand-in services used when FAKE_SERVICES=1, by the tests, and for trying the dashboard for free.
import { clock } from "../config";
import { PlainError, TransientError } from "../retry";
import { store } from "../store";
import type { Source } from "../types";
import type { ClipRequest, FeedItem, HeygenRequest, PriceSeries, Services, WriteRequest } from "./types";
import { pictureFaults } from "../video/pictures";
import { media, mediaFaults } from "../compose/media";
import { YoutubeAuthError } from "./real";
import { svgToPng } from "../video/render";
import { DEFAULT_MAX_SENTENCES, DEFAULT_MIN_SENTENCES } from "../pipeline/compose";
import { countSentences } from "../pipeline/script";

/** A small plain picture standing in for a stock photo. */
let photo: Promise<Uint8Array> | undefined;
const fakePhoto = () =>
  (photo ??= svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400"><rect width="600" height="400" fill="#3b7dd8"/><circle cx="300" cy="200" r="120" fill="#f2c46d"/></svg>`, 600));

export const fakeControl = {
  newsMode: "normal" as "normal" | "empty" | "lots",
  downSources: new Set<string>(),
  heygenTransientFailures: 0,
  heygenNeverFinish: false,
  heygenForceDurationSec: 0 as number,
  heygenPollsToFinish: 2,
  youtubeExpired: false,
  /** Each video request, with the first scene's avatar and all words joined, for quick checks. */
  /** The HeyGen workspace's glossary ("" for none), and whether listing it fails. */
  glossaryId: "glossary-1",
  glossaryFails: false,
  heygenRequests: [] as (HeygenRequest & { avatarId: string; script: string })[],
  heygenUploads: [] as { name: string; bytes: number; mime: string }[],
  /** The ticker the stand-in writer gives the Nvidia story ("" for none). */
  nvidiaTicker: "NVDA",
  pricesDown: false,
  priceRequests: [] as string[],
  youtubeUploads: [] as { videoId: string; title: string; description: string; privacy: string; videoUrl: string; filePath?: string; runId?: string }[],
  /** Each presenter-clip request (one per sign-on, story and sign-off). */
  clipRequests: [] as (ClipRequest & { id: string })[],
  /** Avatars HeyGen cannot film see-through, or on green either. */
  noTransparent: new Set<string>(),
  noGreen: new Set<string>(),
  /** Clips whose HeyGen render fails, by the words they start with. */
  failClipsStartingWith: [] as string[],
  /** An upload that reaches the channel but whose answer is lost (the server stopped mid-post). */
  youtubeLoseAnswer: false,
  /** When set, every stand-in presenter clip is this many seconds long. */
  clipSeconds: 0,
  outbox: [] as { to: string; subject: string; text: string }[],
  /** Stock video and photos: every search made, search terms that find no video or no photo, a library that is down, and the picker's answer. */
  footageSearches: [] as { provider: string; kind: string; term: string }[],
  footageNoVideo: [] as RegExp[],
  footageNoPhoto: [] as RegExp[],
  footageDown: new Set<string>(),
  /** What the stand-in picker answers: "first", "none", or the position to pick. */
  footagePick: "first" as "first" | "none" | number,
  footagePickRequests: [] as { headline: string; kind: string; previews: string[] }[],
  footageTermsFail: false,
  /** Length of every stand-in stock clip, in seconds. */
  footageSeconds: 12,
  /** Stand-in web video: the searches made, how long and which way up each video is, whether any are found or can be downloaded, and which frame the picker chooses. */
  webSearches: [] as { term: string; mode: string }[],
  webSeconds: 40,
  webPortrait: false,
  webNone: false,
  /** A note the stand-in web search gives with its results (a site that refused the server). */
  webNote: "",
  webDownloadFails: false,
  momentPick: 3 as number | "none",
  momentRequests: [] as { headline: string; term: string; frames: number }[],
  /** Every writing request, with the show's prompt, so tests can see what the writer was given. */
  writeRequests: [] as WriteRequest[],
  /** Show names whose next HeyGen request fails, to prove one show's failure does not stop another. */
  heygenFailForTitles: [] as string[],
  /** The stand-in writer adds markdown and separator lines around its words, as a real model may. */
  writerMarkdown: false,
  /** When set, writing requests go here instead (tests put the real client in front of a stand-in web). */
  /** When set, the stand-in feeds give these items instead of the built-in ones (tests set their own news). */
  feedItems: undefined as ((source: Source, now: number) => FeedItem[]) | undefined,
  writeVia: undefined as ((req: WriteRequest) => Promise<string>) | undefined,
  reset() {
    this.feedItems = undefined;
    this.writerMarkdown = false;
    this.writeVia = undefined;
    pictureFaults.cutOff = false;
    this.writeRequests = [];
    this.heygenFailForTitles = [];
    this.newsMode = "normal";
    this.downSources = new Set();
    this.heygenTransientFailures = 0;
    this.heygenNeverFinish = false;
    this.heygenForceDurationSec = 0;
    this.heygenPollsToFinish = 2;
    this.youtubeExpired = false;
    this.heygenRequests = [];
    this.glossaryId = "glossary-1";
    this.glossaryFails = false;
    this.heygenUploads = [];
    this.nvidiaTicker = "NVDA";
    this.pricesDown = false;
    this.priceRequests = [];
    pictureFaults.cards = false;
    this.youtubeUploads = [];
    this.clipRequests = [];
    this.noTransparent = new Set();
    this.noGreen = new Set();
    this.failClipsStartingWith = [];
    this.youtubeLoseAnswer = false;
    this.clipSeconds = 0;
    this.footageSearches = [];
    this.footageNoVideo = [];
    this.footageNoPhoto = [];
    this.footageDown = new Set();
    this.footagePick = "first";
    this.footagePickRequests = [];
    this.footageTermsFail = false;
    this.footageSeconds = 12;
    this.webSearches = [];
    this.webSeconds = 40;
    this.webPortrait = false;
    this.webNone = false;
    this.webNote = "";
    this.webDownloadFails = false;
    this.momentPick = 3;
    this.momentRequests = [];
    mediaFaults.failClips = new Set();
    mediaFaults.failOnce = true;
    mediaFaults.delayMs = 0;
    mediaFaults.log = [];
    this.outbox = [];
  },
};

const POOL = [
  { key: "model", title: "Anthropic releases a new Claude model with longer memory", summary: "The company says the model handles longer documents and is available to developers today.", outlets: ["TechCrunch", "The Verge"], hoursAgo: 3 },
  { key: "chips", title: "Nvidia reports record data center revenue driven by AI demand", summary: "Quarterly data center sales rose again as cloud companies kept buying AI chips.", outlets: ["The Verge", "Ars Technica", "The Guardian"], hoursAgo: 8 },
  { key: "eu", title: "EU publishes guidance on general purpose AI rules", summary: "The guidance explains what model makers must disclose about training data.", outlets: ["The Guardian"], hoursAgo: 12 },
  { key: "robot", title: "Startup raises funding for household robots trained with AI", summary: "The company plans to ship its first robots to testers next year.", outlets: ["TechCrunch"], hoursAgo: 15 },
  { key: "research", title: "Researchers show small AI models can match larger ones on math tasks", summary: "A new paper describes a training method that improves reasoning in small models.", outlets: ["MIT Technology Review", "Wired"], hoursAgo: 20 },
  { key: "old", title: "Last week's AI conference wrap-up", summary: "A look back at the conference.", outlets: ["VentureBeat"], hoursAgo: 30 },
];

// Different outlets word the same story differently.
const reword = (title: string, outlet: string) => (outlet === "The Verge" || outlet === "Ars Technica" || outlet === "Wired" ? `${title} today` : title);

/** Stand-in stories for other subjects, so shows about them have their own news. */
const OTHER_POOL = [
  { key: "launch", title: "Rocket launches a new weather satellite into orbit", summary: "The satellite will watch storms over the Atlantic, the space agency said.", outlets: ["Space News", "Orbit Daily"], hoursAgo: 4 },
  { key: "telescope", title: "Space telescope spots water vapour around a distant planet", summary: "Astronomers say the finding helps them understand how planets form.", outlets: ["Space News"], hoursAgo: 9 },
  { key: "pasta", title: "Chefs share a quicker way to make fresh pasta at home", summary: "The method needs only flour, eggs and ten minutes of kneading.", outlets: ["Food Daily"], hoursAgo: 5 },
  { key: "bread", title: "Bakers report sourdough is back in fashion this winter", summary: "Sales of sourdough starters rose, according to the bakers' group.", outlets: ["Food Daily"], hoursAgo: 11 },
  { key: "station", title: "Astronauts finish a six hour spacewalk outside the station", summary: "The crew replaced a power unit, mission control said.", outlets: ["Space News"], hoursAgo: 14 },
  { key: "moon", title: "Lunar lander team picks a landing site near the south pole", summary: "The site was chosen for its sunlight and flat ground, the team said.", outlets: ["Space News"], hoursAgo: 18 },
  { key: "market", title: "Farmers markets add winter hours as shoppers return", summary: "Organisers say more stalls now sell bread, cheese and vegetables all year.", outlets: ["Food Daily"], hoursAgo: 16 },
  { key: "spice", title: "Cooks rediscover smoked paprika in winter stews", summary: "Recipe sites say searches for paprika stews doubled this month.", outlets: ["Food Daily"], hoursAgo: 19 },
];

/** Addresses the stand-in suggests for each subject; "broken" ones cannot be read. */
const FAKE_SUGGESTIONS: { match: RegExp; feeds: { name: string; url: string }[]; terms: string[] }[] = [
  {
    match: /space|rocket|astronom|planet/i,
    feeds: [
      { name: "Space News", url: "https://spacenews.example.com/feed/" },
      { name: "Orbit Daily", url: "https://orbit.example.com/rss" },
      { name: "Broken Space Feed", url: "https://broken.example.com/space.xml" },
    ],
    terms: ["space launch", "NASA"],
  },
  {
    match: /cook|food|recipe|chef|bak/i,
    feeds: [
      { name: "Food Daily", url: "https://food.example.com/feed" },
      { name: "Broken Food Feed", url: "https://broken.example.com/food.xml" },
    ],
    terms: ["recipes", "cooking"],
  },
];

function fakeItems(source: Source): FeedItem[] {
  if (fakeControl.downSources.has(source.name) || /broken/.test(source.url)) throw new TransientError(`${source.name} is down`);
  if (fakeControl.newsMode === "empty") return [];
  const now = clock.now().getTime();
  if (fakeControl.feedItems) return fakeControl.feedItems(source, now);
  const items: FeedItem[] = [];
  for (const s of [...POOL, ...OTHER_POOL]) {
    if (!s.outlets.includes(source.name)) continue;
    items.push({
      outlet: source.name,
      title: reword(s.title, source.name),
      summary: s.summary,
      url: `https://example.com/${encodeURIComponent(source.name)}/${s.key}`,
      publishedAt: new Date(now - s.hoursAgo * 3600_000).toISOString(),
    });
  }
  if (fakeControl.newsMode === "lots") {
    for (let i = 0; i < 25; i++)
      items.push({
        outlet: source.name,
        title: `${source.name} exclusive number ${i}: company ${i} announces AI product line ${i}`,
        summary: `Company ${i} said its new AI product will reach customers this quarter, according to ${source.name}.`,
        url: `https://example.com/${encodeURIComponent(source.name)}/lots-${i}`,
        publishedAt: new Date(now - (i % 20) * 3600_000).toISOString(),
      });
  }
  return items;
}

const sentence = (words: number, filler: string) => Array.from({ length: words }, (_, i) => filler.split(" ")[i % filler.split(" ").length]).join(" ");

/** A story's words with filler added: about `words` more words, the whole in `min` to `max` sentences. */
function fillOut(base: string, words: number, min: number, max: number): string {
  const filler = "in other words this story is worth following as the details become clearer";
  const have = countSentences(base);
  const k = Math.min(Math.max(0, max - have), Math.max(min - have, words > 0 ? Math.ceil(words / 22) : 0));
  if (k <= 0) return words > 0 ? `${base.trim().replace(/[.!?]+$/, "")}, and ${sentence(words, filler)}.` : base;
  const total = Math.max(words, k * 3);
  const out: string[] = [];
  for (let i = 0; i < k; i++) {
    const n = Math.floor(total / k) + (i < total % k ? 1 : 0);
    const text = sentence(n, filler);
    out.push(`${text.charAt(0).toUpperCase()}${text.slice(1)}.`);
  }
  return `${base.trim()} ${out.join(" ")}`;
}

const FAKE_PRICES: Record<string, number> = { NVDA: 140, MSFT: 420, GOOGL: 170, AAPL: 225 };

const videos = new Map<string, { polls: number; words: number }>();

// A stand-in video's id carries its length, so a copy of the app that did not make it can still
// finish it (after a restart, for example).
function videoFromId(id: string) {
  const words = Number(id.match(/^fake-video-[\w]+-(\d+)$/)?.[1]);
  return words ? { polls: fakeControl.heygenPollsToFinish, words } : undefined;
}

async function heygenKeyCheck() {
  const key = await store.secret("heygenKey");
  if (!key) throw new PlainError("No HeyGen key saved. Add it in Settings.", "auth");
  if (key.startsWith("wrong")) throw new PlainError("HeyGen refused the key. Check the HeyGen key in Settings.", "auth");
}

export const fakeServices: Services = {
  news: {
    async fetchSource(source) {
      return fakeItems(source);
    },
    async fetchKeyed() {
      return [];
    },
  },
  writer: {
    async suggestSources(prompt) {
      const hit = FAKE_SUGGESTIONS.find((s) => s.match.test(prompt));
      return hit ? { feeds: hit.feeds, terms: hit.terms } : { feeds: [{ name: "TechCrunch", url: "https://techcrunch.com/feed/" }], terms: [] };
    },
    async write(req) {
      fakeControl.writeRequests.push(req);
      if (fakeControl.writeVia) return fakeControl.writeVia(req);
      const spoken = req.stories.map((s) => `${s.title}, as reported by ${s.sources.map((x) => x.outlet).join(" and ")}. ${s.summary}`);
      const have = spoken.join(" ").split(/\s+/).length;
      // Filled up to the asked length, in as many sentences as the show allows for a story.
      const each = have < req.targetWords ? Math.ceil((req.targetWords - have) / spoken.length) : 0;
      for (let i = 0; i < spoken.length; i++) spoken[i] = fillOut(spoken[i]!, each, req.minSentences ?? DEFAULT_MIN_SENTENCES, req.maxSentences ?? DEFAULT_MAX_SENTENCES);
      const over = spoken.join(" ").split(/\s+/).length - req.maxWords;
      if (over > 0) {
        const cut = Math.ceil(over / spoken.length) + 2;
        for (let i = 0; i < spoken.length; i++) spoken[i] = spoken[i]!.split(/\s+/).slice(0, -cut).join(" ") + ".";
      }
      return req.stories
        .map((s, i) => {
          const ticker = /Nvidia/.test(s.title) && fakeControl.nvidiaTicker ? fakeControl.nvidiaTicker : "NONE";
          if (fakeControl.writerMarkdown)
            return `HEADLINE: ${s.title.slice(0, 60)}\nTICKER: ${ticker}\n## Story ${i + 1}\n***\n**Big news** --- ${spoken[i]}\n- _see_ [the source](https://example.com) and \`more\`\n___`;
          return `HEADLINE: ${s.title.slice(0, 60)}\nTICKER: ${ticker}\n${spoken[i]}`;
        })
        .join("\n---\n");
    },
    async footageTerms(stories) {
      if (fakeControl.footageTermsFail) throw new PlainError("The AI writing service had a problem (500).");
      return stories.map((s) => s.headline.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 3).slice(0, 2).join(" "));
    },
    async pickFootage(req) {
      fakeControl.footagePickRequests.push({ headline: req.headline, kind: req.kind, previews: req.previews });
      if (fakeControl.footagePick === "none") return undefined;
      return fakeControl.footagePick === "first" ? 0 : Math.min(fakeControl.footagePick, req.previews.length - 1);
    },
    async pickMoment(req) {
      fakeControl.momentRequests.push({ headline: req.headline, term: req.term, frames: req.frames.length });
      return fakeControl.momentPick === "none" ? undefined : Math.min(fakeControl.momentPick, req.frames.length - 1);
    },
    async test() {
      return "Stand-in writing service is working.";
    },
  },
  heygen: {
    async listAvatars() {
      await heygenKeyCheck();
      return [
        { id: "avatar-anna", name: "Anna, news desk", detail: "female", type: "photo_avatar", defaultVoiceId: "voice-clear", preview: "https://example.com/anna.jpg" },
        { id: "avatar-james", name: "James, studio", detail: "male", type: "studio_avatar", defaultVoiceId: "voice-warm", preview: "https://example.com/james.jpg" },
      ];
    },
    async listVoices() {
      await heygenKeyCheck();
      return [
        { id: "voice-clear", name: "Clear broadcaster", detail: "female, en-US", sample: "https://example.com/clear.mp3", language: "en-US" },
        { id: "voice-warm", name: "Warm presenter", detail: "male, en-GB", sample: "https://example.com/warm.mp3", language: "en-GB" },
      ];
    },
    async create(req) {
      if (fakeControl.heygenTransientFailures > 0) {
        fakeControl.heygenTransientFailures--;
        throw new TransientError("HeyGen answered 503");
      }
      await heygenKeyCheck();
      const failFor = fakeControl.heygenFailForTitles.find((t) => req.title.includes(t));
      if (failFor) throw new PlainError(`HeyGen could not make the video for ${failFor} (stand-in failure).`, "render_failed");
      const script = req.scenes.map((s) => s.script).join(" ");
      fakeControl.heygenRequests.push({ ...req, avatarId: req.scenes[0]?.avatarId ?? "", script });
      const words = script.split(/\s+/).length;
      const id = `fake-video-${crypto.randomUUID().slice(0, 8)}-${words}`;
      videos.set(id, { polls: 0, words });
      return id;
    },
    async glossaryId() {
      if (fakeControl.glossaryFails) throw new PlainError("HeyGen had a problem (500).");
      return fakeControl.glossaryId || undefined;
    },
    async status(videoId) {
      await heygenKeyCheck();
      const v = videos.get(videoId) ?? videoFromId(videoId);
      if (!v) return { status: "failed", failure: "unknown video" };
      if (/^fake-clip-\w+-[tg]f-/.test(videoId)) return { status: "failed", failure: "the stand-in clip failed" };
      v.polls++;
      if (fakeControl.heygenNeverFinish || v.polls < fakeControl.heygenPollsToFinish) return { status: "processing" };
      const wpm = (await store.settings()).wordsPerMinute;
      return {
        status: "completed",
        url: `fake:${videoId}`,
        durationSec: fakeControl.heygenForceDurationSec || Math.round((v.words / wpm) * 60),
      };
    },
    async test() {
      await heygenKeyCheck();
      return "HeyGen (stand-in) accepted the key.";
    },
    async uploadAsset(bytes, name, mime) {
      await heygenKeyCheck();
      fakeControl.heygenUploads.push({ name, bytes: bytes.byteLength, mime });
      return `fake-asset-${fakeControl.heygenUploads.length}`;
    },
    async lookPreview() {
      return undefined;
    },
    async createClip(req) {
      if (fakeControl.heygenTransientFailures > 0) {
        fakeControl.heygenTransientFailures--;
        throw new TransientError("HeyGen answered 503");
      }
      await heygenKeyCheck();
      if (req.mode === "transparent" && fakeControl.noTransparent.has(req.avatarId))
        throw new PlainError("HeyGen cannot film this presenter see-through: This video avatar does not support webm output. The avatar must be trained with matting enabled.", "heygen_cutout");
      if (req.mode === "green" && fakeControl.noGreen.has(req.avatarId)) throw new PlainError("HeyGen cannot film this presenter on green: background removal needs matting.", "heygen_cutout");
      const words = req.script.split(/\s+/).filter(Boolean).length;
      const fail = fakeControl.failClipsStartingWith.some((w) => req.script.startsWith(w)) ? "f" : "o";
      const id = `fake-clip-${crypto.randomUUID().slice(0, 8)}-${req.mode === "transparent" ? "t" : "g"}${fail}-${words}`;
      fakeControl.clipRequests.push({ ...req, id });
      videos.set(id, { polls: 0, words });
      return id;
    },
    async download(url, path) {
      const m = /^fake:fake-clip-\w+-([tg])[fo]-(\d+)$/.exec(url);
      if (!m) throw new PlainError("The stand-in clip could not be downloaded.");
      const wpm = (await store.settings()).wordsPerMinute;
      const seconds = fakeControl.clipSeconds || (Number(m[2]) / wpm) * 60;
      await media().standInPresenter(path, Math.max(1, seconds), m[1] === "t" ? "transparent" : "green");
    },
  },
  youtube: {
    async authUrl(state, redirectUri) {
      return `${redirectUri}?code=fake-code&state=${encodeURIComponent(state)}`;
    },
    async exchangeCode() {
      await store.saveSecrets({ youtubeRefreshToken: "fake-refresh-token" });
      fakeControl.youtubeExpired = false;
    },
    async upload(req) {
      if (fakeControl.youtubeExpired || !(await store.secret("youtubeRefreshToken"))) throw new YoutubeAuthError();
      const videoId = `fake-yt-${fakeControl.youtubeUploads.length + 1}`;
      fakeControl.youtubeUploads.push({ videoId, ...req });
      if (fakeControl.youtubeLoseAnswer) {
        fakeControl.youtubeLoseAnswer = false;
        throw new TransientError("the connection dropped before YouTube answered");
      }
      return { videoId };
    },
    async recentUploads() {
      if (fakeControl.youtubeExpired || !(await store.secret("youtubeRefreshToken"))) throw new YoutubeAuthError();
      return fakeControl.youtubeUploads.map((u) => ({ videoId: u.videoId, title: u.title, description: u.runId ? `${u.description}\n\nEpisode ${u.runId}` : u.description }));
    },
    async test() {
      if (fakeControl.youtubeExpired || !(await store.secret("youtubeRefreshToken"))) throw new YoutubeAuthError();
      return "YouTube (stand-in) permission is working.";
    },
  },
  prices: {
    async daily(ticker) {
      fakeControl.priceRequests.push(ticker);
      if (fakeControl.pricesDown) throw new PlainError("The stock-price service could not be reached after several tries.", "unreachable");
      const base = FAKE_PRICES[ticker.toUpperCase()];
      if (!base) return undefined;
      const start = clock.now().getTime() - 90 * 86400_000;
      const closes: PriceSeries["closes"] = [];
      for (let i = 0; i < 63; i++)
        closes.push({ date: new Date(start + i * 1.43 * 86400_000).toISOString().slice(0, 10), close: Math.round((base + i * 0.6 + Math.sin(i / 4) * 5) * 100) / 100 });
      return { ticker: ticker.toUpperCase(), closes };
    },
    async test() {
      if (fakeControl.pricesDown) throw new PlainError("The stock-price service could not be reached after several tries.");
      if (!(await store.secret("priceApiKey"))) throw new PlainError("No stock-price key saved. Add the free Alpha Vantage key in Settings.");
      return "The stock-price service (stand-in) accepted the key.";
    },
  },
  footage: {
    async providers() {
      const out: ("pexels" | "pixabay")[] = [];
      if (await store.secret("pexelsKey")) out.push("pexels");
      if (await store.secret("pixabayKey")) out.push("pixabay");
      return out;
    },
    async search(provider, kind, term) {
      fakeControl.footageSearches.push({ provider, kind, term });
      if (fakeControl.footageDown.has(provider)) throw new PlainError(`${provider === "pexels" ? "Pexels" : "Pixabay"} could not be reached after several tries.`, "unreachable");
      // Pexels stands in for the library with gaps: the "no video" and "no photo" switches apply to it; Pixabay then has something.
      const none = (kind === "video" ? fakeControl.footageNoVideo : fakeControl.footageNoPhoto).some((r) => r.test(`${provider}:${term}`));
      if (none) return [];
      const slug = encodeURIComponent(term.replace(/\s+/g, "-"));
      return [1, 2, 3].map((n) => ({
        provider,
        id: `${provider}-${kind}-${slug}-${n}`,
        kind,
        url: `https://${provider}.example/${kind}/${slug}-${n}.${kind === "video" ? "mp4" : "png"}`,
        preview: `https://${provider}.example/preview/${slug}-${n}.jpg`,
        pageUrl: `https://${provider}.example/${kind}/${slug}-${n}`,
        credit: `${provider === "pexels" ? "Pat" : "Robin"} Maker ${n}`,
        ...(kind === "video" ? { seconds: fakeControl.footageSeconds, width: 1920, height: 1080 } : { width: 1200, height: 800 }),
      }));
    },
    async download(_url, path) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(path, JSON.stringify({ fake: "footage", durationSec: fakeControl.footageSeconds, width: 1920, height: 1080 }));
    },
    async fetchPhoto() {
      return fakePhoto();
    },
    async webReady() {
      return (await store.secret("veniceKey")) ? "" : "The web is not searched for video: no Venice key is saved. Add it in Settings.";
    },
    async webSearch(term, mode) {
      fakeControl.webSearches.push({ term, mode });
      const notes = fakeControl.webNote ? [fakeControl.webNote] : [];
      if (fakeControl.webNone) return { list: [], notes };
      const slug = encodeURIComponent(term.replace(/\s+/g, "-"));
      const site = mode === "reuse" ? "commons.example" : "shorts.example";
      const list = [1, 2, 3].map((n) => ({
        provider: "web" as const,
        id: `web-${slug}-${n}`,
        kind: "video" as const,
        url: `https://${site}/watch/${slug}-${n}`,
        pageUrl: `https://${site}/watch/${slug}-${n}`,
        preview: `https://${site}/thumb/${slug}-${n}.jpg`,
        credit: `Web Maker ${n}`,
        title: `${term} clip ${n}`,
        site,
        ...(mode === "reuse" ? { license: "Creative Commons Attribution license (reuse allowed)" } : {}),
        seconds: fakeControl.webSeconds,
        ...(fakeControl.webPortrait ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 }),
      }));
      return { list, notes };
    },
    async webDownload(_url, path) {
      if (fakeControl.webDownloadFails) throw new PlainError("The web video could not be downloaded: the site refused the download from this server (it asks for a sign-in or limits requests).");
      const { writeFileSync } = await import("node:fs");
      writeFileSync(path, JSON.stringify({ fake: "web", durationSec: fakeControl.webSeconds, ...(fakeControl.webPortrait ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 }) }));
    },
    async test(provider) {
      if (!(await store.secret(provider === "pexels" ? "pexelsKey" : "pixabayKey"))) throw new PlainError(`No ${provider === "pexels" ? "Pexels" : "Pixabay"} key saved. Add the free key in Settings.`);
      return `${provider === "pexels" ? "Pexels" : "Pixabay"} (stand-in) accepted the key.`;
    },
  },
  mail: {
    async send(to, subject, text) {
      if (to) fakeControl.outbox.push({ to, subject, text });
    },
    async test(to) {
      if (!to) throw new PlainError("Enter an alert email address first.");
      fakeControl.outbox.push({ to, subject: "test", text: "test" });
      return `A test email (stand-in) was recorded for ${to}.`;
    },
  },
};
