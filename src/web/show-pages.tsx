// The Shows page, the show editor and its script preview panel (IR-11, IR-12, IR-13).
import { raw } from "hono/html";
import type { AvatarCapability } from "../store";
import { MODE_LABEL } from "../heygen/presenter";
import { STATUS_LABEL, MESSAGE_MAX, type RunSummary, type Settings } from "../types";
import { DEFAULT_FOOTAGE_PERCENT, ENGINES, MIN_STORIES_MAX, SENTENCES_LIMIT, PROMPT_MAX, DEFAULT_SHOW_ID, type Show, type ShowFields } from "../show-types";
import type { Choice } from "../services/types";
import { NEW_SHOW_TEMPLATE, PROMPT_EXAMPLE, PROMPT_GUIDANCE } from "../shows/defaultPrompt";
import type { PromptVersion, ScriptPreview } from "../shows/store";
import { Flash, Page, StatusBadge, StoryAgeNote, fmtDateTime } from "./layout";
import { AngledLookField } from "./video-look";
import { DEFAULT_MAX_SENTENCES, DEFAULT_MIN_SENTENCES, DEFAULT_TEMPLATE, MATERIAL_TEMPLATE, PLACEHOLDERS, SAFEGUARDS, TEMPLATE_MAX, TEMPLATE_RULES, WRITER_REQUEST_NOTE, checkTemplate } from "../pipeline/compose";

type Msg = { msg?: string; kind?: string };

export type ShowRow = { show: Show; nextRun: string; last?: RunSummary; episodes: number };

export function ShowsPage(p: { rows: ShowRow[]; settings: Settings; limit: number } & Msg) {
  const enabled = p.rows.filter((r) => r.show.enabled);
  const minutes = enabled.length * 5;
  return (
    <Page title="Shows" nav="shows">
      <div class="head">
        <div>
          <h1>Shows</h1>
          <p class="sub">
            Each show is its own daily video with its own subject, presenter and sources. {p.rows.length} of {p.limit} shows.
          </p>
        </div>
        <a class="btn primary" href="/shows/new" data-testid="new-show">
          New show
        </a>
      </div>
      <Flash msg={p.msg} kind={p.kind} />
      {enabled.length > 1 ? (
        <p class="notice warn small" data-testid="minutes-estimate">
          {enabled.length} shows are switched on: up to {minutes} minutes of video a day, about ${(minutes * p.settings.costPerMinute).toFixed(2)} a day
          at most at your HeyGen price per minute. The monthly video limit in Settings counts every show.
        </p>
      ) : null}
      <div class="card" style="padding:4px 16px">
        <table class="list" data-testid="shows">
          <thead>
            <tr>
              <th scope="col">Show</th>
              <th scope="col">On</th>
              <th scope="col">Subject</th>
              <th scope="col">YouTube</th>
              <th scope="col">Next run</th>
              <th scope="col">Last episode</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {p.rows.map(({ show: s, nextRun, last }) => (
              <tr data-testid="show-row">
                <td data-label="Show">
                  <div class="row">
                    {s.avatarPreview ? <img src={s.avatarPreview} alt="" width="40" height="40" style="border-radius:50%;object-fit:cover" /> : null}
                    <a href={`/shows/${s.id}`}>
                      <strong>{s.name}</strong>
                    </a>
                  </div>
                </td>
                <td data-label="On">
                  <form method="post" action={`/shows/${s.id}/enabled`}>
                    <input type="hidden" name="enabled" value={s.enabled ? "0" : "1"} />
                    <button class="btn" type="submit" aria-pressed={s.enabled ? "true" : "false"} data-testid="toggle-enabled">
                      {s.enabled ? "On" : "Off"}
                    </button>
                  </form>
                </td>
                <td data-label="Subject" class="small">
                  {summaryOf(s.prompt)}
                </td>
                <td data-label="YouTube">{cap(s.privacy)}</td>
                <td data-label="Next run" data-testid="next-run">
                  {nextRun === "off" ? <span class="muted">Off</span> : nextRun}
                </td>
                <td data-label="Last episode">
                  {last ? (
                    <a href={`/episodes/${last.id}`}>
                      <StatusBadge status={last.status} />
                    </a>
                  ) : (
                    <span class="muted">None yet</span>
                  )}
                </td>
                <td data-label="Actions">
                  <div class="row">
                    <a class="btn" href={`/shows/${s.id}`}>
                      Edit
                    </a>
                    <form method="post" action={`/shows/${s.id}/duplicate`}>
                      <button class="btn" type="submit">
                        Duplicate
                      </button>
                    </form>
                    <a class="btn danger" href={`/shows/${s.id}#delete`}>
                      Delete
                    </a>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Page>
  );
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** A one-line idea of the subject: the prompt's first line, shortened. */
function summaryOf(prompt: string) {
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
  /** How this show's avatar is placed over the room, and whether its framing was checked. */
  capability?: AvatarCapability;
} & Msg;

function SourceRows({ show }: { show: ShowFields }) {
  const rows = [...show.sources, ...Array.from({ length: 3 }, () => ({ name: "", url: "", enabled: true }))];
  return (
    <table class="list" data-testid="source-rows">
      <thead>
        <tr>
          <th scope="col">On</th>
          <th scope="col">Outlet name</th>
          <th scope="col">Feed address</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr>
            <td data-label="On">
              <input type="checkbox" name={`src_on_${i}`} value="1" checked={r.enabled} aria-label={`Use source ${i + 1}`} />
            </td>
            <td data-label="Outlet name">
              <input type="text" name={`src_name_${i}`} value={r.name} aria-label={`Source ${i + 1} name`} />
            </td>
            <td data-label="Feed address">
              <input type="text" inputmode="url" name={`src_url_${i}`} value={r.url} aria-label={`Source ${i + 1} feed address`} placeholder="https://…" />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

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

function MessageField({ name, label, value, info, showName }: { name: "signOn" | "signOff"; label: string; value: string; info: MessageInfo; showName: string }) {
  const warn = !value && info.otherNames.length > 0;
  return (
    <>
      <label for={name}>{label}</label>
      <textarea id={name} name={name} maxlength={MESSAGE_MAX} style="min-height:70px" placeholder={info.inherited} data-testid={`show-${name}`}>
        {value}
      </textarea>
      <p class="hint">
        {value ? "This show's own message, spoken word for word." : <>Empty: this show uses the global message from Settings: “{info.inherited}”</>} At most {MESSAGE_MAX}{" "}
        characters.
      </p>
      {warn ? (
        <div class="notice warn small" data-testid={`warn-${name}`}>
          The global {label.toLowerCase()} names {info.otherNames.join(" and ")}, so it probably does not fit {showName || "this show"}.{" "}
          <button class="btn" type="submit" formaction={`?draft=${name}`} formnovalidate data-testid={`draft-${name}`}>
            Make a draft for this show
          </button>
        </div>
      ) : null}
      {value ? (
        <button class="btn" type="submit" formaction={`?clear=${name}`} formnovalidate data-testid={`reset-show-${name}`}>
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
    <section class="card" aria-labelledby="h-full-prompt" data-testid="full-instructions">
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
  const action = v.isNew ? "/shows" : `/shows/${id}`;
  return (
    <Page title={v.isNew ? "New show" : s.name} nav="shows">
      <p>
        <a href="/shows">← Shows</a>
      </p>
      <div class="head">
        <div>
          <h1>{v.isNew ? "New show" : s.name}</h1>
          <p class="sub">{v.isNew ? "Give it a name and a subject; the app suggests news sources for it when you create it." : `${v.episodes} episode${v.episodes === 1 ? "" : "s"} so far.`}</p>
        </div>
      </div>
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
      <form method="post" action={action} id="show-form">
        <section class="card" aria-labelledby="h-subject">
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

        <section class="card" aria-labelledby="h-sources">
          <h2 id="h-sources">News sources</h2>
          <p class="hint">Only stories from the last 24 hours from these feeds and search terms are used. Clear a row to remove it.</p>
          <SourceRows show={s} />
          <label>Search terms for the news service (optional, needs the news service key)</label>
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

        {!v.isNew ? (
          <>
            <section class="card" aria-labelledby="h-presenter">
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

            <section class="card" aria-labelledby="h-look">
              <h2 id="h-look">Look: sign-on and sign-off</h2>
              <MessageField name="signOn" label="Sign-on message" value={s.signOn} info={v.messages.signOn} showName={s.name} />
              <MessageField name="signOff" label="Sign-off message" value={s.signOff} info={v.messages.signOff} showName={s.name} />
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

        <section class="card" aria-labelledby="h-publish">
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
          <label for="footagePercent">Stories with a video clip (percent)</label>
          <input id="footagePercent" name="footagePercent" type="number" min="0" max="100" step="1" value={String(s.footagePercent ?? DEFAULT_FOOTAGE_PERCENT)} style="max-width:8em" data-testid="footage-percent" />
          <p class="hint">
            About this share of each episode's stories get a stock video clip that fills the picture for part of the story while the presenter keeps talking and the ticker
            keeps scrolling. The app searches the stock libraries whose keys are saved (Pexels, then Pixabay) and prefers clips without words on them. When no fitting clip is found, a stock photo goes in the story's
            graphic box instead. Needs a Pixabay or Pexels key in Settings; 0 turns it off.
          </p>
          <label class="check">
            <input type="checkbox" name="charts" value="1" checked={s.charts} /> Stock charts for stories about a listed company's finances
          </label>
          <label class="check">
            <input type="checkbox" name="enabled" value="1" checked={s.enabled} data-testid="enabled" /> Switched on: runs every day on the schedule
          </label>
          {v.isNew ? <p class="hint">A new show starts switched off; switch it on once it has a source, an avatar and a voice.</p> : null}
        </section>
        {!v.isNew ? <FullInstructions v={v} /> : null}
        <div class="row">
          <button class="btn primary" type="submit" data-testid="save-show">
            {v.isNew ? "Create show" : "Save"}
          </button>
          <a class="btn" href={v.isNew ? "/shows" : `/shows/${id}`}>
            {v.unsaved ? "Discard changes" : "Cancel"}
          </a>
        </div>
      </form>

      {!v.isNew ? (
        <>
          <form method="post" action={`/shows/${id}/template/reset`} id="reset-template"></form>
          <ShowBackground v={v} />
          <section class="card" aria-labelledby="h-history" style="margin-top:16px">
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
            <section class="card" aria-labelledby="h-prev-list">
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
          <section class="card" aria-labelledby="h-more" id="delete">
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
    </Page>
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
    ? "Uses the global background from Settings."
    : bg.kind === "default"
      ? "The built-in placeholder room (this show's own choice)."
      : bg.kind === "upload"
        ? `This show's own uploaded picture${bg.name ? ` (${bg.name})` : ""}.`
        : `This show's own copy of the picture at ${bg.url ?? "a web link"}.`;
  return (
    <section class="card" aria-labelledby="h-showbg">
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
