// Routes for shows: the JSON API and the show interface (a show's Episodes, Audience, Humor and Settings tabs). All sit behind the dashboard password.
import type { Context, Hono } from "hono";
import { config } from "../config";
import { ActionError } from "../errors";
import { PlainError } from "../retry";
import { nextRuns } from "../scheduler";
import { services } from "../services";
import type { Choice } from "../services/types";
import { AI_JOBS, AI_PROVIDERS, DEFAULT_SHOW_NAME, SHOW_LIMIT, type AiProvider, type Show, type ShowFields } from "../show-types";
import { listModels, PROVIDERS } from "../services/ai-providers";
import { draftMessage, namesOtherShows } from "../shows/messages";
import { previewScript } from "../shows/preview";
import { suggestSources } from "../shows/sources";
import { CATEGORY_LABEL, feedKey, SOURCE_CATALOG } from "../shows/catalog";
import {
  activeShows,
  allShows,
  createShow,
  deleteShow,
  duplicateShow,
  episodeCount,
  missingForEnable,
  parseFields,
  previews,
  promptVersions,
  resetPrompt,
  resetTemplate,
  restorePromptVersion,
  showOr404,
  updateShow,
} from "../shows/store";
import { NEW_SHOW_TEMPLATE } from "../shows/defaultPrompt";
import { checkTemplate, DEFAULT_TEMPLATE } from "../pipeline/compose";
import { store } from "../store";
import type { Settings } from "../types";
import { backgroundFromLink, BackgroundError, loadBackground, resetShowBackground, saveBackground } from "../video/background";
import { scenePng } from "../video/pictures";
import { PRESETS, type PresetName } from "../video/presets";
import { ShowAudiencePage, ShowEditorPage, ShowEpisodesPage, ShowHumorPage, type EditorView, type ShowHead, type ShowRow } from "./show-pages";
import { today } from "../pipeline/run";
import { capabilityOf } from "../heygen/presenter";
import { FramingPage } from "./video-look";
import { asAction, framingStill, png, uploadedFile } from "./video-routes";

function back(c: Context, to: string, msg: string, kind: "ok" | "err" = "ok") {
  return c.redirect(`${to}${to.includes("?") ? "&" : "?"}msg=${encodeURIComponent(msg)}&kind=${kind}`, 303);
}

/** The account's avatar looks and voices, or why they could not be listed (the editor then takes IDs). */
async function loadChoices(): Promise<{ avatars?: Choice[]; voices?: Choice[]; error?: string }> {
  const status = await store.secretStatus();
  if (status.problem) return { error: status.problem };
  if (!("heygenKey" in status.endings) && !config.fake) return { error: "Save a HeyGen key in the global Settings to choose from your avatars and voices. You can type their IDs instead." };
  try {
    const [avatars, voices] = await Promise.race([
      Promise.all([services().heygen.listAvatars(), services().heygen.listVoices()]),
      new Promise<never>((_, rej) => setTimeout(() => rej(new PlainError("HeyGen took too long to list avatars and voices.")), 8000)),
    ]);
    return { avatars, voices };
  } catch (e) {
    return { error: `Could not load the avatar and voice lists: ${e instanceof PlainError ? e.message : "HeyGen could not be reached."} You can type their IDs instead.` };
  }
}

/**
 * The chosen look's type and picture come from HeyGen's list; with no voice chosen yet, the look's
 * own paired voice is suggested (FR-50).
 */
function withAvatarInfo(input: Record<string, unknown>, avatars: Choice[] | undefined, currentEngine = "avatar_iv"): Record<string, unknown> {
  const id = String(input.avatarId ?? "");
  const a = avatars?.find((x) => x.id === id);
  if (!a) return input;
  // HeyGen refuses an engine the look does not list (invalid_parameter), so say so before any run.
  const engine = String(input.engine || currentEngine);
  if (a.engines?.length && !a.engines.includes(engine))
    throw new ActionError(`Could not save: the look "${a.name}" works with the engines ${a.engines.join(", ")}, not ${engine}. Pick one of those under HeyGen avatar engine.`, 400);
  const out: Record<string, unknown> = { ...input, avatarType: a.type ?? "", avatarPreview: a.preview ?? "" };
  if (!String(input.voiceId ?? "") && a.defaultVoiceId) out.voiceId = a.defaultVoiceId;
  return out;
}

const str = (b: Record<string, unknown>, k: string) => String(b[k] ?? "").trim();

/** The editor form as show fields. Fields the form did not show are left out, so they keep their saved value. */
function formFields(b: Record<string, unknown>, current?: Pick<Show, "ai">): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: str(b, "name"),
    prompt: String(b.prompt ?? "").replace(/\r\n/g, "\n").trim(),
    privacy: str(b, "privacy") || "private",
    runTime: str(b, "runTime"),
    enabled: b.enabled === "1",
    charts: b.charts === "1",
  };
  if (b.minStories !== undefined) out.minStories = str(b, "minStories");
  if (b.tickerSymbols !== undefined) out.tickerSymbols = str(b, "tickerSymbols");
  if (b.footagePercent !== undefined) out.footagePercent = str(b, "footagePercent");
  if (b.webClips !== undefined) out.webClips = str(b, "webClips") || "off";
  if (b.minSentences !== undefined) out.minSentences = str(b, "minSentences");
  if (b.maxSentences !== undefined) out.maxSentences = str(b, "maxSentences");
  const sources: ShowFields["sources"] = [];
  for (let i = 0; i < 60 && (b[`src_url_${i}`] !== undefined || b[`src_name_${i}`] !== undefined); i++) {
    const url = str(b, `src_url_${i}`);
    let name = str(b, `src_name_${i}`);
    if (!url && !name) continue;
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new ActionError(`Could not save: News sources: "${url || name}" needs a feed address starting with https://.`, 400);
    }
    if (!name) name = u.hostname.replace(/^www\./, "");
    sources.push({ name, url: u.toString(), enabled: b[`src_on_${i}`] === "1" });
  }
  // The built-in publications switched on: each is kept as one of the show's sources, by its feed address.
  const have = new Set(sources.map((x) => feedKey(x.url)));
  for (const c of SOURCE_CATALOG) {
    if (b[`cat_${c.id}`] !== "1") continue;
    const mine = sources.find((x) => feedKey(x.url) === feedKey(c.url));
    if (mine) mine.enabled = true;
    else if (!have.has(feedKey(c.url))) sources.push({ name: c.name, url: c.url, enabled: true });
  }
  out.sources = sources;
  const terms: ShowFields["searchTerms"] = [];
  for (let i = 0; i < 40 && b[`term_${i}`] !== undefined; i++) {
    const text = str(b, `term_${i}`);
    if (text) terms.push({ text, enabled: b[`term_on_${i}`] === "1" });
  }
  out.searchTerms = terms;
  for (const k of ["avatarId", "voiceId", "angledAvatarId", "engine"]) if (b[k] !== undefined) out[k] = str(b, k);
  if (b.template !== undefined) out.template = String(b.template);
  for (const k of ["signOn", "signOff"]) if (b[k] !== undefined) out[k] = String(b[k]).replace(/\r\n/g, "\n").trim();
  // The voice settings and the pronunciation list, when the form showed them.
  if (b.voice_speed !== undefined)
    out.voice = { speed: str(b, "voice_speed") || "1", volume: str(b, "voice_volume") || "1", locale: str(b, "voice_locale"), engine: str(b, "voice_engine"), model: str(b, "voice_model"), expressiveness: str(b, "voice_expressiveness"), stability: str(b, "voice_stability") };
  if (b.pron_present !== undefined) {
    const list: { term: string; say: string }[] = [];
    for (let i = 0; i < 140 && (b[`pron_term_${i}`] !== undefined || b[`pron_say_${i}`] !== undefined); i++) {
      const term = str(b, `pron_term_${i}`);
      const say = str(b, `pron_say_${i}`);
      if (term || say) list.push({ term, say });
    }
    out.pronunciations = list;
    out.heygenGlossary = b.heygenGlossary === "1";
  }
  // The AI service and model of each job the form showed; the other jobs keep what is saved.
  const ai: Record<string, unknown> = {};
  for (const job of AI_JOBS) if (b[`ai_${job}_provider`] !== undefined) ai[job] = { provider: str(b, `ai_${job}_provider`), model: str(b, `ai_${job}_model`) };
  if (Object.keys(ai).length) out.ai = { ...(current?.ai ?? {}), ...ai };
  return out;
}

/** Saved show plus the editor's values, checked, without saving (for Preview script and drafts). */
function merged(show: Show, input: Record<string, unknown>): Show {
  const { id: _i, createdAt: _c, updatedAt: _u, deletedAt: _d, ...fields } = show;
  return { ...show, ...parseFields({ ...fields, ...input }) };
}

async function otherShowNames(): Promise<string[]> {
  return [...new Set([DEFAULT_SHOW_NAME, ...(await allShows()).map((s) => s.name)])];
}

async function messageInfos(name: string, s: Settings, drafts: Partial<Record<"signOn" | "signOff", string>> = {}) {
  const names = await otherShowNames();
  const info = (which: "signOn" | "signOff") => ({ inherited: s[which], otherNames: namesOtherShows(s[which], name, names), ...(drafts[which] ? { draft: drafts[which] } : {}) });
  return { signOn: info("signOn"), signOff: info("signOff") };
}

const stampOf = (show: Pick<Show, "background">, s: Settings) => {
  const bg = show.background ?? s.background;
  return bg.kind === "default" ? "default" : bg.imageId;
};

async function editorView(show: Show, extra: Partial<EditorView> = {}, fields?: ShowFields): Promise<EditorView> {
  const s = await store.settings();
  const f = fields ?? show;
  const choices = await loadChoices();
  return {
    show: { ...f, id: show.id },
    isNew: false,
    settings: s,
    avatars: choices.avatars,
    voices: choices.voices,
    choicesError: choices.error,
    missing: missingForEnable(f),
    versions: await promptVersions(show.id),
    previews: await previews(show.id),
    messages: await messageInfos(f.name, s),
    episodes: await episodeCount(show.id),
    stamp: stampOf(f, s),
    nextRun: (await nextRuns())[show.id],
    aiKeys: await aiKeys(),
    ...(f.avatarId ? { capability: await capabilityOf(f.avatarId) } : {}),
    ...extra,
  };
}

export async function showRows(): Promise<ShowRow[]> {
  const runs = await store.allRuns();
  const next = await nextRuns();
  const s = await store.settings();
  return (await activeShows()).map((show) => {
    const mine = runs.filter((r) => r.showId === show.id);
    return { show, nextRun: next[show.id] ?? "off", last: mine[0], episodes: mine.length, stamp: stampOf(show, s) };
  });
}

/** What the top of a show's pages needs. */
async function headOf(show: Show): Promise<ShowHead> {
  return { id: show.id, name: show.name, enabled: show.enabled, avatarPreview: show.avatarPreview, nextRun: (await nextRuns())[show.id] };
}

/** The subject prompt has its own line about the audience (the starting template does). */
const promptHasAudience = (prompt: string) => /^\s*audience\s*:/im.test(prompt);

/** Which AI services have a saved key (in the trial with stand-in services, all of them count). */
async function aiKeys(): Promise<Record<AiProvider, boolean>> {
  const { endings } = await store.secretStatus();
  return Object.fromEntries(AI_PROVIDERS.map((p) => [p, config.fake || PROVIDERS[p].secret in endings])) as Record<AiProvider, boolean>;
}

/** The show's full instructions as the editor shows them, with what the app thinks of them. */
function templateInfo(show: Show) {
  const text = show.template || DEFAULT_TEMPLATE;
  return { text, customised: Boolean(show.template), ...checkTemplate(text) };
}

export function showRoutes(app: Hono) {
  // ---------- JSON API ----------
  app.get("/api/shows", async (c) => c.json({ shows: await activeShows(), limit: SHOW_LIMIT }));
  app.get("/api/shows/summary", async (c) => {
    const s = await store.settings();
    const rows = await showRows();
    const enabled = rows.filter((r) => r.show.enabled).length;
    return c.json({
      shows: rows.map((r) => ({
        id: r.show.id,
        name: r.show.name,
        enabled: r.show.enabled,
        privacy: r.show.privacy,
        avatarPreview: r.show.avatarPreview || null,
        nextRun: r.nextRun,
        lastEpisode: r.last ? { id: r.last.id, status: r.last.status, date: r.last.date } : null,
        episodes: r.episodes,
      })),
      dailyMinutesEstimate: enabled * 5,
      dailyCostEstimate: Math.round(enabled * 5 * s.costPerMinute * 100) / 100,
    });
  });
  // The models one AI service offers, for the pickers on a show's Settings tab.
  app.get("/api/ai/models", async (c) => {
    const provider = c.req.query("provider") as AiProvider;
    if (!AI_PROVIDERS.includes(provider)) return c.json({ error: "Unknown AI service." }, 400);
    const info = PROVIDERS[provider];
    const { models, live } = await listModels(provider);
    return c.json({ provider, label: info.label, models, live, defaultModel: info.defaultModel(), keySaved: (await aiKeys())[provider] });
  });
  // The built-in publications a show can switch on, by kind.
  app.get("/api/sources/catalog", (c) => c.json({ categories: CATEGORY_LABEL, sources: SOURCE_CATALOG }));
  app.post("/api/shows/suggest-sources", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { prompt?: string; showId?: string };
    const prompt = String(body.prompt ?? "").trim();
    if (!prompt) throw new ActionError("Write the subject prompt first, then ask for sources.", 400);
    // With a show named, the service and model that show picked for suggesting sources are used.
    const ai = body.showId ? (await showOr404(String(body.showId))).ai.sources : undefined;
    try {
      return c.json(await suggestSources(services().writer, services().news, prompt, ai));
    } catch (e) {
      throw new ActionError(e instanceof PlainError ? e.message : "Sources could not be suggested.", 400);
    }
  });
  app.post("/api/shows", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const choices = body.avatarId ? await loadChoices() : {};
    let input = withAvatarInfo({ prompt: NEW_SHOW_TEMPLATE, ...body }, choices.avatars);
    let suggested: { dropped: string[]; added: number } | undefined;
    const hasSources = (Array.isArray(input.sources) && input.sources.length) || (Array.isArray(input.searchTerms) && input.searchTerms.length);
    // A new show without sources gets suggestions for its subject (FR-47); the owner edits them.
    if (!hasSources && body.suggest !== false && typeof input.prompt === "string" && input.prompt.trim()) {
      try {
        const sg = await suggestSources(services().writer, services().news, String(input.prompt));
        input = { ...input, sources: sg.feeds, searchTerms: sg.terms.map((text) => ({ text, enabled: true })) };
        suggested = { dropped: sg.dropped, added: sg.feeds.length };
      } catch {}
    }
    const show = await createShow(input);
    return c.json({ show, missing: missingForEnable(show), suggested: suggested ?? null }, 201);
  });
  app.get("/api/shows/:id", async (c) => {
    const show = await showOr404(c.req.param("id"));
    const s = await store.settings();
    return c.json({ show, missing: missingForEnable(show), episodes: await episodeCount(show.id), messages: await messageInfos(show.name, s), template: templateInfo(show) });
  });
  app.put("/api/shows/:id", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const current = await showOr404(c.req.param("id"));
    const choices = body.avatarId !== undefined && body.avatarId !== current.avatarId ? await loadChoices() : {};
    const show = await updateShow(current.id, withAvatarInfo(body, choices.avatars, current.engine));
    return c.json({ show, missing: missingForEnable(show), template: templateInfo(show) });
  });
  app.delete("/api/shows/:id", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { confirmName?: string };
    try {
      return c.json(await deleteShow(c.req.param("id"), body.confirmName));
    } catch (e) {
      if (e instanceof ActionError && e.needsConfirm) {
        const show = await showOr404(c.req.param("id"));
        return c.json({ error: e.message, needsConfirm: true, name: show.name, episodes: await episodeCount(show.id) }, 409);
      }
      throw e;
    }
  });
  app.post("/api/shows/:id/duplicate", async (c) => c.json({ show: await duplicateShow(c.req.param("id")) }, 201));
  app.post("/api/shows/:id/preview", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const show = merged(await showOr404(c.req.param("id")), body);
    const { news, writer } = services();
    try {
      return c.json({ preview: await previewScript(show, await store.settings(), { news, writer }) });
    } catch (e) {
      throw new ActionError(`The preview could not be made: ${e instanceof PlainError ? e.message : "an unexpected problem"}`, 400);
    }
  });
  app.get("/api/shows/:id/previews", async (c) => {
    await showOr404(c.req.param("id"));
    return c.json({ previews: await previews(c.req.param("id")) });
  });
  app.get("/api/shows/:id/prompt-versions", async (c) => {
    await showOr404(c.req.param("id"));
    return c.json({ versions: await promptVersions(c.req.param("id")) });
  });
  app.post("/api/shows/:id/prompt-versions/:n/restore", async (c) => c.json({ show: await restorePromptVersion(c.req.param("id"), Number(c.req.param("n"))) }));
  app.post("/api/shows/:id/prompt/reset", async (c) => c.json({ show: await resetPrompt(c.req.param("id")) }));
  app.post("/api/shows/:id/template/reset", async (c) => {
    const show = await resetTemplate(c.req.param("id"));
    return c.json({ show, template: templateInfo(show) });
  });
  app.post("/api/shows/:id/template/check", async (c) => {
    await showOr404(c.req.param("id"));
    const body = (await c.req.json().catch(() => ({}))) as { template?: string };
    return c.json(checkTemplate(String(body.template ?? "")));
  });
  app.post("/api/shows/:id/message-draft", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { which?: string; name?: string };
    const show = await showOr404(c.req.param("id"));
    const which = body.which === "signOff" ? "signOff" : "signOn";
    const name = String(body.name ?? show.name);
    const s = await store.settings();
    const names = await otherShowNames();
    return c.json({ which, inherited: s[which], otherNames: namesOtherShows(s[which], name, names), draft: draftMessage(s[which], name, names) });
  });
  app.get("/api/heygen/avatars", async (c) => {
    const r = await loadChoices();
    return r.error ? c.json({ error: r.error }, 502) : c.json({ avatars: r.avatars });
  });
  app.get("/api/heygen/voices", async (c) => {
    const r = await loadChoices();
    if (r.error) return c.json({ error: r.error }, 502);
    const lang = (c.req.query("language") || "").toLowerCase().slice(0, 2);
    return c.json({ voices: lang ? r.voices!.filter((v) => !v.language || v.language.toLowerCase().startsWith(lang)) : r.voices });
  });
  app.post("/api/shows/:id/background", async (c) => {
    const show = await showOr404(c.req.param("id"));
    try {
      const f = await uploadedFile(c);
      return c.json({ background: await saveBackground(f.bytes, { kind: "upload", name: f.name }, show.id) });
    } catch (e) {
      throw asAction(e);
    }
  });
  app.post("/api/shows/:id/background/link", async (c) => {
    const show = await showOr404(c.req.param("id"));
    const body = (await c.req.json().catch(() => ({}))) as { url?: string };
    try {
      return c.json({ background: await backgroundFromLink(String(body.url ?? ""), show.id) });
    } catch (e) {
      throw asAction(e);
    }
  });
  app.post("/api/shows/:id/background/reset", async (c) => {
    const show = await showOr404(c.req.param("id"));
    await resetShowBackground(show.id);
    return c.json({ show: await showOr404(show.id) });
  });
  app.get("/api/shows/:id/background/preview.png", async (c) => {
    const show = await showOr404(c.req.param("id"));
    const s = await store.settings();
    return png(c, await scenePng(await loadBackground(show.background ?? s.background), "wide"));
  });
  app.get("/api/shows/:id/framing", async (c) => {
    const show = await showOr404(c.req.param("id"));
    const avatarId = c.req.query("avatarId") || show.avatarId;
    let preview: string | undefined;
    try {
      preview = avatarId ? await services().heygen.lookPreview(avatarId) : undefined;
    } catch {}
    return c.json({
      avatarId,
      presets: (Object.keys(PRESETS) as PresetName[]).map((n) => ({ ...PRESETS[n], image: `/api/shows/${show.id}/framing/${n}.png` })),
      preview: preview ?? null,
    });
  });
  app.get("/api/shows/:id/framing/:file", async (c) => {
    const show = await showOr404(c.req.param("id"));
    const name = c.req.param("file").replace(/\.png$/, "");
    if (!(name in PRESETS)) return c.json({ error: "Unknown camera setting." }, 404);
    return png(c, await framingStill(name as PresetName, show.background ?? (await store.settings()).background));
  });

  // ---------- pages ----------
  // The show chooser is on the Dashboard; the old Shows address leads there.
  app.get("/shows", (c) => c.redirect("/#shows", 302));
  const newView = async (fields: ShowFields, extra: Partial<EditorView> = {}): Promise<EditorView> => {
    const s = await store.settings();
    return {
      show: fields,
      isNew: true,
      settings: s,
      missing: [],
      versions: [],
      previews: [],
      messages: await messageInfos(fields.name, s),
      episodes: 0,
      stamp: "new",
      ...extra,
    };
  };
  app.get("/shows/new", async (c) => {
    const blank = { ...parseFields({ name: "New show", prompt: NEW_SHOW_TEMPLATE }), name: "" };
    return c.html(<ShowEditorPage {...await newView(blank)} msg={c.req.query("msg")} kind={c.req.query("kind")} />);
  });
  app.post("/shows", async (c) => {
    const b = (await c.req.parseBody()) as Record<string, unknown>;
    let input: Record<string, unknown>;
    try {
      input = formFields(b);
      let note = "";
      const hasSources = (input.sources as unknown[]).length || (input.searchTerms as unknown[]).length;
      if (!hasSources && String(input.prompt ?? "").trim()) {
        try {
          const sg = await suggestSources(services().writer, services().news, String(input.prompt));
          input = { ...input, sources: sg.feeds, searchTerms: sg.terms.map((text) => ({ text, enabled: true })) };
          note = ` ${sg.feeds.length} suggested feed${sg.feeds.length === 1 ? "" : "s"} and ${sg.terms.length} search term${sg.terms.length === 1 ? "" : "s"} were added; check them below.${sg.dropped.length ? ` Left out because they could not be read: ${sg.dropped.join(", ")}.` : ""}`;
        } catch (e) {
          note = ` Sources could not be suggested (${e instanceof PlainError ? e.message : "no answer"}); add them below.`;
        }
      }
      const show = await createShow(input);
      return back(c, `/shows/${show.id}/settings`, `Show created, switched off for now.${note}`);
    } catch (e) {
      if (!(e instanceof ActionError)) throw e;
      const fields = { ...parseFields({ name: "x", prompt: "x" }), ...(input! ?? {}) } as ShowFields;
      return c.html(<ShowEditorPage {...await newView(fields, { unsaved: true })} msg={e.message} kind="err" />, 400);
    }
  });
  // The show interface. Its first tab: the show's episodes.
  app.get("/shows/:id", async (c) => {
    const show = await showOr404(c.req.param("id"));
    const runs = (await store.allRuns()).filter((r) => r.showId === show.id);
    const month = (await today()).slice(0, 7);
    const made = (await store.spendRuns()).filter((r) => r.showId === show.id && r.madeVideo && r.date.startsWith(month));
    return c.html(
      <ShowEpisodesPage
        show={await headOf(show)}
        runs={runs}
        settings={await store.settings()}
        monthCount={made.length}
        monthCost={made.reduce((a, r) => a + (r.video?.estimatedCost ?? 0), 0)}
        msg={c.req.query("msg")}
        kind={c.req.query("kind")}
      />,
    );
  });
  app.get("/shows/:id/audience", async (c) => {
    const show = await showOr404(c.req.param("id"));
    return c.html(<ShowAudiencePage show={await headOf(show)} audience={show.audience} promptMentions={promptHasAudience(show.prompt)} msg={c.req.query("msg")} kind={c.req.query("kind")} />);
  });
  app.post("/shows/:id/audience", async (c) => {
    const show = await showOr404(c.req.param("id"));
    const b = await c.req.parseBody();
    try {
      const saved = await updateShow(show.id, { audience: String(b.audience ?? "").replace(/\r\n/g, "\n") });
      return back(c, `/shows/${show.id}/audience`, saved.audience ? "Audience saved. Scripts are written for these viewers from the next run." : "Audience cleared. Scripts follow the subject prompt alone from the next run.");
    } catch (e) {
      if (e instanceof ActionError) return back(c, `/shows/${show.id}/audience`, e.message, "err");
      throw e;
    }
  });
  app.get("/shows/:id/humor", async (c) => {
    const show = await showOr404(c.req.param("id"));
    return c.html(<ShowHumorPage show={await headOf(show)} humor={show.humor} humorNotes={show.humorNotes} msg={c.req.query("msg")} kind={c.req.query("kind")} />);
  });
  app.post("/shows/:id/humor", async (c) => {
    const show = await showOr404(c.req.param("id"));
    const b = await c.req.parseBody();
    try {
      await updateShow(show.id, { humor: String(b.humor ?? ""), humorNotes: String(b.humorNotes ?? "").replace(/\r\n/g, "\n") });
      return back(c, `/shows/${show.id}/humor`, "Humor saved. It applies from the next run.");
    } catch (e) {
      if (e instanceof ActionError) return back(c, `/shows/${show.id}/humor`, e.message, "err");
      throw e;
    }
  });
  // The Settings tab: the show editor.
  app.get("/shows/:id/settings", async (c) => {
    const show = await showOr404(c.req.param("id"));
    return c.html(<ShowEditorPage {...await editorView(show)} msg={c.req.query("msg")} kind={c.req.query("kind")} />);
  });
  /** The editor again with the given (unsaved) values and a message. */
  const again = async (c: Context, show: Show, input: Record<string, unknown>, msg: string, kind: "ok" | "err", extra: Partial<EditorView> = {}, status: 200 | 400 = 200) => {
    let fields: ShowFields;
    try {
      fields = merged(show, input);
    } catch {
      const { id: _i, createdAt: _c, updatedAt: _u, deletedAt: _d, ...saved } = show;
      fields = { ...saved, ...input } as ShowFields;
    }
    return c.html(<ShowEditorPage {...await editorView(show, { unsaved: true, ...extra }, fields)} msg={msg} kind={kind} />, status);
  };
  app.post("/shows/:id", async (c) => {
    const show = await showOr404(c.req.param("id"));
    const b = (await c.req.parseBody()) as Record<string, unknown>;
    let input: Record<string, unknown> = {};
    try {
      input = formFields(b, show);
      const draft = c.req.query("draft");
      const clear = c.req.query("clear");
      if (draft === "signOn" || draft === "signOff") {
        const s = await store.settings();
        const text = draftMessage(s[draft], String(input.name || show.name), await otherShowNames());
        return again(c, show, { ...input, [draft]: text }, "Draft made from the global message with this show's name. It is used only once you press Save.", "ok");
      }
      if (clear === "signOn" || clear === "signOff")
        return again(c, show, { ...input, [clear]: "" }, "The message box is empty, so this show will use the global message once you press Save.", "ok");
      const choices = input.avatarId !== undefined && input.avatarId !== show.avatarId ? await loadChoices() : {};
      const saved = await updateShow(show.id, withAvatarInfo(input, choices.avatars, show.engine));
      const warnings = saved.template ? checkTemplate(saved.template).warnings : [];
      return back(
        c,
        `/shows/${show.id}/settings`,
        `Show saved. Changes apply from the next run; a run already under way keeps its settings.${warnings.length ? ` Note on your full instructions: ${warnings.join(" ")}` : ""}`,
      );
    } catch (e) {
      if (e instanceof ActionError) return again(c, show, input, e.message, "err", {}, 400);
      throw e;
    }
  });
  app.post("/shows/:id/enabled", async (c) => {
    const show = await showOr404(c.req.param("id"));
    const b = await c.req.parseBody();
    try {
      await updateShow(show.id, { enabled: b.enabled === "1" });
      return back(c, "/", `${show.name} is switched ${b.enabled === "1" ? "on" : "off"}.`);
    } catch (e) {
      if (e instanceof ActionError) return back(c, "/", e.message, "err");
      throw e;
    }
  });
  app.post("/shows/:id/preview", async (c) => {
    const show = await showOr404(c.req.param("id"));
    const b = (await c.req.parseBody()) as Record<string, unknown>;
    let input: Record<string, unknown> = {};
    try {
      input = formFields(b, show);
      const draft = merged(show, input);
      const { news, writer } = services();
      const preview = await previewScript(draft, await store.settings(), { news, writer });
      return again(c, show, input, "Preview ready below. Your changes are not saved yet.", "ok", { preview });
    } catch (e) {
      if (e instanceof ActionError) return again(c, show, input, e.message, "err", {}, 400);
      if (e instanceof PlainError) return again(c, show, input, `The preview could not be made: ${e.message}`, "err");
      throw e;
    }
  });
  app.post("/shows/:id/suggest-sources", async (c) => {
    const show = await showOr404(c.req.param("id"));
    const b = (await c.req.parseBody()) as Record<string, unknown>;
    let input: Record<string, unknown> = {};
    try {
      input = formFields(b, show);
      const sg = await suggestSources(services().writer, services().news, String(input.prompt || show.prompt), merged(show, input).ai.sources);
      const have = new Set((input.sources as ShowFields["sources"]).map((x) => x.url));
      const haveTerms = new Set((input.searchTerms as ShowFields["searchTerms"]).map((t) => t.text.toLowerCase()));
      const sources = [...(input.sources as ShowFields["sources"]), ...sg.feeds.filter((f) => !have.has(f.url))];
      const searchTerms = [...(input.searchTerms as ShowFields["searchTerms"]), ...sg.terms.filter((t) => !haveTerms.has(t.toLowerCase())).map((text) => ({ text, enabled: true }))];
      return again(c, show, { ...input, sources, searchTerms }, `Suggested ${sg.feeds.length} feed${sg.feeds.length === 1 ? "" : "s"} that could be read. Check them, then press Save.`, "ok", { dropped: sg.dropped });
    } catch (e) {
      if (e instanceof ActionError) return again(c, show, input, e.message, "err", {}, 400);
      if (e instanceof PlainError) return again(c, show, input, `Sources could not be suggested: ${e.message}`, "err");
      throw e;
    }
  });
  app.post("/shows/:id/duplicate", async (c) => {
    try {
      const copy = await duplicateShow(c.req.param("id"));
      return back(c, `/shows/${copy.id}/settings`, `Copy made. It is switched off until you switch it on.`);
    } catch (e) {
      if (e instanceof ActionError) return back(c, "/", e.message, "err");
      throw e;
    }
  });
  app.post("/shows/:id/delete", async (c) => {
    const id = c.req.param("id");
    const b = await c.req.parseBody();
    try {
      const { show, episodes } = await deleteShow(id, String(b.confirmName ?? ""));
      return back(c, "/", `${show.name} was deleted. Its ${episodes} episode${episodes === 1 ? "" : "s"} stay under All episodes.`);
    } catch (e) {
      if (e instanceof ActionError) return back(c, `/shows/${id}/settings`, e.message, "err");
      throw e;
    }
  });
  app.post("/shows/:id/prompt/restore/:n", async (c) => {
    const id = c.req.param("id");
    try {
      await restorePromptVersion(id, Number(c.req.param("n")));
      return back(c, `/shows/${id}/settings`, "That version of the prompt is back and saved.");
    } catch (e) {
      if (e instanceof ActionError) return back(c, `/shows/${id}/settings`, e.message, "err");
      throw e;
    }
  });
  app.post("/shows/:id/prompt/reset", async (c) => {
    const id = c.req.param("id");
    try {
      await resetPrompt(id);
      return back(c, `/shows/${id}/settings`, "The prompt is back to the original wording and saved.");
    } catch (e) {
      if (e instanceof ActionError) return back(c, `/shows/${id}/settings`, e.message, "err");
      throw e;
    }
  });
  app.post("/shows/:id/template/reset", async (c) => {
    const id = c.req.param("id");
    try {
      await resetTemplate(id);
      return back(c, `/shows/${id}/settings`, "The full instructions are back to the built-in ones and saved.");
    } catch (e) {
      if (e instanceof ActionError) return back(c, `/shows/${id}/settings`, e.message, "err");
      throw e;
    }
  });
  const bgPage = (id: string) => `/shows/${id}/settings`;
  app.post("/shows/:id/background", async (c) => {
    const show = await showOr404(c.req.param("id"));
    try {
      const f = await uploadedFile(c);
      await saveBackground(f.bytes, { kind: "upload", name: f.name }, show.id);
      return back(c, bgPage(show.id), "Background saved for this show. It is used from the next run.");
    } catch (e) {
      if (e instanceof BackgroundError || e instanceof ActionError) return back(c, bgPage(show.id), e.message, "err");
      throw e;
    }
  });
  app.post("/shows/:id/background/link", async (c) => {
    const show = await showOr404(c.req.param("id"));
    const b = await c.req.parseBody();
    try {
      await backgroundFromLink(String(b.url ?? "").trim(), show.id);
      return back(c, bgPage(show.id), "Background saved from the link for this show (the app keeps its own copy).");
    } catch (e) {
      if (e instanceof BackgroundError || e instanceof ActionError) return back(c, bgPage(show.id), e.message, "err");
      throw e;
    }
  });
  app.post("/shows/:id/background/reset", async (c) => {
    const show = await showOr404(c.req.param("id"));
    await resetShowBackground(show.id);
    return back(c, bgPage(show.id), "This show uses the global background again.");
  });
  app.get("/shows/:id/framing", async (c) => {
    const show = await showOr404(c.req.param("id"));
    const s = await store.settings();
    let preview: string | undefined;
    let previewNote: string | undefined;
    if (!show.avatarId) previewNote = "No avatar is chosen for this show yet, so an outline stands in for the presenter.";
    else {
      try {
        preview = await services().heygen.lookPreview(show.avatarId);
      } catch (e) {
        previewNote = `The presenter's preview picture could not be loaded (${e instanceof PlainError ? e.message : "HeyGen did not answer"}), so an outline stands in.`;
      }
    }
    return c.html(
      <FramingPage
        preview={preview}
        previewNote={previewNote}
        stamp={stampOf(show, s)}
        base={`/api/shows/${show.id}/framing`}
        back={{ href: `/shows/${show.id}/settings`, label: `${show.name}: settings` }}
        title={`Check framing: ${show.name}`}
      />,
    );
  });
}
