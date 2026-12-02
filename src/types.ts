import { z } from "zod";
import type { ShowSnapshot } from "./show-types";

/** The show every install starts with; episodes from before shows existed belong to it. */
export const DEFAULT_SHOW_ID = "ai-daily";
export const DEFAULT_SHOW_NAME = "AI Daily";

export const SourceSchema = z.object({
  name: z.string().trim().min(1),
  url: z.string().trim().url(),
  enabled: z.boolean().default(true),
});
export type Source = z.infer<typeof SourceSchema>;

export const DEFAULT_SOURCES: Source[] = [
  { name: "TechCrunch", url: "https://techcrunch.com/category/artificial-intelligence/feed/", enabled: true },
  { name: "The Verge", url: "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml", enabled: true },
  { name: "VentureBeat", url: "https://feeds.feedburner.com/venturebeat/SZYF", enabled: true },
  { name: "MIT Technology Review", url: "https://www.technologyreview.com/topic/artificial-intelligence/feed", enabled: true },
  { name: "Wired", url: "https://www.wired.com/feed/tag/ai/latest/rss", enabled: true },
  { name: "The Guardian", url: "https://www.theguardian.com/technology/artificialintelligenceai/rss", enabled: true },
  { name: "Ars Technica", url: "https://feeds.arstechnica.com/arstechnica/technology-lab", enabled: true },
];

/**
 * Feed addresses that stopped working, and what replaces them. The Guardian's AI page moved
 * (the old address answers 404); venturebeat.com refuses non-browser readers (429), while its
 * FeedBurner copy serves the same feed. Saved source lists are corrected when read.
 */
const VB = "https://feeds.feedburner.com/venturebeat/SZYF";
const MOVED_FEEDS: Record<string, string> = {
  "https://www.theguardian.com/technology/artificialintelligence/rss": "https://www.theguardian.com/technology/artificialintelligenceai/rss",
  "https://venturebeat.com/category/ai/feed/": VB,
  "https://venturebeat.com/category/ai/feed": VB,
  "https://venturebeat.com/feed/": VB,
  "https://venturebeat.com/feed": VB,
};
export const fixMovedFeeds = (sources: Source[]): Source[] => sources.map((s) => (MOVED_FEEDS[s.url] ? { ...s, url: MOVED_FEEDS[s.url] } : s));

export const DEFAULT_SIGN_ON = "Hello, and welcome to AI Daily.  I'm your host, Brian Fox.";
export const DEFAULT_SIGN_OFF = "Thanks for watching AI Daily, and I look forward to seeing you tomorrow";
export const MESSAGE_MAX = 300;

/** A sign-on or sign-off message: spoken exactly as written, so it is kept as typed. */
const Message = (what: string) =>
  z
    .string()
    .trim()
    .max(MESSAGE_MAX, `${what} can be at most ${MESSAGE_MAX} characters`)
    .refine((v) => v.trim().length > 0, `${what} cannot be empty`);

/** The room behind the presenter: the built-in one, or the owner's own copy of an upload or a web link. */
export const BackgroundSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("default") }),
  z.object({
    kind: z.enum(["upload", "link"]),
    imageId: z.string(),
    /** Size of the 16:9 part of the original that was kept; it sets how far the camera may zoom. */
    sourceWidth: z.number(),
    sourceHeight: z.number(),
    url: z.string().optional(),
    name: z.string().optional(),
    savedAt: z.string(),
  }),
]);
export type Background = z.infer<typeof BackgroundSchema>;

export const SettingsSchema = z.object({
  runTime: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("07:00"),
  timeZone: z.string().trim().default("UTC"),
  avatarId: z.string().trim().default(""),
  voiceId: z.string().trim().default(""),
  engine: z.enum(["avatar_iii", "avatar_iv", "avatar_v", "heygen-avatar-6", "heygen-avatar-6-turbo"]).default("avatar_iv"),
  privacy: z.enum(["public", "unlisted", "private"]).default("public"),
  preview: z.boolean().default(false),
  wordsPerMinute: z.number().min(80).max(250).default(150),
  timeoutMinutes: z.number().min(1).max(24 * 60).default(120),
  monthlyVideoLimit: z.number().min(0).default(0), // 0 = no limit
  costPerMinute: z.number().min(0).default(2.31),
  alertEmail: z.string().trim().default(""),
  /**
   * A proxy for web video (Settings, Video proxy): sites that turn this server away, as YouTube
   * does, are asked again through it. Empty means none.
   */
  videoProxy: z.string().trim().max(300).regex(/^((https?|socks4a?|socks5h?):\/\/[^\s/]+\/?)?$/i, "must be an address such as socks5h://127.0.0.1:1055 or http://name:password@host:8080").default(""),
  sources: z.array(SourceSchema).default(DEFAULT_SOURCES).transform(fixMovedFeeds),
  signOn: Message("The sign-on message").default(DEFAULT_SIGN_ON),
  signOff: Message("The sign-off message").default(DEFAULT_SIGN_OFF),
  /** Optional second look of the same presenter, turned at an angle, used while a story is told. */
  angledAvatarId: z.string().trim().default(""),
  background: BackgroundSchema.default({ kind: "default" }),
  /** Size of the finished video (NFR-14): 1080p unless the render-time test says it is too slow. */
  videoSize: z.enum(["1080p", "720p"]).default("1080p"),
  /** Clean-up (FR-66): working clips go this many days after posting, finished videos after keepFinalDays. */
  /**
   * The email server alert emails are sent through (Settings, Email server). An empty server name
   * means the SMTP_URL the server was started with, if any. The password is kept with the other keys.
   */
  smtpHost: z.string().trim().max(255).regex(/^[^\s/@:]*$/, "The email server is a name such as smtp.example.com, without smtp:// or a port").default(""),
  smtpPort: z.number().int().min(1, "The email server's port must be from 1 to 65535").max(65535, "The email server's port must be from 1 to 65535").default(587),
  /** starttls: plain at first, then encrypted (port 587); tls: encrypted from the start (port 465); none: never encrypted. */
  smtpSecurity: z.enum(["starttls", "tls", "none"]).default("starttls"),
  smtpUser: z.string().trim().max(255).default(""),
  /** Who alert emails come from: "Name <address>" or an address; empty uses MAIL_FROM or the user name. */
  mailFrom: z.string().trim().max(255).default(""),
  keepClipsDays: z.number().int().min(0).max(365).default(7),
  keepFinalDays: z.number().int().min(0).max(3650).default(30),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const STATUSES = [
  "waiting",
  "gathering",
  "writing",
  "preparing",
  "rendering",
  "composing",
  "paused",
  "review",
  "posting",
  "posted",
  "skipped",
  "failed",
  "needs_attention",
  "rejected",
] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_LABEL: Record<Status, string> = {
  waiting: "Waiting",
  gathering: "Gathering",
  writing: "Writing",
  preparing: "Preparing pictures",
  rendering: "Rendering presenter",
  composing: "Composing video",
  paused: "Waiting for you",
  review: "Ready for review",
  posting: "Posting",
  posted: "Posted",
  skipped: "Skipped",
  failed: "Failed",
  needs_attention: "Needs attention",
  rejected: "Rejected",
};

export const STEPS = ["gather", "choose", "write", "pictures", "render", "wait", "compose", "join", "post"] as const;
export type Step = (typeof STEPS)[number];

export const STEP_LABEL: Record<Step, string> = {
  gather: "Gathering news",
  choose: "Choosing highlights",
  write: "Writing the script",
  pictures: "Preparing pictures",
  render: "Sending to HeyGen",
  wait: "Rendering the presenter",
  compose: "Composing the clips",
  join: "Joining the clips and adding the ticker",
  post: "Posting to YouTube",
};

/**
 * Where a step-by-step episode stops and waits for the owner before going on: after the stories are
 * chosen, after the script is written, after the video clips and photos are found, and before
 * HeyGen is asked for the presenter (the first step that costs HeyGen credit).
 */
export const CHECKPOINTS = ["stories", "script", "clips", "presenter"] as const;
export type Checkpoint = (typeof CHECKPOINTS)[number];
/** What was made at each stop, and what going on does. */
export const CHECKPOINT_TEXT: Record<Checkpoint, { made: string; next: string }> = {
  stories: { made: "The stories are chosen", next: "the writing service writes the script" },
  script: { made: "The script is written", next: "the app plans the scenes and looks for a video clip or photo for some of the stories" },
  clips: { made: "The video clips and photos are chosen", next: "the scene pictures are drawn" },
  presenter: { made: "The scene pictures are drawn", next: "HeyGen films the presenter, which uses HeyGen credit, and the video is put together" },
};

export type StorySource = { outlet: string; title: string; url: string; publishedAt: string };
export type Story = {
  id: string;
  title: string;
  summary: string;
  publishedAt: string;
  sources: StorySource[];
  /** Hours between the story's first report and the time the news was gathered. */
  ageHours?: number;
  /**
   * Set on a story picked only to reach the show's minimum number of stories: "less related" (from
   * the last 24 hours, but further from the show's subject) or "older" (from before the last 24 hours).
   */
  fillIn?: "less related" | "older";
};

/** One story's block of the script: a headline for its graphic, a ticker when it is about a listed company's finances, and the words. */
export type StoryPart = { storyId: string; headline: string; ticker?: string; text: string };

export type SceneKind = "sign_on" | "lead_in" | "story" | "sign_off";
export type Scene = {
  kind: SceneKind;
  storyId?: string;
  /** Camera setting (see src/video/presets.ts). */
  preset: string;
  /** "straight" faces the camera; "angled" is the presenter's angled look. */
  look: "straight" | "angled";
  avatarId: string;
  text: string;
  picture: string;
};
export type GraphicKind = "chart" | "card" | "photo" | "none";
export type Picture = {
  key: string;
  storyId?: string;
  preset: string;
  graphic?: GraphicKind;
  ticker?: string;
  imageId?: string;
  /** The picture's id at HeyGen once uploaded, so a retry sends it again without remaking it. */
  assetId?: string;
  warning?: string;
  /** How many times drawing this picture began, and when the last try began (cleared once made). */
  attempts?: number;
  startedAt?: string;
  /** Why the last try did not make the picture, in plain words. */
  error?: string;
};

/** One request to the AI writing service for a run's script, kept on the run and shown on its page. */
export type WriteAttempt = {
  n: number;
  startedAt: string;
  endedAt?: string;
  /** How long the request took, in milliseconds. */
  ms?: number;
  /** running: sent, no answer recorded yet; written: the script was accepted; rewrite: a draft that needs another go; failed: an error; cut off: the request was stopped before it answered. */
  outcome: "running" | "written" | "rewrite" | "failed" | "cut off";
  /** The writing service's HTTP status, when it answered with an error. */
  status?: number;
  message?: string;
  /** The first 500 characters of an answer that could not be used as it was, with anything like a key taken out. */
  answer?: string;
  /** Text in the writer's answer that was not story content (commentary, notes, a goodbye) and was thrown away. */
  discarded?: string[];
};

export type Run = {
  id: string;
  /** The show this run belongs to, and its name when the run started (kept after renames and deletes). */
  showId?: string;
  showName?: string;
  /** The show's settings as they were when the run started. */
  show?: ShowSnapshot;
  date: string; // YYYY-MM-DD in the configured time zone
  trigger: "schedule" | "manual";
  status: Status;
  createdAt: string;
  attemptStartedAt: string;
  updatedAt: string;
  history: { status: Status; at: string; note?: string }[];
  /**
   * Step by step: the run stops at each checkpoint (status "paused", pausedAt says which) until the
   * owner approves it; approvedSteps are the checkpoints already approved.
   */
  stepByStep?: boolean;
  pausedAt?: Checkpoint;
  approvedSteps?: Checkpoint[];
  /** When the run last did something, and what: shown on the episode page so a stalled step is visible. */
  activityAt?: string;
  activity?: string;
  failedStep?: Step;
  error?: { step: Step; message: string; code?: string };
  sourceProblems?: string[];
  stories?: Story[];
  /** Stories from 24 hours to 7 days old, gathered only to fill up to the show's minimum. */
  olderStories?: Story[];
  /** The stories found when they were fewer than the show's minimum, shown while the episode waits for the owner. */
  found?: Story[];
  chosen?: Story[];
  /** The owner pressed "Proceed anyway": make the episode with fewer stories than the show's minimum. */
  proceedWithFew?: boolean;
  /** The story blocks, joined by "---" lines; the sign-on and sign-off are added around them. */
  script?: string;
  parts?: StoryPart[];
  signOn?: string;
  signOff?: string;
  scenes?: Scene[];
  pictures?: Picture[];
  /** "angled" when the presenter's angled look was used in stories, "straight-on fallback" when none is set. */
  lookUsed?: "angled" | "straight-on fallback";
  warnings?: string[];
  scriptWords?: number;
  /** The script's requests to the writing service so far, what to tell the writer next, and when to try again. */
  writing?: {
    attempts: WriteAttempt[];
    feedback?: string;
    last?: StoryPart[];
    /** Story blocks already kept while the writer is asked again for the missing ones. */
    got?: StoryPart[];
    /** Stories asked for again because they had fewer than four sentences, as first written. */
    thin?: StoryPart[];
    /** Drafts are counted from the attempt after this one (set when the owner asks for writing again). */
    since?: number;
    /** The last draft still left stories out and the episode waits for the owner. */
    short?: boolean;
    nextAt?: string;
  };
  title?: string;
  description?: string;
  avatarId?: string;
  voiceId?: string;
  heygen?: { videoId: string; requestKey: string; states: { status: string; at: string }[] };
  video?: { url: string; durationSec: number; thumbnailUrl?: string; estimatedCost?: number; filePath?: string; size?: string };
  youtube?: { videoId: string; url: string; privacy: string; postedAt: string };
  skippedReason?: string;
  approvedAt?: string;
  postingStartedAt?: string;
  /**
   * How the video is made: "composite" (presenter-only clips from HeyGen, composed over the room on
   * the server) or "fallback" (HeyGen's own background picture, the earlier method, no camera moves).
   */
  mode?: "composite" | "fallback";
  /** How HeyGen films the presenter in composite mode. */
  presenterMode?: "transparent" | "green";
  clips?: Clip[];
  /** The last step of composing, joining the clips and adding the ticker: when it began, how far it is, and how long it took. */
  join?: { startedAt: string; percent: number; seconds?: number };
  /** Stock video or a stock photo for some of the stories, in the order the stories are tried; footageDone once the search is over. */
  footage?: Footage[];
  footageDone?: boolean;
  /** When the working clips and the finished video file were removed by clean-up (FR-66). */
  filesRemovedAt?: string;
  finalRemovedAt?: string;
  /** Why this episode uses HeyGen's own background instead of being composed. */
  fallbackNote?: string;
};

/**
 * What is shown for one story besides the presenter: a stock video clip that fills the picture for
 * part of the story while the voice goes on, or a stock photo in the story's graphic box. Found by
 * searching Pexels, then Pixabay (src/pipeline/footage.ts).
 */
export type Footage = {
  /** The story's clip key ("story-2"). */
  key: string;
  storyId: string;
  /** What was searched for. */
  term?: string;
  kind: "video" | "still" | "none";
  provider?: "pexels" | "pixabay" | "web";
  /** A video found on the web: its title and the site it is on. */
  title?: string;
  site?: string;
  /** A web video: the part of the original that was cut out for the story, in seconds. */
  cut?: { from: number; to: number };
  /** Who made it, and its page at the provider, for the credits in the video's description. */
  credit?: string;
  pageUrl?: string;
  /** Its small preview picture at the library, for the episode page. */
  preview?: string;
  /** Set when the owner chose it (or removed it) on the story's clip options page. */
  chosenBy?: "you";
  /** A video: the downloaded file and its length. */
  file?: string;
  seconds?: number;
  /** A still: the photo, cut to the graphic box, in the image store. */
  imageId?: string;
  /** When the clip shows within the story, in seconds (set when the story is composed). */
  from?: number;
  to?: number;
  /** Which searches were already made for this story, so a retry does not repeat them. */
  triedVideo?: boolean;
  triedStill?: boolean;
  /** Why nothing is shown, in plain words. */
  note?: string;
};

/** One presenter clip of a composite video: sign-on, one per story, sign-off (FR-8, FR-24). */
export type Clip = {
  key: string;
  kind: "sign_on" | "story" | "sign_off";
  storyId?: string;
  text: string;
  headline?: string;
  preset: string;
  /** The scene picture (room at the camera setting, with the story graphic) the clip is composed over. */
  picture: string;
  /** Sign-on and sign-off: words, avatar, look, voice and mode, so an unchanged one is reused (FR-60). */
  hash?: string;
  reused?: boolean;
  heygenId?: string;
  heygenState?: string;
  raw?: string;
  rawSeconds?: number;
  composed?: string;
  composeAttempts?: number;
  composeSeconds?: number;
  /** While this clip is being composed: when that began and how far it is, in percent. */
  composeStartedAt?: string;
  composePercent?: number;
  error?: string;
};

export const ACTIVE: Status[] = ["waiting", "gathering", "writing", "preparing", "rendering", "composing", "posting"];

/** The few fields of a run the lists, counts and scheduler need, kept beside each run so a year of episodes loads fast. */
export type RunSummary = Pick<Run, "id" | "date" | "trigger" | "status" | "createdAt" | "updatedAt" | "title"> & {
  showId: string;
  showName: string;
  error?: { code?: string };
  madeVideo: boolean;
  video?: { durationSec: number; estimatedCost?: number };
  youtube?: { url: string };
};

export function summarize(r: Run): RunSummary {
  return {
    id: r.id,
    date: r.date,
    trigger: r.trigger,
    status: r.status,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    // Episodes from before shows existed belong to the default show.
    showId: r.showId ?? DEFAULT_SHOW_ID,
    showName: r.showName ?? DEFAULT_SHOW_NAME,
    ...(r.title ? { title: r.title } : {}),
    ...(r.error?.code ? { error: { code: r.error.code } } : {}),
    madeVideo: Boolean(r.heygen) || Boolean(r.clips?.some((c) => c.heygenId && !c.reused)),
    ...(r.video ? { video: { durationSec: r.video.durationSec, ...(r.video.estimatedCost !== undefined ? { estimatedCost: r.video.estimatedCost } : {}) } } : {}),
    ...(r.youtube ? { youtube: { url: r.youtube.url } } : {}),
  };
}

export const byNewest = (a: RunSummary, b: RunSummary) =>
  a.date === b.date ? b.createdAt.localeCompare(a.createdAt) : b.date.localeCompare(a.date);
