// The show interface (its Episodes, Audience, Humor and Settings tabs), the show editor and its script preview panel (IR-11, IR-12, IR-13).
import { raw } from "hono/html";
import type { Child } from "hono/jsx";
import type { AvatarCapability } from "../store";
import { MODE_LABEL } from "../heygen/presenter";
import { ACTIVE, STATUS_LABEL, MESSAGE_MAX, type RunSummary, type Settings } from "../types";
import { DEFAULT_FOOTAGE_PERCENT, DIRECTION_MAX, ENGINES, AI_PROVIDERS, HUMOR_LEVELS, MIN_STORIES_MAX, PRONUNCIATIONS_MAX, VOICE_ENGINES, SENTENCES_LIMIT, PROMPT_MAX, DEFAULT_SHOW_ID, type AiJob, type AiProvider, type HumorLevel, type Show, type ShowFields } from "../show-types";
import { JOB_LABEL, modelsNow, PROVIDERS } from "../services/ai-providers";
import { VOICE_ENGINE_LABEL } from "../heygen/voice";
import type { Choice } from "../services/types";
import { NEW_SHOW_TEMPLATE, PROMPT_EXAMPLE, PROMPT_GUIDANCE } from "../shows/defaultPrompt";
import { CATEGORY_LABEL, SOURCE_CATEGORIES, splitSources } from "../shows/catalog";
import type { PromptVersion, ScriptPreview } from "../shows/store";
import { Flash, Page, StoryAgeNote, Tabs, fmtDateTime } from "./layout";
import { EpisodeMenu, EpisodeTable } from "./pages";
import { AngledLookField } from "./video-look";
import { DEFAULT_MAX_SENTENCES, DEFAULT_MIN_SENTENCES, DEFAULT_TEMPLATE, MATERIAL_TEMPLATE, PLACEHOLDERS, SAFEGUARDS, TEMPLATE_MAX, TEMPLATE_RULES, WRITER_REQUEST_NOTE, audienceRule, checkTemplate, HUMOR_LIMITS } from "../pipeline/compose";

type Msg = { msg?: string; kind?: string };

/** One show on the Dashboard: when it runs next, its newest episode, and the stamp of its background picture. */
export type ShowRow = { show: Show; nextRun: string; last?: RunSummary; episodes: number; stamp: string };

export type ShowTab = "episodes" | "audience" | "humor" | "settings";

/** What the top of every page inside a show needs: which show, whether it is on, and when it runs next. */
export type ShowHead = { id: string; name: string; enabled: boolean; avatarPreview?: string; nextRun?: string };

/**
 * The show interface: one show's name and state, then its four tabs. Everything about a single show
 * lives under here; the Dashboard is the way in.
 */
export function ShowFrame(p: { show: ShowHead; tab: ShowTab; refresh?: number; sub?: string; actions?: Child; children: Child }) {
  const s = p.show;
  const at = `/shows/${s.id}`;
  return (
    <Page title={`${s.name}: ${TAB_LABEL[p.tab]}`} nav="dashboard" refresh={p.refresh}>
      <p>
        <a href="/#shows">← Dashboard</a>
      </p>
      <div class="head">
        <div class="row">
          {s.avatarPreview ? <img src={s.avatarPreview} alt="" width="48" height="48" style="border-radius:50%;object-fit:cover" /> : null}
          <div>
            <h1 data-testid="show-name">{s.name}</h1>
            <p class="sub">
              <span class={`badge ${s.enabled ? "b-ok" : "b-muted"}`} data-testid="show-state">
                {s.enabled ? "Switched on" : "Switched off"}
              </span>
              {s.enabled && s.nextRun && s.nextRun !== "off" ? ` Next run ${s.nextRun}.` : ""}
              {p.sub ? ` ${p.sub}` : ""}
            </p>
          </div>
        </div>
        {p.actions ?? null}
      </div>
      <Tabs
        label={`${s.name} sections`}
        current={p.tab}
        tabs={[
          { key: "episodes", href: at, label: TAB_LABEL.episodes },
          { key: "audience", href: `${at}/audience`, label: TAB_LABEL.audience },
          { key: "humor", href: `${at}/humor`, label: TAB_LABEL.humor },
          { key: "settings", href: `${at}/settings`, label: TAB_LABEL.settings },
        ]}
      />
      {p.children}
    </Page>
  );
}

const TAB_LABEL: Record<ShowTab, string> = { episodes: "Episodes", audience: "Audience", humor: "Humor", settings: "Settings" };

/** A show's Episodes tab: its episodes, newest first, and Run now for this show alone. */
export function ShowEpisodesPage(p: { show: ShowHead; runs: RunSummary[]; settings: Settings; monthCount: number; monthCost: number } & Msg) {
  const active = p.runs.some((r) => ACTIVE.includes(r.status));
  return (
    <ShowFrame
      show={p.show}
      tab="episodes"
      refresh={active ? 10 : undefined}
      sub={`Posting: ${p.settings.preview ? "waits for your approval" : "automatic"}.`}
      actions={
        <form method="post" action="/run-now" class="row">
          <input type="hidden" name="showId" value={p.show.id} />
          <input type="hidden" name="from" value={p.show.id} />
          <label class="check small" style="margin:0" title="Stop for your approval after the stories, the script, the video clips and the pictures, before anything is sent to HeyGen">
            <input type="checkbox" name="stepByStep" value="1" data-testid="step-by-step" /> Step by step
          </label>
          <button class="btn primary" type="submit" data-testid="run-now">
            Run now
          </button>
        </form>
      }
    >
      <Flash msg={p.msg} kind={p.kind} />
      <p class="muted small" data-testid="show-month">
        This month: {p.monthCount} video{p.monthCount === 1 ? "" : "s"} made for this show, estimated cost ${p.monthCost.toFixed(2)}.
      </p>
      <div class="card" style="padding:4px 16px">
        {p.runs.length === 0 ? <p data-testid="empty">No episodes yet for this show. Press Run now to make the first one.</p> : <EpisodeTable runs={p.runs} showColumn={false} />}
      </div>
      {p.runs.length ? <p class="small muted">Right-click an episode to post its video or delete it.</p> : null}
      <EpisodeMenu />
    </ShowFrame>
  );
}

/** A show's Audience tab: who watches it, in the owner's words. The writer is told to write for them. */
export function ShowAudiencePage(p: { show: ShowHead; audience: string; promptMentions: boolean } & Msg) {
  const example = audienceRule("curious adults who follow space news but are not scientists");
  return (
    <ShowFrame show={p.show} tab="audience">
      <Flash msg={p.msg} kind={p.kind} />
      <form method="post" action={`/shows/${p.show.id}/audience`}>
        <section class="card" aria-labelledby="h-audience">
          <h2 id="h-audience">Who watches this show</h2>
          <p class="small">
            Describe the viewers: who they are, what they already know, and what they want from the show. Each episode's script is written for them, so the writer
            explains what they would not know and skips what they would find obvious.
          </p>
          <label for="audience">Audience</label>
          <textarea id="audience" name="audience" maxlength={DIRECTION_MAX} style="min-height:160px" data-testid="audience" placeholder="For example: curious adults who follow space news but are not scientists.">
            {p.audience}
          </textarea>
          <p class="hint">At most {DIRECTION_MAX.toLocaleString("en-US")} characters. Leave empty to say nothing about the audience beyond what the subject prompt says.</p>
          {p.promptMentions ? (
            <p class="notice warn small" data-testid="audience-in-prompt">
              This show's subject prompt (on the Settings tab) also describes an audience. Both are sent to the writer; keep them in agreement, or take the line out of the
              subject prompt.
            </p>
          ) : null}
          <p class="small">The writer gets it as a line like this, after the show's instructions:</p>
          <pre class="desc small fixed">{example}</pre>
          <div class="row" style="margin-top:12px">
            <button class="btn primary" type="submit" data-testid="save-audience">
              Save
            </button>
          </div>
        </section>
      </form>
    </ShowFrame>
  );
}

export const HUMOR_LABEL: Record<HumorLevel, { name: string; what: string }> = {
  "": { name: "Not set", what: "Nothing is said about humor; the subject prompt's tone decides." },
  none: { name: "None", what: "No jokes, puns or wry remarks. Every story is told straight." },
  light: { name: "Light", what: "At most one gentle, good-natured remark in the whole script." },
  moderate: { name: "Moderate", what: "A witty line or a wry aside in about half of the stories." },
  strong: { name: "Strong", what: "A joke, pun or playful turn of phrase in most stories, like a comedy news desk." },
};

/** A show's Humor tab: how much humor its scripts have, and what kind. */
export function ShowHumorPage(p: { show: ShowHead; humor: HumorLevel; humorNotes: string } & Msg) {
  return (
    <ShowFrame show={p.show} tab="humor">
      <Flash msg={p.msg} kind={p.kind} />
      <form method="post" action={`/shows/${p.show.id}/humor`}>
        <section class="card" aria-labelledby="h-humor">
          <h2 id="h-humor">How much humor</h2>
          <fieldset style="border:0;padding:0;margin:0" data-testid="humor-levels">
            <legend class="small">How funny this show's scripts are.</legend>
            {HUMOR_LEVELS.map((level) => (
              <label class="check" style="align-items:flex-start;font-weight:400">
                <input type="radio" name="humor" value={level} checked={level === p.humor} style="margin-top:2px;flex:none" />
                <span>
                  <strong>{HUMOR_LABEL[level].name}</strong>
                  <br />
                  <span class="muted small">{HUMOR_LABEL[level].what}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <label for="humorNotes">Kind of humor (optional)</label>
          <textarea id="humorNotes" name="humorNotes" maxlength={DIRECTION_MAX} style="min-height:120px" data-testid="humor-notes" placeholder="For example: dry and deadpan, fond of puns, never sarcastic about people.">
            {p.humorNotes}
          </textarea>
          <p class="hint">
            At most {DIRECTION_MAX.toLocaleString("en-US")} characters. Describe the style you want, and anything to stay away from. Not used when the level is None.
          </p>
          <p class="small fixed" data-testid="humor-limits">
            <strong>Whatever you choose:</strong> {HUMOR_LIMITS}
          </p>
          <div class="row" style="margin-top:12px">
            <button class="btn primary" type="submit" data-testid="save-humor">
              Save
            </button>
          </div>
        </section>
      </form>
    </ShowFrame>
  );
}

export const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** A one-line idea of the subject: the prompt's first line, shortened. */
export function summaryOf(prompt: string) {
  const first = prompt.split(/\r?\n/).find((l) => l.trim()) ?? "";
  return first.length > 110 ? `${first.slice(0, 107)}…` : first;
}

export type MessageInfo = { inherited: string; otherNames: string[]; draft?: string };

export type EditorView = {
  show: ShowFields & { id?: string };
  isNew: boolean;
  settings: Settings;
  avatars?: Choice[];
  voices?: Choice[];
  choicesError?: string;
  missing: string[];
  versions: PromptVersion[];
  previews: ScriptPreview[];
  preview?: ScriptPreview;
  previewError?: string;
  messages: { signOn: MessageInfo; signOff: MessageInfo };
  episodes: number;
  /** The values on the page are not saved yet (after a preview, a draft or suggested sources). */
  unsaved?: boolean;
  dropped?: string[];
  stamp: string;
  /** Which AI services have a saved key, so a job set to one without a key says so. */
  aiKeys?: Partial<Record<AiProvider, boolean>>;
  /** When the show runs next, for the heading. */
  nextRun?: string;
  /** How this show's avatar is placed over the room, and whether its framing was checked. */
  capability?: AvatarCapability;
} & Msg;

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/**
 * A show's news sources: the built-in publications grouped by kind, each with a switch, and the show's
 * own feeds in a group of their own. A search box and filter chips narrow the list in the browser;
 * rows that are filtered out are still part of the form, so saving never drops them.
 */
function SourcesPanel({ show }: { show: ShowFields }) {
  const { builtIn, own } = splitSources(show.sources);
  // A built-in feed the show has saved but switched off shows as off; it needs no row of its own.
  const builtOn = builtIn.filter((s) => s.enabled).length;
  const ownOn = own.filter((s) => s.enabled).length;
  const blank = 3;
  const counts = { all: builtIn.length + own.length, on: builtOn + ownOn, off: builtIn.length + own.length - builtOn - ownOn, own: own.length };
  return (
    <div data-testid="sources-panel" id="sources-panel">
      <div class="src-head">
        <p class="sub" style="margin:0" data-testid="sources-lede">
          <span id="src-built-on">{builtOn}</span> of {builtIn.length} built-in publications are on
          {own.length ? (
            <>
              , plus <span id="src-own-on">{ownOn}</span> of {own.length} of this show's own
            </>
          ) : null}
          . Switch any off and it is never read. Only stories from the last 24 hours are used.
        </p>
      </div>
      <input type="search" id="src-search" placeholder="Find a publication" aria-label="Find a publication" autocomplete="off" style="width:100%;padding:9px 10px;border:1px solid #b8c0cc;border-radius:8px;font:inherit;margin-top:12px" data-testid="sources-search" />
      <div class="chips" role="group" aria-label="Show" data-testid="sources-filters">
        {(
          [
            ["all", "All"],
            ["on", "On"],
            ["off", "Off"],
            ["own", "This show's own"],
          ] as const
        ).map(([id, label]) => (
          <button type="button" class="chip" aria-pressed={id === "all" ? "true" : "false"} data-filter={id} data-testid={`sources-filter-${id}`}>
            {label} ·&nbsp;<span data-count={id}>{counts[id]}</span>
          </button>
        ))}
      </div>
      <p class="muted" id="src-none" hidden style="margin-top:16px">
        Nothing matches. Try another word or a different filter.
      </p>
      <div class="cards-2">
        <div class="rec" data-group="own" data-testid="sources-own-card">
          <div class="row">
            <h3>
              <GroupToggle title="This show's own" />
            </h3>
            <span class="pill accent">
              {own.length} source{own.length === 1 ? "" : "s"}
            </span>
          </div>
          <ul class="rows" data-testid="source-rows">
            {own.map((r, i) => (
              <li class="row-item" data-src data-own data-text={`${r.name} ${hostOf(r.url)}`.toLowerCase()} data-testid="own-source">
                <span class="srctile" aria-hidden="true">
                  {r.name.trim()[0]?.toUpperCase() ?? "?"}
                </span>
                <div class="grow">
                  <div class="name">{r.name}</div>
                  <div class="muted small">A feed you added · {hostOf(r.url)}</div>
                </div>
                <details>
                  <summary aria-label={`Edit ${r.name}`}>Edit</summary>
                  <div class="edit">
                    <label for={`src_name_${i}`}>Outlet name</label>
                    <input type="text" id={`src_name_${i}`} name={`src_name_${i}`} value={r.name} />
                    <label for={`src_url_${i}`}>Feed address</label>
                    <input type="text" inputmode="url" id={`src_url_${i}`} name={`src_url_${i}`} value={r.url} placeholder="https://…" />
                    <p class="hint">Clear both boxes to remove this source when you save.</p>
                  </div>
                </details>
                <input type="checkbox" class="switch" name={`src_on_${i}`} value="1" checked={r.enabled} aria-label={`${r.name} on`} />
              </li>
            ))}
            <li class="row-item" data-add>
              <details open={own.length === 0}>
                <summary data-testid="add-source">Add a source</summary>
                <div class="edit" style="padding-left:0">
                  <p class="hint" style="margin-top:0">A news feed (RSS or Atom) of your own. It is switched on when you save.</p>
                  {Array.from({ length: blank }, (_, k) => {
                    const i = own.length + k;
                    return (
                      <div class="row" style="margin-top:6px">
                        <input type="hidden" name={`src_on_${i}`} value="1" />
                        <input type="text" name={`src_name_${i}`} value="" aria-label={`New source ${k + 1} name`} placeholder="Outlet name" style="flex:1;min-width:120px" />
                        <input type="text" inputmode="url" name={`src_url_${i}`} value="" aria-label={`New source ${k + 1} feed address`} placeholder="https://…" style="flex:2;min-width:180px" />
                      </div>
                    );
                  })}
                </div>
              </details>
            </li>
          </ul>
        </div>
        {SOURCE_CATEGORIES.map((cat) => {
          const items = builtIn.filter((s) => s.category === cat);
          if (!items.length) return null;
          return (
            <div class="rec" data-group={cat} data-testid={`sources-${cat}-card`}>
              <div class="row">
                <h3>
                  <GroupToggle title={CATEGORY_LABEL[cat]} />
                </h3>
                <span class="pill">
                  <span data-group-on>{items.filter((s) => s.enabled).length}</span>&nbsp;of {items.length} on
                </span>
              </div>
              <ul class="rows">
                {items.map((s) => (
                  <li class="row-item" data-src data-text={`${s.name} ${s.description}`.toLowerCase()} data-testid={`source-${s.id}`}>
                    <span class={`srctile t-${s.category}`} aria-hidden="true">
                      {s.name[0]}
                    </span>
                    <div class="grow">
                      <div class="name">{s.name}</div>
                      <div class="muted small" title={s.description}>
                        {s.description}
                      </div>
                    </div>
                    <input type="checkbox" class="switch" name={`cat_${s.id}`} value="1" checked={s.enabled} aria-label={`${s.name} on`} />
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** How the voice speaks this show's scripts: HeyGen's voice settings (src/heygen/voice.ts). */
function VoiceDelivery({ v }: { v: EditorView }) {
  const voice = v.show.voice ?? { speed: 1, volume: 1, locale: "", engine: "" as const, model: "", expressiveness: null, stability: null };
  const num = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));
  return (
    <section class="card" aria-labelledby="h-voice" data-panel="presenter" data-testid="voice-delivery">
      <h2 id="h-voice">Voice delivery</h2>
      <p class="small">
        How HeyGen speaks this show's scripts. Left as they are (speed 1, volume 1, the rest empty), nothing is sent about the voice and it speaks as it comes.
        Changing anything here makes the saved sign-on and sign-off clips again on the next run.
      </p>
      <div class="row" style="align-items:flex-start">
        <div>
          <label for="voice_speed">Speed</label>
          <input id="voice_speed" name="voice_speed" type="number" min="0.5" max="1.5" step="0.05" value={String(voice.speed)} style="max-width:8em" data-testid="voice-speed" />
        </div>
        <div>
          <label for="voice_volume">Volume</label>
          <input id="voice_volume" name="voice_volume" type="number" min="0" max="1" step="0.05" value={String(voice.volume)} style="max-width:8em" />
        </div>
        <div>
          <label for="voice_locale">Accent (optional)</label>
          <input id="voice_locale" name="voice_locale" type="text" value={voice.locale} placeholder="en-US" style="max-width:10em" autocomplete="off" />
        </div>
      </div>
      <p class="hint">
        Speed from 0.5 to 1.5; 1 is the voice's own pace. The script's length follows it: the global speaking pace ({v.settings.wordsPerMinute} words a minute) is
        multiplied by this speed, so a faster voice gets more words and the video still runs 1 to 5 minutes. Volume from 0 to 1. The accent changes only how the
        words sound, such as en-GB; empty keeps the voice's own, and HeyGen refuses one the voice does not have.
      </p>
      <div class="row" style="align-items:flex-start">
        <div>
          <label for="voice_engine">Voice engine</label>
          <select id="voice_engine" name="voice_engine" style="width:auto" data-testid="voice-engine">
            <option value="" selected={!voice.engine}>
              Let HeyGen choose
            </option>
            {VOICE_ENGINES.filter((e) => e).map((e) => (
              <option value={e} selected={e === voice.engine}>
                {VOICE_ENGINE_LABEL[e as keyof typeof VOICE_ENGINE_LABEL]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label for="voice_model">Engine model (optional)</label>
          <input id="voice_model" name="voice_model" type="text" value={voice.model} placeholder="heygen-voice-1" style="max-width:14em" autocomplete="off" spellcheck={false} />
        </div>
        <div>
          <label for="voice_expressiveness">Expressiveness</label>
          <input id="voice_expressiveness" name="voice_expressiveness" type="number" min="0" max="1" step="0.05" value={num(voice.expressiveness)} placeholder="–" style="max-width:8em" />
        </div>
        <div>
          <label for="voice_stability">Stability</label>
          <input id="voice_stability" name="voice_stability" type="number" min="0" max="1" step="0.05" value={num(voice.stability)} placeholder="–" style="max-width:8em" />
        </div>
      </div>
      <p class="hint">
        The engine is the technology behind the voice, and it has to be the one this voice works with: HeyGen refuses the video when it is not, so leave it on
        "Let HeyGen choose" unless you know it. Expressiveness (0 to 1) is used only with HeyGen Voice; stability (0 to 1) only with ElevenLabs and Fish. Empty
        boxes leave the value to HeyGen.
      </p>
    </section>
  );
}

/** The show's own words and how the voice says them, and the switch for the HeyGen workspace glossary. */
function Pronunciations({ v }: { v: EditorView }) {
  const rows = [...(v.show.pronunciations ?? []), ...Array.from({ length: 3 }, () => ({ term: "", say: "" }))];
  return (
    <section class="card" aria-labelledby="h-pron" data-panel="presenter" data-testid="pronunciations">
      <h2 id="h-pron">Pronunciation</h2>
      <p class="small">
        Words the voice should say in a set way in this show: a name, a company, an abbreviation. Write the word as it appears in scripts, and beside it how to
        say it, spelled the way it sounds. Whatever the capitals, the whole word is replaced in what is sent to the voice, in stories, the sign-on and the
        sign-off. The script you see, the headlines on screen and the YouTube description keep the real spelling.
      </p>
      <input type="hidden" name="pron_present" value="1" />
      <table class="list" data-testid="pronunciation-rows">
        <thead>
          <tr>
            <th scope="col">Word in the script</th>
            <th scope="col">Said as</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr>
              <td data-label="Word in the script">
                <input type="text" name={`pron_term_${i}`} value={r.term} maxlength={80} aria-label={`Pronunciation ${i + 1}: the word`} placeholder={i === rows.length - 3 ? "Nvidia" : ""} autocomplete="off" />
              </td>
              <td data-label="Said as">
                <input type="text" name={`pron_say_${i}`} value={r.say} maxlength={120} aria-label={`Pronunciation ${i + 1}: how it is said`} placeholder={i === rows.length - 3 ? "en-VID-ee-uh" : ""} autocomplete="off" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p class="hint">Clear a line to remove it. Save, then three more empty lines appear. At most {PRONUNCIATIONS_MAX} words.</p>
      <label class="check">
        <input type="checkbox" name="heygenGlossary" value="1" checked={Boolean(v.show.heygenGlossary)} data-testid="heygen-glossary" /> Also use the pronunciation glossary kept in my HeyGen workspace
      </label>
      <p class="hint">
        HeyGen keeps one glossary for the whole workspace (in HeyGen, under Brand), the same for every show, so the list above is the place for what differs by
        show. Switched on, HeyGen applies its glossary as well; if the workspace has none, the episode says so and is made without it.
      </p>
    </section>
  );
}

/** The sections the show's Settings tab is split into, in order. Every section is part of the one form. */
export const SETTINGS_SECTIONS = [
  ["subject", "Subject"],
  ["sources", "News sources"],
  ["writing", "Writing"],
  ["presenter", "Presenter"],
  ["look", "Look"],
  ["publish", "Publishing"],
] as const;

/**
 * The AI service and model one job of this show uses. The model box offers the service's models and
 * also takes any model name typed in; empty means the service's default.
 */
function AiPicker({ v, job, what }: { v: EditorView; job: AiJob; what: string }) {
  // Values a refused save sends back may not be a known service: fall back to the first one.
  const given = v.show.ai?.[job];
  const choice = { provider: given && given.provider in PROVIDERS ? given.provider : ("anthropic" as const), model: String(given?.model ?? "") };
  const info = PROVIDERS[choice.provider];
  const noKey = v.aiKeys ? !v.aiKeys[choice.provider] : false;
  return (
    <div class="fixed" data-ai-job={job} data-testid={`ai-${job}`} style="margin-top:16px">
      <strong>AI service and model for {JOB_LABEL[job]}</strong>
      <div class="small muted">{what}</div>
      <div class="row" style="align-items:flex-start">
        <div>
          <label for={`ai_${job}_provider`}>AI service</label>
          <select id={`ai_${job}_provider`} name={`ai_${job}_provider`} data-ai-provider style="width:auto">
            {AI_PROVIDERS.map((p) => (
              <option value={p} selected={p === choice.provider}>
                {PROVIDERS[p].label}
              </option>
            ))}
          </select>
        </div>
        <div style="flex:1;min-width:220px">
          <label for={`ai_${job}_model`}>Model</label>
          <input type="text" id={`ai_${job}_model`} name={`ai_${job}_model`} value={choice.model} list={`ai_${job}_models`} placeholder={`Default: ${info.defaultModel()}`} autocomplete="off" spellcheck={false} data-ai-model />
          <datalist id={`ai_${job}_models`}>
            {modelsNow(choice.provider).map((m) => (
              <option value={m} />
            ))}
          </datalist>
        </div>
      </div>
      <p class="hint">
        Pick from the list or type a model's name. Leave it empty to use the service's default, <span data-ai-default>{info.defaultModel()}</span>.{" "}
        <span data-ai-live class="muted"></span>
      </p>
      <p class="notice warn small" data-ai-nokey hidden={!noKey} style="margin-bottom:0">
        No <span data-ai-name>{info.label}</span> key is saved, so this job cannot run with it yet. Add the key under Service keys in the global <a href="/settings">Settings</a>.
      </p>
    </div>
  );
}

/** Switching between the sections of the Settings tab. Without it every section simply shows, one under the other. */
const SETTINGS_TABS_SCRIPT = `
(function () {
  var nav = document.getElementById("settings-tabs"); if (!nav) return;
  var links = [].slice.call(nav.querySelectorAll("[data-tab]"));
  var panels = [].slice.call(document.querySelectorAll("[data-panel]"));
  var names = links.map(function (a) { return a.getAttribute("data-tab"); });
  var key = "show-settings-tab:" + nav.getAttribute("data-show");
  function show(name, quiet) {
    if (names.indexOf(name) < 0) name = names[0];
    panels.forEach(function (p) { p.hidden = p.getAttribute("data-panel") !== name; });
    links.forEach(function (a) { if (a.getAttribute("data-tab") === name) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    try { sessionStorage.setItem(key, name); } catch (e) {}
    if (!quiet && history.replaceState) history.replaceState(null, "", "#tab-" + name);
  }
  function fromHash() {
    var h = (location.hash || "").slice(1);
    if (h.indexOf("tab-") === 0) return h.slice(4);
    var el = h && document.getElementById(h), panel = el && el.closest && el.closest("[data-panel]");
    return panel ? panel.getAttribute("data-panel") : "";
  }
  var kept = ""; try { kept = sessionStorage.getItem(key) || ""; } catch (e) {}
  show(fromHash() || kept, true);
  links.forEach(function (a) { a.addEventListener("click", function (e) { e.preventDefault(); show(a.getAttribute("data-tab")); }); });
  window.addEventListener("hashchange", function () { var n = fromHash(); if (n) show(n, true); });
  // A box the browser refuses (an empty name, say) may sit on a hidden section: show that section.
  var form = document.getElementById("show-form");
  if (form) form.addEventListener("invalid", function (e) { var p = e.target.closest && e.target.closest("[data-panel]"); if (p && p.hidden) show(p.getAttribute("data-panel")); }, true);
})();
`;

/** Fills each model list from the chosen service (live when its key is saved) and follows a change of service. */
const AI_PICKER_SCRIPT = `
(function () {
  [].forEach.call(document.querySelectorAll("[data-ai-job]"), function (box) {
    var sel = box.querySelector("[data-ai-provider]"), model = box.querySelector("[data-ai-model]"), list = box.querySelector("datalist");
    var def = box.querySelector("[data-ai-default]"), live = box.querySelector("[data-ai-live]"), nokey = box.querySelector("[data-ai-nokey]"), name = box.querySelector("[data-ai-name]");
    function load(changed) {
      var provider = sel.value;
      if (changed) { model.value = ""; live.textContent = "Fetching the list of models…"; }
      fetch("/api/ai/models?provider=" + encodeURIComponent(provider), { headers: { accept: "application/json" } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d || sel.value !== provider) return;
          list.textContent = "";
          d.models.forEach(function (m) { var o = document.createElement("option"); o.value = m; list.appendChild(o); });
          def.textContent = d.defaultModel; model.placeholder = "Default: " + d.defaultModel;
          name.textContent = d.label; nokey.hidden = d.keySaved;
          live.textContent = d.live ? "The list comes live from " + d.label + "." : "This is a short built-in list; the full one shows once the key is saved and the service answers.";
        })
        .catch(function () { live.textContent = ""; });
    }
    sel.addEventListener("change", function () { load(true); });
    load(false);
  });
})();
`;

/** A group's title as a button: it switches every feed in the group on, or all of them off when they are all on. */
const GroupToggle = ({ title }: { title: string }) => (
  <button type="button" class="group-toggle" data-toggle-group title={`Switch every feed in ${title} on or off`} data-testid="group-toggle">
    {title}
  </button>
);

/** Searching, filtering and the live counts of the sources panel. Without it every row simply shows. */
const SOURCES_SCRIPT = `
(function () {
  var panel = document.getElementById("sources-panel"); if (!panel) return;
  var search = document.getElementById("src-search"), none = document.getElementById("src-none");
  var rows = [].slice.call(panel.querySelectorAll("[data-src]")), mode = "all";
  var sw = function (li) { return li.querySelector("input.switch"); };
  function apply() {
    var q = (search.value || "").trim().toLowerCase(), any = false;
    var n = { all: rows.length, on: 0, off: 0, own: 0 }, builtOn = 0, ownOn = 0;
    rows.forEach(function (li) {
      var on = sw(li).checked, own = li.hasAttribute("data-own");
      n[on ? "on" : "off"]++; if (own) n.own++;
      if (on) { if (own) ownOn++; else builtOn++; }
      var show = (!q || li.getAttribute("data-text").indexOf(q) >= 0) && (mode === "all" || (mode === "on" && on) || (mode === "off" && !on) || (mode === "own" && own));
      li.hidden = !show; if (show) any = true;
    });
    [].forEach.call(panel.querySelectorAll("[data-group]"), function (g) {
      var mine = [].slice.call(g.querySelectorAll("[data-src]"));
      var c = g.querySelector("[data-group-on]"); if (c) c.textContent = mine.filter(function (li) { return sw(li).checked; }).length;
      var add = g.querySelector("[data-add]"), plain = !q && mode === "all";
      if (add) add.hidden = !plain && mode !== "own";
      g.hidden = !mine.some(function (li) { return !li.hidden; }) && !(add && !add.hidden);
    });
    [].forEach.call(panel.querySelectorAll("[data-count]"), function (c) { c.textContent = n[c.getAttribute("data-count")]; });
    var b = document.getElementById("src-built-on"), o = document.getElementById("src-own-on");
    if (b) b.textContent = builtOn; if (o) o.textContent = ownOn;
    none.hidden = any || mode === "own";
  }
  search.addEventListener("input", function (e) { e.stopPropagation(); apply(); });
  search.addEventListener("keydown", function (e) { if (e.key === "Enter") e.preventDefault(); });
  [].forEach.call(panel.querySelectorAll("[data-filter]"), function (b) {
    b.addEventListener("click", function () {
      mode = b.getAttribute("data-filter");
      [].forEach.call(panel.querySelectorAll("[data-filter]"), function (x) { x.setAttribute("aria-pressed", x === b ? "true" : "false"); });
      apply();
    });
  });
  panel.addEventListener("change", function (e) { if (e.target.classList && e.target.classList.contains("switch")) apply(); });
  [].forEach.call(panel.querySelectorAll("[data-toggle-group]"), function (b) {
    b.addEventListener("click", function () {
      var boxes = [].map.call(b.closest("[data-group]").querySelectorAll("[data-src]"), sw);
      if (!boxes.length) return;
      var on = !boxes.every(function (x) { return x.checked; });
      boxes.forEach(function (x) { x.checked = on; });
      apply();
      // Tell the form its values changed, so the unsaved-changes note shows.
      boxes[0].dispatchEvent(new Event("input", { bubbles: true }));
    });
  });
})();
`;

function TermRows({ show }: { show: ShowFields }) {
  const rows = [...show.searchTerms, ...Array.from({ length: 2 }, () => ({ text: "", enabled: true }))];
  return (
    <div>
      {rows.map((t, i) => (
        <div class="row" style="margin-top:6px">
          <input type="checkbox" name={`term_on_${i}`} value="1" checked={t.enabled} aria-label={`Use search term ${i + 1}`} />
          <input type="text" name={`term_${i}`} value={t.text} aria-label={`Search term ${i + 1}`} style="flex:1" />
        </div>
      ))}
    </div>
  );
}

function MessageField({ name, label, value, info, showName, at }: { name: "signOn" | "signOff"; label: string; value: string; info: MessageInfo; showName: string; /** The address the show form saves to. */ at: string }) {
  const warn = !value && info.otherNames.length > 0;
  return (
    <>
      <label for={name}>{label}</label>
      <textarea id={name} name={name} maxlength={MESSAGE_MAX} style="min-height:70px" placeholder={info.inherited} data-testid={`show-${name}`}>
        {value}
      </textarea>
      <p class="hint">
        {value ? "This show's own message, spoken word for word." : <>Empty: this show uses the global message from the global Settings: “{info.inherited}”</>} At most {MESSAGE_MAX}{" "}
        characters.
      </p>
      {warn ? (
        <div class="notice warn small" data-testid={`warn-${name}`}>
          The global {label.toLowerCase()} names {info.otherNames.join(" and ")}, so it probably does not fit {showName || "this show"}.{" "}
          <button class="btn" type="submit" formaction={`${at}?draft=${name}`} formnovalidate data-testid={`draft-${name}`}>
            Make a draft for this show
          </button>
        </div>
      ) : null}
      {value ? (
        <button class="btn" type="submit" formaction={`${at}?clear=${name}`} formnovalidate data-testid={`reset-show-${name}`}>
          Reset to the global message
        </button>
      ) : null}
    </>
  );
}

function AvatarPicker({ v }: { v: EditorView }) {
  const s = v.show;
  if (!v.avatars?.length)
    return (
      <>
        <label for="avatarId">Avatar ID</label>
        <input id="avatarId" name="avatarId" type="text" value={s.avatarId} />
      </>
    );
  return (
    <fieldset style="border:0;padding:0;margin:12px 0 0">
      <legend style="font-weight:600">Avatar and look</legend>
      <div class="avatars" data-testid="avatar-choices">
        {s.avatarId && !v.avatars.some((a) => a.id === s.avatarId) ? (
          <label class="avatar">
            <input type="radio" name="avatarId" value={s.avatarId} checked /> {s.avatarId} (current)
          </label>
        ) : null}
        {v.avatars.map((a) => (
          <label class="avatar" title={a.name}>
            <input type="radio" name="avatarId" value={a.id} checked={a.id === s.avatarId} data-voice={a.defaultVoiceId ?? ""} />
            {a.preview ? <img src={a.preview} alt="" width="72" height="72" loading="lazy" /> : null}
            <span class="small">
              {a.name}
              {a.type ? <span class="muted"> · {a.type.replace(/_/g, " ")}</span> : null}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function VoicePicker({ v }: { v: EditorView }) {
  const s = v.show;
  const paired = v.avatars?.find((a) => a.id === s.avatarId)?.defaultVoiceId;
  if (!v.voices?.length)
    return (
      <>
        <label for="voiceId">Voice ID</label>
        <input id="voiceId" name="voiceId" type="text" value={s.voiceId} />
      </>
    );
  const english = v.voices.filter((x) => !x.language || /^en/i.test(x.language) || /english/i.test(x.language));
  const list = english.length ? english : v.voices;
  return (
    <>
      <label for="voiceId">Voice</label>
      <select id="voiceId" name="voiceId" data-testid="voice-select">
        <option value="">Choose…</option>
        {s.voiceId && !list.some((o) => o.id === s.voiceId) ? (
          <option value={s.voiceId} selected>
            {s.voiceId} (current)
          </option>
        ) : null}
        {list.map((o) => (
          <option value={o.id} selected={o.id === s.voiceId} data-sample={o.sample ?? ""}>
            {o.name}
            {o.detail ? ` (${o.detail})` : ""}
            {o.id === paired ? " – suggested for this avatar" : ""}
          </option>
        ))}
      </select>
      <p class="hint">
        Voices in the show's language (English). Choosing an avatar picks its own voice when HeyGen pairs one; you can pick any other.{" "}
        <audio id="voice-sample" controls preload="none" src={list.find((o) => o.id === s.voiceId)?.sample || undefined} style="vertical-align:middle;max-width:100%">
          Voice sample
        </audio>
      </p>
    </>
  );
}

export function PreviewPanel({ p }: { p: ScriptPreview }) {
  return (
    <section class="card" aria-labelledby="h-preview" data-testid="preview-panel" id="preview">
      <h2 id="h-preview">Script preview</h2>
      <p class="notice small">This is a preview only: no video was made, nothing was posted, and it does not count as today's episode.</p>
      {p.note ? <p class="notice warn small">{p.note}</p> : null}
      {p.sourceProblems.length ? <p class="small muted">Not answering: {p.sourceProblems.join("; ")}.</p> : null}
      {p.stories.length ? (
        <>
          <p data-testid="preview-length">
            <strong>{p.words} words</strong>, about {p.estimatedMinutes} minutes spoken, including the sign-on and sign-off.{" "}
            {p.withinLimit ? <span class="badge b-ok">Within 1 to 5 minutes</span> : <span class="badge b-bad">Outside 1 to 5 minutes</span>}
          </p>
          <h3>Stories chosen</h3>
          <ol>
            {p.stories.map((s) => (
              <li>
                <strong>{s.headline}</strong> <span class="badge b-muted">{s.graphic === "chart" ? `Stock chart (${s.ticker})` : "Headline card"}</span> <StoryAgeNote s={s} />
                <ul class="small">
                  {s.sources.map((x) => (
                    <li>
                      {x.outlet}:{" "}
                      <a href={x.url} target="_blank" rel="noopener">
                        {x.title}
                      </a>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
          <h3>Script</h3>
          <div class="script" data-testid="preview-script">
            {p.signOn}
            {"\n\n"}
            {p.script}
            {"\n\n"}
            {p.signOff}
          </div>
        </>
      ) : null}
      <p class="hint">Made {p.at.slice(0, 16).replace("T", " ")} UTC.</p>
    </section>
  );
}

/**
 * The whole text sent to the writing service for this show, as an editable template with
 * {placeholders}. It sits inside the show form, so Save and Preview script use what is typed here.
 */
export function FullInstructions({ v }: { v: EditorView }) {
  const template = v.show.template || DEFAULT_TEMPLATE;
  const check = checkTemplate(template);
  const id = v.show.id;
  return (
    <section class="card" aria-labelledby="h-full-prompt" data-testid="full-instructions" data-panel="writing">
      <h2 id="h-full-prompt">Full instructions sent to the writing service</h2>
      <p class="small">
        This is the whole text the app sends to write each episode's script, and you can change all of it.{" "}
        {v.show.template ? (
          <strong data-testid="template-state">This show uses its own edited instructions.</strong>
        ) : (
          <strong data-testid="template-state">This show uses the built-in instructions.</strong>
        )}{" "}
        {WRITER_REQUEST_NOTE}
      </p>
      <p class="small">
        Words in curly brackets are placeholders: the app puts the episode's own value in their place each time. Keep them where the writer needs that value;
        a word in curly brackets that is not in this list is refused.
      </p>
      <ul class="small" data-testid="placeholders">
        {PLACEHOLDERS.map((ph) => (
          <li>
            <code>{ph.name}</code>: {ph.meaning}
          </li>
        ))}
      </ul>
      <label for="template">Full instructions</label>
      <textarea id="template" name="template" maxlength={TEMPLATE_MAX} style="min-height:420px;font-family:ui-monospace,monospace;font-size:13px" data-testid="template">
        {template}
      </textarea>
      <div id="template-check" aria-live="polite" data-testid="template-check">
        {check.problems.length ? (
          <div class="notice err small" data-testid="template-problems">
            <strong>These instructions cannot be saved:</strong>
            <ul>
              {check.problems.map((p) => (
                <li>{p}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {check.warnings.length ? (
          <div class="notice warn small" data-testid="template-warnings">
            <strong>Worth knowing about these instructions:</strong>
            <ul>
              {check.warnings.map((p) => (
                <li>{p}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      <div class="row" style="margin-top:8px">
        <button class="btn" type="submit" form="reset-template" formnovalidate data-testid="reset-template">
          Reset to default
        </button>
        <span class="hint">Puts back the built-in instructions and saves them straight away. The subject prompt is left as it is.</span>
      </div>
      <div class="row" style="margin-top:8px">
        <button class="btn" type="submit" formaction={`/shows/${id}/preview`} data-testid="preview-template-btn">
          Preview script (free)
        </button>
        <span class="hint">Writes a script with the instructions as they are in the box, saved or not. No video, no post, no HeyGen cost.</span>
      </div>
      <p class="small" style="margin-top:12px">After your text the app always adds the day's news, like this:</p>
      <pre class="desc small" data-testid="material-template" style="white-space:pre-wrap">
        {MATERIAL_TEMPLATE}
      </pre>
      <p class="small">Whatever these instructions say, the app itself always:</p>
      <ul class="small" data-testid="safeguards">
        {SAFEGUARDS.map((s) => (
          <li>{s}</li>
        ))}
      </ul>
    </section>
  );
}

export function ShowEditorPage(v: EditorView) {
  const s = v.show;
  const id = s.id;
  const body = <EditorBody v={v} />;
  if (v.isNew)
    return (
      <Page title="New show" nav="dashboard">
        <p>
          <a href="/#shows">← Dashboard</a>
        </p>
        <div class="head">
          <div>
            <h1>New show</h1>
            <p class="sub">Give it a name and a subject; the app suggests news sources for it when you create it.</p>
          </div>
        </div>
        {body}
      </Page>
    );
  return (
    <ShowFrame show={{ id: id!, name: s.name, enabled: s.enabled, avatarPreview: s.avatarPreview, nextRun: v.nextRun }} tab="settings" sub={`${v.episodes} episode${v.episodes === 1 ? "" : "s"} so far.`}>
      {body}
    </ShowFrame>
  );
}

/** The show's settings form and everything under it: the same on the New show page and on a show's Settings tab. */
function EditorBody({ v }: { v: EditorView }) {
  const s = v.show;
  const id = s.id;
  const action = v.isNew ? "/shows" : `/shows/${id}`;
  return (
    <>
      <Flash msg={v.msg} kind={v.kind} />
      <div class="notice warn" id="unsaved" data-testid="unsaved" hidden={!v.unsaved}>
        You have unsaved changes. Press Save to keep them.
      </div>
      {v.dropped?.length ? <p class="notice small">Left out because they could not be read: {v.dropped.join(", ")}.</p> : null}
      {!v.isNew && v.missing.length ? (
        <p class="notice warn small" data-testid="enable-missing">
          This show cannot be switched on yet: it needs {v.missing.join(", ")}.
        </p>
      ) : null}
      {v.previewError ? (
        <div class="notice err" role="alert">
          {v.previewError}
        </div>
      ) : null}
      {v.preview ? <PreviewPanel p={v.preview} /> : null}
      {!v.isNew ? (
        <nav class="subtabs" aria-label="Sections of this show's settings" id="settings-tabs" data-show={id} data-testid="settings-tabs">
          {SETTINGS_SECTIONS.map(([key, label]) => (
            <a href={`#tab-${key}`} data-tab={key}>
              {label}
            </a>
          ))}
        </nav>
      ) : null}
      <form method="post" action={action} id="show-form">
        <section class="card" aria-labelledby="h-subject" data-panel="subject" id="tab-subject">
          <h2 id="h-subject">Subject</h2>
          <label for="name">Name</label>
          <input id="name" name="name" type="text" value={s.name} maxlength={80} required />
          <label for="prompt">Subject prompt</label>
          <div class="grid">
            <div>
              <textarea id="prompt" name="prompt" maxlength={PROMPT_MAX} style="min-height:240px" required data-testid="prompt">
                {s.prompt}
              </textarea>
              <p class="hint">
                <span id="prompt-count" aria-live="polite">
                  {s.prompt.length}
                </span>{" "}
                / {PROMPT_MAX.toLocaleString("en-US")} characters.
              </p>
            </div>
            <div class="small">
              <strong>How to write it</strong>
              <ul data-testid="prompt-guidance">
                {PROMPT_GUIDANCE.map((g) => (
                  <li>{g}</li>
                ))}
              </ul>
              <details>
                <summary>Example</summary>
                <pre class="desc">{PROMPT_EXAMPLE}</pre>
              </details>
              <details>
                <summary>Starting template</summary>
                <pre class="desc">{NEW_SHOW_TEMPLATE}</pre>
              </details>
            </div>
          </div>
          {!v.isNew ? (
            <div class="row" style="margin-top:8px">
              <button class="btn" type="submit" formaction={`/shows/${id}/preview`} data-testid="preview-script-btn">
                Preview script (free)
              </button>
              <span class="hint">Uses what is on this page, saved or not. No video, no post, no HeyGen cost.</span>
            </div>
          ) : null}
        </section>

        <section class="card" aria-labelledby="h-sources" data-panel="sources" id="tab-sources">
          <h2 id="h-sources">News sources</h2>
          {!v.isNew ? <AiPicker v={v} job="sources" what="Used when you press Suggest sources." /> : null}
          <SourcesPanel show={s} />
          <label style="margin-top:20px">Search terms for the news service (optional, needs the news service key)</label>
          <TermRows show={s} />
          {!v.isNew ? (
            <div class="row" style="margin-top:8px">
              <button class="btn" type="submit" formaction={`/shows/${id}/suggest-sources`} formnovalidate data-testid="suggest-sources">
                Suggest sources
              </button>
              <span class="hint">Proposes feeds and terms from the subject prompt and drops feeds that cannot be read. Nothing is saved until you press Save.</span>
            </div>
          ) : null}
        </section>

        <section class="card" aria-labelledby="h-clips" data-panel="look" id="tab-look">
          <h2 id="h-clips">Look: video clips and charts</h2>
          {!v.isNew ? <AiPicker v={v} job="footage" what="Writes the search phrase for each story and looks at the results to pick the clip or photo that fits. Pick a model that can read pictures." /> : null}
          <label for="webClips">Video clips from the web</label>
          <select id="webClips" name="webClips" style="width:auto" data-testid="web-clips">
            <option value="off" selected={(s.webClips ?? "off") === "off"}>
              Off: stock libraries only
            </option>
            <option value="reuse" selected={s.webClips === "reuse"}>
              On: only video that may be reused
            </option>
            <option value="any" selected={s.webClips === "any"}>
              On: video from any site
            </option>
          </select>
          <p class="hint">
            When on, the app first searches the web for each story's phrase through Venice's search (needs the Venice key in the global Settings; about 2 cents a story), downloads the
            video that fits, and cuts out the 15 seconds that show the story's subject best; an upright "short" is set in the middle of the wide picture. When nothing fitting is found or the
            site refuses the download, the stock libraries are used as before. <strong>Only video that may be reused</strong> keeps video whose page states public domain, CC0 or Creative
            Commons Attribution, and video from sites that publish only such video (Wikimedia Commons, NASA and the like). <strong>Video from any site</strong> also takes YouTube Shorts and
            other video that is someone's copyright: showing it on your channel can bring copyright claims or strikes, and that risk is yours. Every web video is credited with a link in the
            video's description.
          </p>
          <label for="footagePercent">Stories with a video clip (percent)</label>
          <input id="footagePercent" name="footagePercent" type="number" min="0" max="100" step="1" value={String(s.footagePercent ?? DEFAULT_FOOTAGE_PERCENT)} style="max-width:8em" data-testid="footage-percent" />
          <p class="hint">
            About this share of each episode's stories get a stock video clip that fills the picture for part of the story while the presenter keeps talking and the ticker
            keeps scrolling. The app searches the stock libraries whose keys are saved (Pexels, then Pixabay) and prefers clips without words on them. When no fitting clip is found, a stock photo goes in the story's
            graphic box instead. Needs a Pixabay or Pexels key in the global Settings; 0 turns it off.
          </p>
          <label class="check">
            <input type="checkbox" name="charts" value="1" checked={s.charts} /> Stock charts for stories about a listed company's finances
          </label>
        </section>

        {!v.isNew ? (
          <>
            <section class="card" aria-labelledby="h-presenter" data-panel="presenter" id="tab-presenter">
              <h2 id="h-presenter">Presenter</h2>
              {v.choicesError ? <p class="notice warn small">{v.choicesError}</p> : null}
              <AvatarPicker v={v} />
              <VoicePicker v={v} />
              <AngledLookField s={s} avatars={v.avatars} />
              <label for="engine">HeyGen avatar engine</label>
              <select id="engine" name="engine">
                {ENGINES.map((e) => (
                  <option value={e} selected={e === s.engine}>
                    {ENGINE_LABEL[e]}
                  </option>
                ))}
              </select>
              <p class="hint">
                <a href={`/shows/${id}/framing`} data-testid="show-framing">
                  Check framing
                </a>{" "}
                shows every camera setting with this show's background and presenter before any video is made. Check it after changing the avatar or look.
              </p>
              <PresenterPlacing v={v} />
            </section>

            <VoiceDelivery v={v} />
            <Pronunciations v={v} />

            <section class="card" aria-labelledby="h-look" data-panel="look">
              <h2 id="h-look">Look: sign-on and sign-off</h2>
              <MessageField name="signOn" label="Sign-on message" value={s.signOn} info={v.messages.signOn} showName={s.name} at={action} />
              <MessageField name="signOff" label="Sign-off message" value={s.signOff} info={v.messages.signOff} showName={s.name} at={action} />
              <label for="tickerSymbols">Stock symbols in the scrolling ticker</label>
              <input type="text" id="tickerSymbols" name="tickerSymbols" value={(s.tickerSymbols ?? []).join(", ")} data-testid="ticker-symbols" />
              <p class="hint">
                Up to 12, separated by commas; leave empty for headlines only. Prices are fetched once a day and marked with their date and "Not investment advice".{" "}
                <button class="btn" type="submit" formaction={`/shows/${id}/ticker-preview`} data-testid="ticker-preview">
                  Preview the ticker
                </button>
              </p>
            </section>
          </>
        ) : null}

        <section class="card" aria-labelledby="h-writing" data-panel="writing" id="tab-writing">
          <h2 id="h-writing">Writing the script</h2>
          {!v.isNew ? <AiPicker v={v} job="write" what="Writes each episode's script, and the free script preview." /> : null}
          <label for="minStories">Minimum number of stories</label>
          <input id="minStories" name="minStories" type="number" min="1" max={MIN_STORIES_MAX} step="1" value={String(s.minStories ?? 4)} style="max-width:8em" />
          <p class="hint">
            When fewer stories on the show's subject came out in the last 24 hours, the app adds real fill-in stories: first less closely related ones from the last 24 hours,
            then older ones, up to 7 days, said to be earlier news. If there are still too few, nothing is posted and the episode waits for you to press Proceed anyway. At most
            as many as fit in 5 minutes.
          </p>
          <div class="row">
            <div>
              <label for="minSentences">Minimum sentences per story</label>
              <input id="minSentences" name="minSentences" type="number" min="1" max={SENTENCES_LIMIT} step="1" value={String(s.minSentences ?? DEFAULT_MIN_SENTENCES)} style="max-width:8em" data-testid="min-sentences" />
            </div>
            <div>
              <label for="maxSentences">Maximum sentences per story</label>
              <input id="maxSentences" name="maxSentences" type="number" min="1" max={SENTENCES_LIMIT} step="1" value={String(s.maxSentences ?? DEFAULT_MAX_SENTENCES)} style="max-width:8em" data-testid="max-sentences" />
            </div>
          </div>
          <p class="hint">
            Each story is written in at least the minimum and at most the maximum number of sentences. The app counts them itself and has a story outside the range written
            again, up to 3 tries; after that a story still too long is cut to its first sentences and one still too short is kept as it is. The video must still run 1 to 5
            minutes, so with only one or two stories more sentences are allowed than the maximum.
          </p>
        </section>
        {!v.isNew ? <FullInstructions v={v} /> : null}

        <section class="card" aria-labelledby="h-publish" data-panel="publish" id="tab-publish">
          <h2 id="h-publish">Publishing</h2>
          <label for="privacy">YouTube visibility</label>
          <select id="privacy" name="privacy">
            {(["private", "unlisted", "public"] as const).map((p) => (
              <option value={p} selected={p === s.privacy}>
                {cap(p)}
              </option>
            ))}
          </select>
          <label for="runTime">Own daily run time (optional)</label>
          <input id="runTime" name="runTime" type="time" value={s.runTime} />
          <p class="hint">Leave empty to run at the global time ({v.settings.runTime}, {v.settings.timeZone}).</p>
          <label class="check">
            <input type="checkbox" name="enabled" value="1" checked={s.enabled} data-testid="enabled" /> Switched on: runs every day on the schedule
          </label>
          {v.isNew ? <p class="hint">A new show starts switched off; switch it on once it has a source, an avatar and a voice.</p> : null}
        </section>
      </form>

      {!v.isNew ? (
        <>
          <form method="post" action={`/shows/${id}/template/reset`} id="reset-template"></form>
          <ShowBackground v={v} />
          <section class="card" aria-labelledby="h-history" data-panel="subject">
            <h2 id="h-history">Prompt history</h2>
            {v.versions.length ? (
              <ol data-testid="prompt-versions">
                {v.versions.map((ver, i) => (
                  <li>
                    <details>
                      <summary>
                        Saved {fmtDateTime(ver.savedAt, v.settings.timeZone)}
                        {i === 0 ? " (current)" : ""}
                      </summary>
                      <pre class="desc small">{ver.text}</pre>
                      {i > 0 ? (
                        <form method="post" action={`/shows/${id}/prompt/restore/${i + 1}`}>
                          <button class="btn" type="submit">
                            Restore this version
                          </button>
                        </form>
                      ) : null}
                    </details>
                  </li>
                ))}
              </ol>
            ) : (
              <p class="muted">No saved versions yet.</p>
            )}
            {id === DEFAULT_SHOW_ID ? (
              <form method="post" action={`/shows/${id}/prompt/reset`}>
                <button class="btn" type="submit" data-testid="reset-prompt">
                  Reset to default
                </button>
              </form>
            ) : null}
          </section>
          {v.previews.length && !v.preview ? (
            <section class="card" aria-labelledby="h-prev-list" data-panel="subject">
              <h2 id="h-prev-list">Earlier previews</h2>
              {v.previews.map((p) => (
                <details>
                  <summary>
                    {fmtDateTime(p.at, v.settings.timeZone)}: {p.stories.length} stories, {p.words} words
                  </summary>
                  <PreviewPanel p={p} />
                </details>
              ))}
            </section>
          ) : null}
          <section class="card" aria-labelledby="h-more" id="delete" data-panel="publish">
            <h2 id="h-more">Duplicate or delete</h2>
            <form method="post" action={`/shows/${id}/duplicate`}>
              <button class="btn" type="submit" data-testid="duplicate">
                Duplicate this show
              </button>
              <span class="hint"> The copy has every setting, is called “{s.name} (copy)” and starts switched off.</span>
            </form>
            <form method="post" action={`/shows/${id}/delete`} style="margin-top:16px">
              <label for="confirmName">
                Delete “{s.name}”: it has {v.episodes} episode{v.episodes === 1 ? "" : "s"}, which stay with their YouTube videos. Type the show's name to
                confirm.
              </label>
              <input id="confirmName" name="confirmName" type="text" autocomplete="off" />
              <button class="btn danger" type="submit" style="margin-top:8px" data-testid="delete-show">
                Delete show
              </button>
            </form>
          </section>
        </>
      ) : null}
      <div class="row savebar">
        <button class="btn primary" type="submit" form="show-form" data-testid="save-show">
          {v.isNew ? "Create show" : "Save"}
        </button>
        <a class="btn" href={v.isNew ? "/#shows" : `/shows/${id}/settings`}>
          {v.unsaved ? "Discard changes" : "Cancel"}
        </a>
        {!v.isNew ? <span class="hint">Save keeps the changes on every section, not only the one showing.</span> : null}
      </div>
      {raw(`<script>${SOURCES_SCRIPT}</script>`)}
      {!v.isNew ? raw(`<script>${SETTINGS_TABS_SCRIPT}${AI_PICKER_SCRIPT}</script>`) : null}
      {raw(`<script>
(function () {
  var f = document.getElementById("show-form"); if (!f) return;
  var flag = document.getElementById("unsaved");
  f.addEventListener("input", function () { if (flag) flag.hidden = false; });
  var p = document.getElementById("prompt"), c = document.getElementById("prompt-count");
  if (p && c) p.addEventListener("input", function () { c.textContent = p.value.length; });
  var t = document.getElementById("template"), box = document.getElementById("template-check");
  var rules = ${JSON.stringify(TEMPLATE_RULES).replace(/</g, "\\u003c")}, known = ${JSON.stringify(PLACEHOLDERS.map((x) => x.name)).replace(/</g, "\\u003c")};
  function list(cls, title, items) {
    if (!items.length) return;
    var d = document.createElement("div"); d.className = "notice small " + cls;
    var s = document.createElement("strong"); s.textContent = title; d.appendChild(s);
    var u = document.createElement("ul"); items.forEach(function (i) { var li = document.createElement("li"); li.textContent = i; u.appendChild(li); }); d.appendChild(u);
    box.appendChild(d);
  }
  function check() {
    var v = t.value, probs = [], warns = [];
    if (!v.trim()) probs.push("the instructions are empty. Press Reset to default to start again.");
    else {
      rules.forEach(function (r) { if (v.indexOf(r.needle) < 0) (r.refuse ? probs : warns).push("They leave out " + r.message); });
      var unknown = (v.match(/\\{[^{}\\n]{1,40}\\}/g) || []).filter(function (x, i, a) { return known.indexOf(x) < 0 && a.indexOf(x) === i; });
      if (unknown.length) probs.push(unknown.join(", ") + " " + (unknown.length === 1 ? "is not a placeholder" : "are not placeholders") + " the app knows and would be sent as written. Use only " + known.join(", ") + ".");
      if (/<<<|>>>/.test(v)) probs.push("they contain <<< or >>>. Those marks are kept for the news material, which the app adds after your text by itself.");
    }
    box.textContent = "";
    list("err", "These instructions cannot be saved:", probs);
    list("warn", "Worth knowing about these instructions:", warns);
  }
  if (t && box) t.addEventListener("input", check);
  var voice = document.getElementById("voiceId"), audio = document.getElementById("voice-sample");
  function sample() { if (!voice || !audio || !voice.options) return; var o = voice.options[voice.selectedIndex]; var s = o && o.getAttribute("data-sample"); if (s) audio.src = s; else audio.removeAttribute("src"); }
  if (voice) voice.addEventListener("change", sample);
  f.querySelectorAll('input[name="avatarId"][data-voice]').forEach(function (r) {
    r.addEventListener("change", function () { var v = r.getAttribute("data-voice"); if (v && voice && voice.querySelector('option[value="' + v + '"]')) { voice.value = v; sample(); } });
  });
})();
</script>`)}
    </>
  );
}

const ENGINE_LABEL: Record<(typeof ENGINES)[number], string> = {
  avatar_iii: "Avatar III (cheapest)",
  avatar_iv: "Avatar IV (HeyGen's default)",
  avatar_v: "Avatar V",
  "heygen-avatar-6": "Avatar 6",
  "heygen-avatar-6-turbo": "Avatar 6 Turbo",
};

function ShowBackground({ v }: { v: EditorView }) {
  const id = v.show.id!;
  const bg = v.show.background;
  const what = !bg
    ? "Uses the global background from the global Settings."
    : bg.kind === "default"
      ? "The built-in placeholder room (this show's own choice)."
      : bg.kind === "upload"
        ? `This show's own uploaded picture${bg.name ? ` (${bg.name})` : ""}.`
        : `This show's own copy of the picture at ${bg.url ?? "a web link"}.`;
  return (
    <section class="card" aria-labelledby="h-showbg" data-panel="look">
      <h2 id="h-showbg">Look: background</h2>
      <div class="grid">
        <div>
          <img class="still" src={`/api/shows/${id}/background/preview.png?v=${v.stamp}`} alt="This show's background as it appears in the video" width="960" height="540" />
          <p class="hint" data-testid="show-bg-kind">
            {what}
          </p>
        </div>
        <div>
          <form method="post" action={`/shows/${id}/background`} enctype="multipart/form-data">
            <label for="bgfile">Upload a picture for this show</label>
            <input id="bgfile" name="file" type="file" accept="image/png,image/jpeg" required />
            <p class="hint">PNG or JPG, at most 10 MB, at least 1280 by 720 pixels.</p>
            <button class="btn primary" type="submit" style="margin-top:8px">
              Upload background
            </button>
          </form>
          <form method="post" action={`/shows/${id}/background/link`}>
            <label for="bglink">Or use a picture from a web link</label>
            <input id="bglink" name="url" type="text" inputmode="url" placeholder="https://…" required />
            <button class="btn" type="submit" style="margin-top:8px">
              Use this link
            </button>
          </form>
          {bg ? (
            <form method="post" action={`/shows/${id}/background/reset`} style="margin-top:16px">
              <button class="btn" type="submit" data-testid="show-bg-reset">
                Reset to the global background
              </button>
            </form>
          ) : null}
        </div>
      </div>
    </section>
  );
}

export { STATUS_LABEL };

/** Whether this show's presenter can stand in the room, how, and whether its framing was checked (FR-27, FR-50, IR-12). */
function PresenterPlacing({ v }: { v: EditorView }) {
  const id = v.show.id!;
  if (!v.show.avatarId) return null;
  const cap = v.capability;
  const mode = cap?.mode ?? "transparent";
  const checked = Boolean(cap?.validatedPresets?.length);
  return (
    <div class="fixed small" data-testid="presenter-placing">
      <strong>Placing over the room:</strong> {cap ? MODE_LABEL[mode] : "Not tried yet: the first episode asks HeyGen for a see-through presenter, then green, then falls back to HeyGen's own background."}
      {cap?.reason && cap.reason !== "Set by the owner" ? <div class="muted">{cap.reason}</div> : null}
      <div style="margin-top:6px">
        <label for="presenterMode" style="margin-top:0">Presenter placing</label>
        <select id="presenterMode" name="mode" style="max-width:28em">
          {(["transparent", "green", "fallback"] as const).map((m) => (
            <option value={m} selected={m === mode}>
              {MODE_LABEL[m]}
            </option>
          ))}
        </select>
      </div>
      <p style="margin:6px 0 0">
        Camera settings:{" "}
        {checked ? "framing checked; wide, medium and close are used." : "only the wide setting is used until you have looked at Check framing and marked it as checked."}
      </p>
      <div class="row" style="margin-top:6px">
        <button class="btn" type="submit" formaction={`/shows/${id}/presenter`} name="framing" value="keep">
          Save placing
        </button>
        <button class="btn" type="submit" formaction={`/shows/${id}/presenter`} name="framing" value={checked ? "unchecked" : "checked"} data-testid="framing-checked">
          {checked ? "Mark framing as not checked" : "Framing looks right: use all camera settings"}
        </button>
      </div>
    </div>
  );
}
