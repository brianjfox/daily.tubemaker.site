// Shows (topic profiles): create, edit, duplicate, delete, the enable gate, prompt history, saved
// script previews, and the copy of a show's settings each run keeps.
import { clock } from "../config";
import { ActionError } from "../errors";
import { store, storage } from "../store";
import { DEFAULT_SHOW_ID, DEFAULT_SHOW_NAME, SHOW_LIMIT, ShowFieldsSchema, ShowSchema, type Show, type ShowFields, type ShowSnapshot } from "../show-types";
import type { Settings } from "../types";
import { DEFAULT_PROMPT } from "./defaultPrompt";
import { checkTemplate } from "../pipeline/compose";

const now = () => clock.now().toISOString();

/** The search terms the app used before shows existed, when a news service key was saved. */
export const AI_DAILY_TERMS = ['"artificial intelligence"', "AI"];

/** The AI Daily show made from the settings as they were before shows existed (FR-38). */
export function aiDailyFromSettings(s: Settings, at: string): Show {
  return ShowSchema.parse({
    id: DEFAULT_SHOW_ID,
    name: DEFAULT_SHOW_NAME,
    prompt: DEFAULT_PROMPT,
    sources: s.sources,
    searchTerms: AI_DAILY_TERMS.map((text) => ({ text, enabled: true })),
    avatarId: s.avatarId,
    angledAvatarId: s.angledAvatarId,
    voiceId: s.voiceId,
    engine: s.engine,
    // "" and null: the show keeps using the global run time, messages and background, as before.
    signOn: "",
    signOff: "",
    background: null,
    runTime: "",
    privacy: s.privacy,
    enabled: true,
    charts: true,
    createdAt: at,
    updatedAt: at,
  });
}

/**
 * Every show, deleted ones included. On the first start after the update that added shows, the
 * AI Daily show is made from the current settings; its fixed id means it is made only once.
 */
export async function allShows(): Promise<Show[]> {
  const list = await storage().listShows();
  if (list.length) return list.map((s) => ShowSchema.parse(s));
  const first = aiDailyFromSettings(await store.settings(), now());
  await storage().putShow(first);
  return [first];
}

export const activeShows = async () => (await allShows()).filter((s) => !s.deletedAt);

export async function getShow(id: string, includeDeleted = false): Promise<Show | undefined> {
  const s = (await allShows()).find((x) => x.id === id);
  return s && (includeDeleted || !s.deletedAt) ? s : undefined;
}

export async function showOr404(id: string): Promise<Show> {
  const s = await getShow(id);
  if (!s) throw new ActionError("Show not found.", 404);
  return s;
}

/** AI Daily while it exists, otherwise the oldest show: what the older settings fields apply to. */
export async function defaultShow(): Promise<Show> {
  const list = await activeShows();
  return list.find((s) => s.id === DEFAULT_SHOW_ID) ?? list[0]!;
}

/** Why a show cannot be switched on for the schedule yet, in plain words (FR-48). */
export function missingForEnable(s: Pick<Show, "sources" | "searchTerms" | "avatarId" | "voiceId">): string[] {
  const out: string[] = [];
  if (!s.sources.some((x) => x.enabled) && !s.searchTerms.some((t) => t.enabled)) out.push("at least one news source that is switched on");
  if (!s.avatarId) out.push("an avatar");
  if (!s.voiceId) out.push("a voice");
  return out;
}

function fieldName(path: PropertyKey[]): string {
  const names: Record<string, string> = {
    name: "Name",
    prompt: "Subject prompt",
    template: "Full instructions",
    sources: "News sources",
    searchTerms: "Search terms",
    runTime: "Run time",
    signOn: "Sign-on",
    signOff: "Sign-off",
    privacy: "YouTube visibility",
    engine: "Engine",
    minStories: "Minimum number of stories",
    footagePercent: "Stories with a video clip",
    webClips: "Video clips from the web",
    minSentences: "Minimum sentences per story",
    maxSentences: "Maximum sentences per story",
    audience: "Audience",
    humor: "Humor",
    humorNotes: "Humor notes",
    ai: "AI service",
    pronunciations: "Pronunciations",
    voice: "Voice settings",
  };
  return names[String(path[0])] ?? String(path[0] ?? "show");
}

/** Check a show's fields; a refusal names the field and the reason. */
export function parseFields(input: unknown): ShowFields {
  const r = ShowFieldsSchema.safeParse(input);
  if (!r.success) {
    const first = r.error.issues[0]!;
    const msg = first.message.startsWith("The ") ? first.message : `${fieldName(first.path)}: ${first.message}`;
    throw new ActionError(`Could not save: ${msg}.`, 400);
  }
  if (r.data.maxSentences < r.data.minSentences)
    throw new ActionError(`Could not save: the maximum sentences per story (${r.data.maxSentences}) cannot be less than the minimum (${r.data.minSentences}).`, 400);
  const terms = r.data.pronunciations.map((p) => p.term.toLowerCase());
  const twice = terms.find((t, i) => terms.indexOf(t) !== i);
  if (twice) throw new ActionError(`Could not save: "${twice}" is in the pronunciation list twice. Keep one line for each word.`, 400);
  if (r.data.template) {
    const { problems } = checkTemplate(r.data.template);
    if (problems.length)
      throw new ActionError(`Could not save the full instructions, because the app could not read the writer's answer or would send them wrongly: ${problems.join(" Also, ")}`, 400);
  }
  return r.data;
}

async function checkName(name: string, exceptId?: string) {
  const clash = (await activeShows()).find((s) => s.id !== exceptId && s.name.toLowerCase() === name.toLowerCase());
  if (clash) throw new ActionError(`Could not save: a show called "${clash.name}" already exists.`, 400);
}

function checkGate(f: ShowFields) {
  if (!f.enabled) return;
  const missing = missingForEnable(f);
  if (missing.length) throw new ActionError(`The show cannot be switched on yet: it needs ${missing.join(", ")}.`, 400);
}

const newId = (name: string) =>
  `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "show"}-${crypto.randomUUID().slice(0, 6)}`;

export async function createShow(input: Record<string, unknown>): Promise<Show> {
  const active = await activeShows();
  if (active.length >= SHOW_LIMIT) throw new ActionError(`You already have ${SHOW_LIMIT} shows, the most allowed. Delete one before adding another.`, 400);
  const f = parseFields({ ...input });
  await checkName(f.name);
  checkGate(f);
  const at = now();
  const show = ShowSchema.parse({ ...f, id: newId(f.name), createdAt: at, updatedAt: at });
  await storage().putShow(show);
  await addPromptVersion(show.id, show.prompt);
  return show;
}

/** Apply changes to a show. Runs already started keep the copy they took (FR-45). */
export async function updateShow(id: string, patch: Record<string, unknown>): Promise<Show> {
  const current = await showOr404(id);
  const { id: _i, createdAt: _c, updatedAt: _u, deletedAt: _d, ...fields } = current;
  const f = parseFields({ ...fields, ...patch });
  await checkName(f.name, id);
  checkGate(f);
  const show = ShowSchema.parse({ ...current, ...f, updatedAt: now() });
  await storage().putShow(show);
  if (f.prompt !== current.prompt) await addPromptVersion(id, f.prompt);
  return show;
}

/** A copy with every setting, named "<name> (copy)", switched off until the owner enables it (FR-44). */
export async function duplicateShow(id: string): Promise<Show> {
  const src = await showOr404(id);
  const active = await activeShows();
  if (active.length >= SHOW_LIMIT) throw new ActionError(`You already have ${SHOW_LIMIT} shows, the most allowed. Delete one before adding another.`, 400);
  let name = `${src.name} (copy)`.slice(0, 80);
  for (let n = 2; active.some((s) => s.name.toLowerCase() === name.toLowerCase()); n++) name = `${src.name} (copy ${n})`.slice(0, 80);
  const at = now();
  const { id: _i, createdAt: _c, updatedAt: _u, deletedAt: _d, ...fields } = src;
  const show = ShowSchema.parse({ ...fields, name, enabled: false, id: newId(name), createdAt: at, updatedAt: at });
  await storage().putShow(show);
  await addPromptVersion(show.id, show.prompt);
  return show;
}

export async function episodeCount(showId: string) {
  return (await store.allRuns()).filter((r) => r.showId === showId).length;
}

/**
 * Delete a show once the owner has typed its name back (FR-46). It is marked deleted, not erased:
 * its episodes and their videos stay, labelled with its name. The last show cannot be deleted.
 */
export async function deleteShow(id: string, confirmName: string | undefined): Promise<{ show: Show; episodes: number }> {
  const show = await showOr404(id);
  const episodes = await episodeCount(id);
  if ((await activeShows()).length <= 1) throw new ActionError(`"${show.name}" is your only show, and at least one show must always exist, so it cannot be deleted.`, 400);
  if ((confirmName ?? "").trim() !== show.name)
    throw new ActionError(
      `Delete "${show.name}"? It has ${episodes} episode${episodes === 1 ? "" : "s"}; they and their YouTube videos stay. Type the show's name to confirm.`,
      409,
      true,
    );
  const gone = ShowSchema.parse({ ...show, enabled: false, deletedAt: now(), updatedAt: now() });
  await storage().putShow(gone);
  return { show: gone, episodes };
}

// ---------- prompt history (FR-52) ----------

export type PromptVersion = { text: string; savedAt: string };
const versionsDoc = (id: string) => `prompt-versions-${id}`;
export const PROMPT_VERSIONS_KEPT = 10;

export async function promptVersions(id: string): Promise<PromptVersion[]> {
  return ((await storage().getDoc(versionsDoc(id))) as PromptVersion[] | undefined) ?? [];
}
async function addPromptVersion(id: string, text: string) {
  const list = await promptVersions(id);
  if (list[0]?.text === text) return;
  await storage().putDoc(versionsDoc(id), [{ text, savedAt: now() }, ...list].slice(0, PROMPT_VERSIONS_KEPT));
}

/** Bring back version n (1 is the newest saved). */
export async function restorePromptVersion(id: string, n: number): Promise<Show> {
  const v = (await promptVersions(id))[n - 1];
  if (!v) throw new ActionError("That saved version of the prompt does not exist.", 404);
  return updateShow(id, { prompt: v.text });
}

/** Back to the built-in full instructions (the subject prompt is left as it is). */
export async function resetTemplate(id: string): Promise<Show> {
  return updateShow(id, { template: "" });
}

/** Only the AI Daily show has an original wording to go back to. */
export async function resetPrompt(id: string): Promise<Show> {
  if (id !== DEFAULT_SHOW_ID) throw new ActionError("Only the AI Daily show has an original prompt to reset to; restore an earlier version from the history instead.", 400);
  return updateShow(id, { prompt: DEFAULT_PROMPT });
}

// ---------- script previews (FR-41) ----------

export type ScriptPreview = {
  at: string;
  showName: string;
  prompt: string;
  /** Made with the show's own edited template rather than the default. */
  customTemplate?: boolean;
  stories: { title: string; fillIn?: "less related" | "older"; ageHours?: number; sources: { outlet: string; title: string; url: string }[]; graphic: "chart" | "card"; ticker?: string; headline: string }[];
  script: string;
  signOn: string;
  signOff: string;
  words: number;
  estimatedMinutes: number;
  withinLimit: boolean;
  sourceProblems: string[];
  note?: string;
};
const previewsDoc = (id: string) => `previews-${id}`;
export const PREVIEWS_KEPT = 5;

export async function previews(id: string): Promise<ScriptPreview[]> {
  return ((await storage().getDoc(previewsDoc(id))) as ScriptPreview[] | undefined) ?? [];
}
export async function savePreview(id: string, p: ScriptPreview) {
  await storage().putDoc(previewsDoc(id), [p, ...(await previews(id))].slice(0, PREVIEWS_KEPT));
}

// ---------- what a run keeps ----------

/** The show's settings with the global ones it inherits filled in, as a run keeps them. */
export function snapshotOf(show: Show, s: Settings): ShowSnapshot {
  return {
    id: show.id,
    name: show.name,
    prompt: show.prompt,
    template: show.template,
    sources: show.sources,
    searchTerms: show.searchTerms,
    avatarId: show.avatarId,
    avatarType: show.avatarType,
    angledAvatarId: show.angledAvatarId,
    voiceId: show.voiceId,
    engine: show.engine,
    signOn: show.signOn || s.signOn,
    signOff: show.signOff || s.signOff,
    signOnInherited: !show.signOn,
    signOffInherited: !show.signOff,
    background: show.background ?? s.background,
    privacy: show.privacy,
    runTime: show.runTime || s.runTime,
    ownRunTime: Boolean(show.runTime),
    charts: show.charts,
    minStories: show.minStories,
    tickerSymbols: show.tickerSymbols,
    footagePercent: show.footagePercent,
    webClips: show.webClips,
    minSentences: show.minSentences,
    maxSentences: show.maxSentences,
    audience: show.audience,
    humor: show.humor,
    humorNotes: show.humorNotes,
    ai: show.ai,
    pronunciations: show.pronunciations,
    heygenGlossary: show.heygenGlossary,
    voice: show.voice,
    takenAt: now(),
  };
}

/** The settings fields that, before shows existed, belonged to the one show; they now change the default show. */
export const LEGACY_SHOW_FIELDS = ["avatarId", "voiceId", "engine", "privacy", "sources", "angledAvatarId"] as const;

export async function applyLegacyFields(input: Record<string, unknown>) {
  const patch: Record<string, unknown> = {};
  for (const k of LEGACY_SHOW_FIELDS) if (input[k] !== undefined) patch[k] = input[k];
  if (!Object.keys(patch).length) return;
  const show = await defaultShow();
  const { id: _i, createdAt: _c, updatedAt: _u, deletedAt: _d, ...fields } = show;
  // The older settings form has no enable gate of its own: keep the show's switch as it is.
  const f = parseFields({ ...fields, ...patch });
  await storage().putShow(ShowSchema.parse({ ...show, ...f, updatedAt: now() }));
}
