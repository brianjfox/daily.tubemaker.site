import type { AiChoice, AiProvider } from "../show-types";
import type { Source, Story } from "../types";

export type FeedItem = { outlet: string; title: string; summary: string; url: string; publishedAt: string };

export interface NewsService {
  /** A feed's items. A feed read successfully a short while ago is answered from memory; fresh reads it again regardless. */
  fetchSource(source: Source, opts?: { fresh?: boolean }): Promise<FeedItem[]>;
  /** Extra items from a keyed news service, limited to the given outlets' sites. */
  fetchKeyed(sources: Source[], since: Date, terms?: string[]): Promise<FeedItem[]>;
}

export type WriteRequest = {
  /** The show's subject prompt; the app's fixed rules are added after it (src/pipeline/compose.ts). */
  prompt: string;
  /** The show's whole template with {placeholders}; "" or missing means the built-in default. */
  template?: string;
  stories: Story[];
  date: string;
  minWords: number;
  maxWords: number;
  targetWords: number;
  /** How many sentences each story may have (the show's setting; 3 to 6 when not given). */
  minSentences?: number;
  maxSentences?: number;
  /** Who the show is written for, how much humor it has and the owner's notes on it (the show's Audience and Humor tabs). */
  audience?: string;
  humor?: "" | "none" | "light" | "moderate" | "strong";
  humorNotes?: string;
  /** The owner's fixed opening and closing, spoken around the script; the writer must not add its own. */
  signOn: string;
  signOff: string;
  feedback?: string;
  /** The AI service and model the show picked for writing; Anthropic and its default model when not given. */
  ai?: AiChoice;
};
export interface WriterService {
  write(req: WriteRequest): Promise<string>;
  /** Feeds and search terms for a subject, as suggestions the owner checks (FR-47). */
  suggestSources?(prompt: string, ai?: AiChoice): Promise<SourceSuggestion>;
  /** One short stock-library search phrase per story, in the stories' order: what could be filmed, not the news itself. */
  footageTerms?(stories: { headline: string; text: string }[], ai?: AiChoice): Promise<string[]>;
  /**
   * Looks at the candidates' preview pictures and picks the one that fits the story best, preferring
   * pictures with no words, captions, logos or watermarks on them. Returns its position, or undefined
   * when none fits.
   */
  pickFootage?(req: { headline: string; text: string; kind: "video" | "photo"; previews: string[]; ai?: AiChoice }): Promise<number | undefined>;
  /**
   * Looks at frames taken at even steps through one video (JPEGs, in order) and picks the one that
   * shows the story's subject best, so that part of the video is the part shown. Returns its
   * position, or undefined when none stands out.
   */
  pickMoment?(req: { headline: string; text: string; term: string; frames: Uint8Array[]; ai?: AiChoice }): Promise<number | undefined>;
  /** Whether the saved key of a service is accepted (Anthropic when none is named). */
  test(provider?: AiProvider): Promise<string>;
}

export type SourceSuggestion = { feeds: { name: string; url: string }[]; terms: string[] };

/** An avatar look or a voice. Looks carry their type, paired voice and engines; voices a sample. */
export type Choice = { id: string; name: string; detail?: string; preview?: string; type?: string; defaultVoiceId?: string; engines?: string[]; sample?: string; language?: string };
export type HeygenVideo = {
  status: "pending" | "processing" | "completed" | "failed";
  url?: string;
  durationSec?: number;
  thumbnailUrl?: string;
  failure?: string;
};
export interface HeygenService {
  listAvatars(): Promise<Choice[]>;
  listVoices(): Promise<Choice[]>;
  /** One multi-scene video: each scene its own presenter look, words and background picture. */
  create(req: HeygenRequest): Promise<string>;
  /** The id of the workspace's one pronunciation glossary, or undefined when it has none. */
  glossaryId?(): Promise<string | undefined>;
  /** Upload a picture once; HeyGen keeps it and returns its id. */
  uploadAsset(bytes: Uint8Array, name: string, mime: string): Promise<string>;
  /** The preview picture of an avatar look, for Check framing. */
  lookPreview(avatarId: string): Promise<string | undefined>;
  status(videoId: string): Promise<HeygenVideo>;
  /** One presenter-only clip: see-through (WebM) or on plain green, for the app to place over the room. */
  createClip(req: ClipRequest): Promise<string>;
  /** Save a finished clip to disk. */
  download(url: string, path: string): Promise<void>;
  test(): Promise<string>;
}

/** How the script is spoken: HeyGen's voice_settings as the show set them, and the workspace glossary when the show uses it. */
export type Delivery = { voiceSettings?: Record<string, unknown>; brandGlossaryId?: string };
export type ClipRequest = { avatarId: string; voiceId: string; engine: string; script: string; title: string; requestKey: string; mode: "transparent" | "green" } & Delivery;

export type HeygenScene = { avatarId: string; script: string; backgroundAssetId: string };
export type HeygenRequest = { voiceId: string; title: string; engine: string; requestKey: string; scenes: HeygenScene[] } & Delivery;

export type PriceSeries = { ticker: string; closes: { date: string; close: number }[] };
export interface PriceService {
  /** Recent daily closing prices, or undefined when the service does not know the ticker. */
  daily(ticker: string): Promise<PriceSeries | undefined>;
  test(): Promise<string>;
}

export type FootageProvider = "pexels" | "pixabay";
/** Where a clip or photo comes from: a stock library, or a page found by searching the web (src/services/webclips.ts). */
export type FootageSource = FootageProvider | "web";
/** Which sites web video may be taken from: only those whose video may be reused, or any. */
export type WebClipMode = "reuse" | "any";
/** A stock video or photo a search found. */
export type FootageCandidate = {
  provider: FootageSource;
  id: string;
  kind: "video" | "photo";
  /** The file to download: an MP4, or a JPG or PNG. */
  url: string;
  /** A small preview picture, when the library gives one. */
  preview?: string;
  /** Its page at the library, and who made it. */
  pageUrl: string;
  credit: string;
  seconds?: number;
  width?: number;
  height?: number;
  /** A web video: its title, the site it is on, and the licence its page states, if any. Its url is the page, not a file. */
  title?: string;
  site?: string;
  license?: string;
};
export interface FootageService {
  /** The libraries a key is saved for, in the order they are searched. */
  providers(): Promise<FootageProvider[]>;
  search(provider: FootageProvider, kind: "video" | "photo", term: string): Promise<FootageCandidate[]>;
  /** Save a video to disk; refuses files over the size limit. */
  download(url: string, path: string): Promise<void>;
  /** A photo's bytes. */
  fetchPhoto(url: string): Promise<Uint8Array>;
  /** Whether the web can be searched for video now: "" when it can, or why not. */
  webReady?(): Promise<string>;
  /** Videos on web pages found for a search phrase, and anything worth telling the owner (a site that refused this server). */
  webSearch?(term: string, mode: WebClipMode): Promise<{ list: FootageCandidate[]; notes: string[] }>;
  /** Save a web page's video to disk. */
  webDownload?(pageUrl: string, path: string): Promise<void>;
  test(provider: FootageProvider): Promise<string>;
}

export interface YoutubeService {
  authUrl(state: string, redirectUri: string): Promise<string>;
  exchangeCode(code: string, redirectUri: string): Promise<void>;
  /** Upload from a web address (HeyGen's own finished video) or from a file on disk (a composed video). */
  upload(req: { videoUrl: string; filePath?: string; title: string; description: string; privacy: string; runId?: string }): Promise<{ videoId: string }>;
  /** The channel's recent uploads, to check whether an interrupted upload arrived after all (FR-16). */
  recentUploads?(): Promise<{ videoId: string; title: string; description: string }[]>;
  test(): Promise<string>;
}

export interface MailService {
  send(to: string, subject: string, text: string): Promise<void>;
  test(to: string): Promise<string>;
}

export type Services = {
  news: NewsService;
  writer: WriterService;
  heygen: HeygenService;
  youtube: YoutubeService;
  mail: MailService;
  prices: PriceService;
  footage: FootageService;
};
