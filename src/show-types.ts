import { z } from "zod";
import { BackgroundSchema, fixMovedFeeds, MESSAGE_MAX, SourceSchema, type Background, type Settings, type Source } from "./types";
import { DEFAULT_MAX_SENTENCES, DEFAULT_MIN_SENTENCES, normalTemplate } from "./pipeline/compose";
import { cleanSymbols, DEFAULT_TICKER_SYMBOLS } from "./ticker/build";
export { DEFAULT_SHOW_ID, DEFAULT_SHOW_NAME } from "./types";

export const PROMPT_MAX = 4000;
export const SHOW_LIMIT = 20;
/** The highest minimum number of stories a show can ask for (the 5-minute limit fits about 7). */
export const MIN_STORIES_MAX = 7;
/** The share of an episode's stories that get a stock video clip (or a photo) when a show does not say. */
export const DEFAULT_FOOTAGE_PERCENT = 60;
const FOOTAGE_MSG = "The share of stories with a video clip must be a whole number from 0 to 100";
/** The limits of the two sentence settings. */
export const SENTENCES_LIMIT = 12;
const SENTENCES_MSG = (what: string) => `The ${what} number of sentences per story must be a whole number from 1 to ${SENTENCES_LIMIT}`;
const MIN_STORIES_MSG = `The minimum number of stories must be a whole number from 1 to ${MIN_STORIES_MAX}`;

export const SearchTermSchema = z.object({ text: z.string().trim().min(1).max(200), enabled: z.boolean().default(true) });
export type SearchTerm = z.infer<typeof SearchTermSchema>;

/** A sign-on or sign-off on a show: "" means it uses the global one from Settings. */
const ShowMessage = (what: string) => z.string().trim().max(MESSAGE_MAX, `${what} can be at most ${MESSAGE_MAX} characters`).default("");

export const ENGINES = ["avatar_iii", "avatar_iv", "avatar_v", "heygen-avatar-6", "heygen-avatar-6-turbo"] as const;

/** The settings one show is made with (FR-37). */
export const ShowFieldsSchema = z.object({
  name: z.string().trim().min(1, "The name cannot be empty").max(80, "The name can be at most 80 characters"),
  prompt: z
    .string()
    .trim()
    .min(1, "The subject prompt cannot be empty")
    .max(PROMPT_MAX, `The subject prompt can be at most ${PROMPT_MAX.toLocaleString("en-US")} characters`),
  /**
   * The whole text sent to the writing service, with {placeholders}; "" means the built-in default
   * (src/pipeline/compose.ts DEFAULT_TEMPLATE), so shows that never edited it follow the default.
   */
  template: z.string().default("").transform(normalTemplate),
  sources: z.array(SourceSchema).max(40).default([]).transform(fixMovedFeeds),
  searchTerms: z.array(SearchTermSchema).max(20).default([]),
  avatarId: z.string().trim().default(""),
  /** HeyGen's avatar type for the chosen look (studio_avatar, digital_twin, photo_avatar), when known. */
  avatarType: z.string().trim().default(""),
  /** HeyGen's preview picture of the chosen look, for the Shows page. */
  avatarPreview: z.string().trim().default(""),
  angledAvatarId: z.string().trim().default(""),
  voiceId: z.string().trim().default(""),
  engine: z.enum(ENGINES).default("avatar_iv"),
  signOn: ShowMessage("The sign-on message"),
  signOff: ShowMessage("The sign-off message"),
  /** null: the global background from Settings. */
  background: BackgroundSchema.nullable().default(null),
  privacy: z.enum(["public", "unlisted", "private"]).default("private"),
  /** "" uses the global run time. */
  runTime: z.union([z.literal(""), z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "The run time must look like 07:30")]).default(""),
  enabled: z.boolean().default(false),
  charts: z.boolean().default(false),
  /** The fewest stories an episode is made with; fewer found, even with fill-ins, and the episode waits for the owner. */
  minStories: z.coerce.number().int(MIN_STORIES_MSG).min(1, MIN_STORIES_MSG).max(MIN_STORIES_MAX, MIN_STORIES_MSG).default(4),
  /** Each story is written in at least minSentences and at most maxSentences sentences (the maximum is never under the minimum). */
  minSentences: z.coerce.number().int(SENTENCES_MSG("minimum")).min(1, SENTENCES_MSG("minimum")).max(SENTENCES_LIMIT, SENTENCES_MSG("minimum")).default(DEFAULT_MIN_SENTENCES),
  maxSentences: z.coerce.number().int(SENTENCES_MSG("maximum")).min(1, SENTENCES_MSG("maximum")).max(SENTENCES_LIMIT, SENTENCES_MSG("maximum")).default(DEFAULT_MAX_SENTENCES),
  /** About this share of an episode's stories, in percent, get a stock video clip (or a photo in the graphic box); 0 turns it off. */
  footagePercent: z.coerce.number().int(FOOTAGE_MSG).min(0, FOOTAGE_MSG).max(100, FOOTAGE_MSG).default(DEFAULT_FOOTAGE_PERCENT),
  /** Stock symbols whose prices scroll in the ticker between the headlines (FR-56); may be empty. */
  tickerSymbols: z
    .union([z.string(), z.array(z.string())])
    .default(DEFAULT_TICKER_SYMBOLS)
    .transform((v, ctx) => {
      const r = cleanSymbols(v);
      if (r.problem) ctx.addIssue({ code: "custom", message: r.problem });
      return r.symbols;
    }),
});
export type ShowFields = z.infer<typeof ShowFieldsSchema>;

export const ShowSchema = ShowFieldsSchema.extend({
  id: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  deletedAt: z.string().optional(),
});
export type Show = z.infer<typeof ShowSchema>;

/**
 * Everything a run is made with, copied from its show (and the global settings it inherits) when the
 * run starts, so later edits, renames and deletes never change it (FR-15, FR-43, FR-45).
 */
export type ShowSnapshot = {
  id: string;
  name: string;
  prompt: string;
  /** The show's template ("" the default). Runs started before templates existed have none: the default. */
  template?: string;
  sources: Source[];
  searchTerms: SearchTerm[];
  avatarId: string;
  avatarType: string;
  angledAvatarId: string;
  voiceId: string;
  engine: Settings["engine"];
  signOn: string;
  signOff: string;
  /** Whether each message is inherited from Settings rather than the show's own. */
  signOnInherited: boolean;
  signOffInherited: boolean;
  background: Background;
  privacy: Settings["privacy"];
  /** The run time in effect ("" never: the global one is filled in). */
  runTime: string;
  ownRunTime: boolean;
  charts: boolean;
  /** The fewest stories the episode is made with; runs started before this setting existed: 4. */
  minStories?: number;
  /** The ticker's stock symbols; runs started before the ticker existed: the default list. */
  tickerSymbols?: string[];
  /** How many sentences each story may have; runs started before these settings existed: 3 to 6. */
  minSentences?: number;
  maxSentences?: number;
  /** The share of stories that get a stock video clip or photo, in percent; runs started before this existed: none. */
  footagePercent?: number;
  takenAt: string;
};
