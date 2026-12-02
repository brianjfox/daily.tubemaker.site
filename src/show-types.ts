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

/** How much humor a show's scripts have: "" leaves it to the subject prompt. */
export const HUMOR_LEVELS = ["", "none", "light", "moderate", "strong"] as const;
export type HumorLevel = (typeof HUMOR_LEVELS)[number];
/** The longest audience description and humor notes. */
export const DIRECTION_MAX = 1000;
const Direction = (what: string) => z.string().trim().max(DIRECTION_MAX, `${what} can be at most ${DIRECTION_MAX.toLocaleString("en-US")} characters`).default("");

/** The AI services a show can use, and the jobs it picks one for. */
export const AI_PROVIDERS = ["anthropic", "openai", "venice"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];
export const WEB_CLIPS = ["off", "reuse", "any"] as const;
export type WebClips = (typeof WEB_CLIPS)[number];
export const AI_JOBS = ["write", "sources", "footage"] as const;
export type AiJob = (typeof AI_JOBS)[number];
/** A service and one of its models; "" as the model means the service's default. */
export const AiChoiceSchema = z
  .object({
    provider: z.enum(AI_PROVIDERS, "Choose Anthropic, OpenAI or Venice as the AI service").default("anthropic"),
    model: z.string().trim().max(120, "The model name can be at most 120 characters").regex(/^[\w.:\/@-]*$/, "The model name can only have letters, digits and . : / @ - _").default(""),
  })
  .prefault({});
export type AiChoice = z.infer<typeof AiChoiceSchema>;
export const ShowAiSchema = z.object({ write: AiChoiceSchema, sources: AiChoiceSchema, footage: AiChoiceSchema }).prefault({});
export type ShowAi = z.infer<typeof ShowAiSchema>;

/** A word and how the voice should say it ("Nvidia" said "en-VID-ee-uh"). */
export const PronunciationSchema = z.object({
  term: z.string().trim().min(1, "A pronunciation needs the word it is for").max(80, "A word in the pronunciation list can be at most 80 characters"),
  say: z.string().trim().min(1, "A pronunciation needs how the word is said").max(120, "How a word is said can be at most 120 characters"),
});
export type Pronunciation = z.infer<typeof PronunciationSchema>;
export const PRONUNCIATIONS_MAX = 100;

/** The voice engines HeyGen names (voice_settings.engine_settings.engine_type); "" leaves the choice to HeyGen. */
export const VOICE_ENGINES = ["", "heygen_voice", "elevenlabs", "fish", "cartesia", "mockingbird", "starfish"] as const;
const unit = (what: string) => z.preprocess((v) => (v === "" || v === undefined ? null : v), z.coerce.number(`${what} must be a number from 0 to 1`).min(0, `${what} must be a number from 0 to 1`).max(1, `${what} must be a number from 0 to 1`).nullable());
/** How HeyGen speaks the script for this show. Left as it comes, nothing about the voice is sent. */
export const VoiceSettingsSchema = z
  .object({
    speed: z.coerce.number("The voice speed must be a number from 0.5 to 1.5").min(0.5, "The voice speed must be a number from 0.5 to 1.5").max(1.5, "The voice speed must be a number from 0.5 to 1.5").default(1),
    volume: z.coerce.number("The voice volume must be a number from 0 to 1").min(0, "The voice volume must be a number from 0 to 1").max(1, "The voice volume must be a number from 0 to 1").default(1),
    /** The accent, such as en-GB; "" keeps the voice's own. */
    locale: z.string().trim().regex(/^([A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2})?$/, "The accent must look like en-US or en-GB").default(""),
    engine: z.enum(VOICE_ENGINES, "Choose one of the listed voice engines").default(""),
    model: z.string().trim().max(60, "The voice model name can be at most 60 characters").regex(/^[\w.:-]*$/, "The voice model name can only have letters, digits and . : - _").default(""),
    /** HeyGen Voice only; null leaves it to HeyGen. */
    expressiveness: unit("The voice's expressiveness").default(null),
    /** ElevenLabs and Fish only; null leaves it to HeyGen. */
    stability: unit("The voice's stability").default(null),
  })
  .prefault({});
export type VoiceSettings = z.infer<typeof VoiceSettingsSchema>;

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
  sources: z.array(SourceSchema).max(120).default([]).transform(fixMovedFeeds),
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
  /** Who watches the show, in the owner's words; the writer is told to write for them. "" says nothing. */
  audience: Direction("The audience description"),
  /** How much humor the scripts have, and the owner's notes on its kind. */
  humor: z.enum(HUMOR_LEVELS).default(""),
  humorNotes: Direction("The humor notes"),
  /** Words the voice says in a set way, for this show only (applied by the app to the words sent to HeyGen). */
  pronunciations: z.array(PronunciationSchema).max(PRONUNCIATIONS_MAX, `A show can have at most ${PRONUNCIATIONS_MAX} pronunciations`).default([]),
  /** Also apply the one pronunciation glossary kept in the HeyGen workspace. */
  heygenGlossary: z.boolean().default(false),
  voice: VoiceSettingsSchema,
  /** Which AI service and model does each of the show's writing jobs. */
  ai: ShowAiSchema,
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
  /**
   * Whether the web is searched for video clips too (through Venice's search, before the stock
   * libraries): off, only video whose page says it may be reused, or video from any site.
   */
  webClips: z.enum(WEB_CLIPS).default("off"),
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
  /** Whether the web is searched for video clips; runs started before this existed: off. */
  webClips?: WebClips;
  /** Who the show is written for and how much humor it has; runs started before these existed: nothing said. */
  audience?: string;
  humor?: HumorLevel;
  humorNotes?: string;
  /** The AI service and model for each job; runs started before this existed: Anthropic and its default model. */
  ai?: ShowAi;
  /** The show's pronunciations and voice settings; runs started before these existed: none, and the voice as it comes. */
  pronunciations?: Pronunciation[];
  heygenGlossary?: boolean;
  voice?: VoiceSettings;
  takenAt: string;
};
