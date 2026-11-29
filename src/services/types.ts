import type { Source, Story } from "../types";

export type FeedItem = { outlet: string; title: string; summary: string; url: string; publishedAt: string };

export interface NewsService {
  fetchSource(source: Source): Promise<FeedItem[]>;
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
  /** The owner's fixed opening and closing, spoken around the script; the writer must not add its own. */
  signOn: string;
  signOff: string;
  feedback?: string;
};
export interface WriterService {
  write(req: WriteRequest): Promise<string>;
  /** Feeds and search terms for a subject, as suggestions the owner checks (FR-47). */
  suggestSources?(prompt: string): Promise<SourceSuggestion>;
  test(): Promise<string>;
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

export type ClipRequest = { avatarId: string; voiceId: string; engine: string; script: string; title: string; requestKey: string; mode: "transparent" | "green" };

export type HeygenScene = { avatarId: string; script: string; backgroundAssetId: string };
export type HeygenRequest = { voiceId: string; title: string; engine: string; requestKey: string; scenes: HeygenScene[] };

export type PriceSeries = { ticker: string; closes: { date: string; close: number }[] };
export interface PriceService {
  /** Recent daily closing prices, or undefined when the service does not know the ticker. */
  daily(ticker: string): Promise<PriceSeries | undefined>;
  test(): Promise<string>;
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
};
