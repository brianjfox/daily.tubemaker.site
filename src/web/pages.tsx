import { clock, config } from "../config";
import { MIN_PASSWORD } from "../dashboard-password";
import { formatDuration, postBlocked } from "../pipeline/run";
import { ACTIVE, STATUS_LABEL, STEP_LABEL, type Run, type RunSummary, type Settings } from "../types";
import { composeProgress } from "../pipeline/composite";
import type { Choice } from "../services/types";
import { raw } from "hono/html";
import { Flash, Page, SettingsTabs, StatusBadge, StoryAgeNote, fmtDateTime, fmtDay } from "./layout";
import { BackgroundSection, EpisodeScenes, VideoLookFields } from "./video-look";
import { EpisodeClipChoices, PausedPanel } from "./clip-pages";
import { DEFAULT_PROMPT } from "../shows/defaultPrompt";
import { choiceText } from "../services/ai-providers";
import { paceOf, voiceText } from "../heygen/voice";

type Msg = { msg?: string; kind?: string };

export function LoginPage({ error }: { error?: string }) {
  return (
    <Page title="Sign in" nav="none">
      <div class="card" style="max-width:420px;margin:40px auto">
        <h1>Sign in</h1>
        <p class="sub">Enter the dashboard password.</p>
        {error ? (
          <div class="notice err" role="alert">
            {error}
          </div>
        ) : null}
        <form method="post" action="/login">
          <label for="password">Password</label>
          <input id="password" name="password" type="password" autocomplete="current-password" required autofocus />
          <div class="row" style="margin-top:16px">
            <button class="btn primary" type="submit">
              Sign in
            </button>
          </div>
        </form>
      </div>
    </Page>
  );
}

/** The first-run page: shown only while no dashboard password exists. */
export function SetupPage({ error }: { error?: string }) {
  return (
    <Page title="Set your dashboard password" nav="none">
      <div class="card" style="max-width:480px;margin:40px auto" data-testid="setup">
        <h1>Set your dashboard password</h1>
        <p class="sub">This dashboard has no password yet. Choose one now; you will use it to sign in from now on.</p>
        <p class="notice warn small">
          Whoever opens this address first sets the password, so do it right away. This page is only here until a password is set, and it allows only a few tries at a time.
        </p>
        {error ? (
          <div class="notice err" role="alert">
            {error}
          </div>
        ) : null}
        <form method="post" action="/setup">
          <label for="password">New password</label>
          <p class="hint">At least {MIN_PASSWORD} characters.</p>
          <input id="password" name="password" type="password" autocomplete="new-password" minlength={MIN_PASSWORD} required autofocus />
          <label for="again">The same password again</label>
          <input id="again" name="again" type="password" autocomplete="new-password" minlength={MIN_PASSWORD} required />
          <div class="row" style="margin-top:16px">
            <button class="btn primary" type="submit">
              Set password and sign in
            </button>
          </div>
        </form>
      </div>
    </Page>
  );
}

function ChangePassword({ fromEnvironment }: { fromEnvironment: boolean }) {
  return (
    <section class="card" aria-labelledby="h-password" data-testid="change-password">
      <h2 id="h-password">Change password</h2>
      {fromEnvironment ? (
        <p class="small">The dashboard password is set in the server's settings (DASHBOARD_PASSWORD), so it is changed there, not here.</p>
      ) : (
        <form method="post" action="/settings/password">
          <label for="pw-current">Current password</label>
          <input id="pw-current" name="current" type="password" autocomplete="current-password" required />
          <label for="pw-new">New password</label>
          <p class="hint">At least {MIN_PASSWORD} characters. Other browsers signed in with the old password are signed out.</p>
          <input id="pw-new" name="password" type="password" autocomplete="new-password" minlength={MIN_PASSWORD} required />
          <label for="pw-again">The new password again</label>
          <input id="pw-again" name="again" type="password" autocomplete="new-password" minlength={MIN_PASSWORD} required />
          <div class="row" style="margin-top:16px">
            <button class="btn" type="submit">
              Change password
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

export function ReconnectNotice({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <div class="notice warn" role="alert" data-testid="reconnect-youtube">
      <strong>Reconnect YouTube.</strong> The app's permission to post to your channel has expired or was removed. Posts are waiting, not lost.{" "}
      <a href="/api/youtube/connect">Reconnect YouTube</a>
    </div>
  );
}

export type EpisodesView = {
  runs: RunSummary[];
  settings: Settings;
  filter?: { id: string; name: string; deleted: boolean }[];
  filterShow?: string;
} & Msg;

/** The table of episodes, newest first; the Show column is left out inside one show's own pages. */
export function EpisodeTable({ runs, showColumn = true }: { runs: RunSummary[]; showColumn?: boolean }) {
  return (
    <table class="list" data-testid="episodes">
      <thead>
        <tr>
          <th scope="col">Date</th>
          {showColumn ? <th scope="col">Show</th> : null}
          <th scope="col">Title</th>
          <th scope="col">Status</th>
          <th scope="col">Length</th>
          <th scope="col">YouTube</th>
        </tr>
      </thead>
      <tbody>
        {runs.map((r) => (
          <tr {...menuAttrs(r)} data-key={`ep-${r.id}`} data-testid="episode-row">
            <td data-label="Date" class="num">
              {fmtDay(r.date)}
            </td>
            {showColumn ? (
              <td data-label="Show" data-testid="episode-show">
                {r.showName}
              </td>
            ) : null}
            <td data-label="Title">
              <a href={`/episodes/${r.id}`}>{r.title || (r.status === "skipped" ? "No news, skipped" : `Episode ${r.id}`)}</a>
            </td>
            <td data-label="Status">
              <StatusBadge status={r.status} />
            </td>
            <td data-label="Length" class="num">
              {r.video ? formatDuration(r.video.durationSec) : "–"}
            </td>
            <td data-label="YouTube">
              {r.youtube ? (
                <a href={r.youtube.url} target="_blank" rel="noopener">
                  Watch
                </a>
              ) : (
                <span class="muted">–</span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Every show's episodes in one list, with those of deleted and renamed shows (FR-43). Reached from the Dashboard. */
export function EpisodesPage(p: EpisodesView) {
  const active = p.runs.some((r) => ACTIVE.includes(r.status));
  return (
    <Page title="All episodes" nav="dashboard" refresh={active ? 10 : undefined}>
      <p>
        <a href="/">← Dashboard</a>
      </p>
      <div class="head">
        <div>
          <h1>All episodes</h1>
          <p class="sub">Every show's episodes in one list, including those of shows that were deleted or renamed.</p>
        </div>
      </div>
      <Flash msg={p.msg} kind={p.kind} />
      {p.filter && p.filter.length > 1 ? (
        <form method="get" action="/episodes" class="row" style="margin-bottom:12px">
          <label for="show-filter" style="margin:0">
            Show
          </label>
          <select id="show-filter" name="show" data-testid="show-filter" style="width:auto">
            <option value="">All shows</option>
            {p.filter.map((f) => (
              <option value={f.id} selected={f.id === p.filterShow}>
                {f.name}
                {f.deleted ? " (deleted)" : ""}
              </option>
            ))}
          </select>
          <button class="btn" type="submit">
            Filter
          </button>
        </form>
      ) : null}
      <div class="card" style="padding:4px 16px">{p.runs.length === 0 ? <p data-testid="empty">No episodes yet.</p> : <EpisodeTable runs={p.runs} />}</div>
      {p.runs.length ? <p class="small muted">Right-click an episode to post its video or delete it.</p> : null}
      <EpisodeMenu />
    </Page>
  );
}

/** What the right-click menu needs to know about an episode: its delete page, its post address, and why posting is off (if it is). */
function menuAttrs(run: { id: string; status: Run["status"]; video?: unknown; youtube?: unknown }) {
  const at = `/episodes/${encodeURIComponent(run.id)}`;
  return { "data-episode-menu": `${at}/delete`, "data-episode-post": `${at}/post`, "data-post-blocked": postBlocked(run) };
}

/**
 * The right-click menu on each episode row (and the episode page's title). Post video posts a finished
 * video to YouTube; it is greyed out, with the reason as its tooltip, when the video is already posted
 * or not finished being made. Delete episode opens the confirmation page. Escape, a click elsewhere or
 * scrolling closes the menu. Phones have the buttons on the episode page instead.
 */
export function EpisodeMenu() {
  return (
    <>
      <div id="episode-menu" class="ctx" role="menu" hidden data-keep>
        <form method="post" action="#">
          <button role="menuitem" type="submit" data-testid="menu-post">
            Post video
          </button>
        </form>
        <a role="menuitem" href="#" data-testid="menu-delete">
          Delete episode
        </a>
      </div>
      {raw(`<script>
(function () {
  var menu = document.getElementById("episode-menu");
  var item = menu.querySelector("a");
  var postForm = menu.querySelector("form");
  var postItem = postForm.querySelector("button");
  function close() { menu.hidden = true; }
  document.addEventListener("contextmenu", function (e) {
    var el = e.target.closest && e.target.closest("[data-episode-menu]");
    if (!el) { close(); return; }
    e.preventDefault();
    item.setAttribute("href", el.getAttribute("data-episode-menu"));
    var blocked = el.getAttribute("data-post-blocked") || "";
    postForm.setAttribute("action", el.getAttribute("data-episode-post"));
    postItem.disabled = blocked !== "";
    postItem.title = blocked;
    menu.hidden = false;
    var x = Math.min(e.clientX, window.innerWidth - menu.offsetWidth - 8);
    var y = Math.min(e.clientY, window.innerHeight - menu.offsetHeight - 8);
    menu.style.left = Math.max(0, x) + "px";
    menu.style.top = Math.max(0, y) + "px";
    (postItem.disabled ? item : postItem).focus();
  });
  document.addEventListener("click", function (e) { if (!menu.contains(e.target)) close(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") close(); });
  window.addEventListener("scroll", close, true);
  window.addEventListener("blur", close);
})();
</script>`)}
    </>
  );
}

export function ConfirmDeletePage({ run, info }: { run: Run; info: { allowed: boolean; message: string } }) {
  const back = `/episodes/${encodeURIComponent(run.id)}`;
  return (
    <Page title="Delete episode?" nav="dashboard">
      <div class="card" style="max-width:600px">
        <h1>{info.allowed ? "Delete this episode?" : "Can't delete yet"}</h1>
        {run.youtube && info.allowed ? (
          <div class="notice warn" data-testid="youtube-warning">
            <strong>This does not delete the YouTube video.</strong> It removes the episode from this app only. The video stays on your channel.
          </div>
        ) : null}
        <p data-testid="delete-message">{info.message}</p>
        <div class="row">
          {info.allowed ? (
            <form method="post" action={`${back}/delete`}>
              <input type="hidden" name="confirm" value="1" />
              <button class="btn danger" type="submit" data-testid="confirm-delete">
                {run.youtube ? "Delete from the app only" : "Delete episode"}
              </button>
            </form>
          ) : null}
          <a class="btn" href={back}>
            {info.allowed ? "Cancel" : "Back to the episode"}
          </a>
        </div>
      </div>
    </Page>
  );
}

export function ConfirmApprovePage({ id, message }: { id: string; message: string }) {
  return (
    <Page title="Post anyway?" nav="dashboard">
      <div class="card" style="max-width:560px">
        <h1>Post while not live?</h1>
        <p data-testid="confirm-message">{message}</p>
        <div class="row">
          <form method="post" action={`/episodes/${id}/approve-anyway`}>
            <button class="btn primary" type="submit">
              Yes, post it
            </button>
          </form>
          <a class="btn" href={`/episodes/${id}`}>
            Cancel
          </a>
        </div>
      </div>
    </Page>
  );
}

export function ConfirmRunPage({ message, showId, from, stepByStep }: { message: string; showId?: string; /** The show page Run now was pressed on, to go back to. */ from?: string; stepByStep?: boolean }) {
  return (
    <Page title="Run again?" nav="dashboard">
      <div class="card" style="max-width:560px">
        <h1>Run again today?</h1>
        <p data-testid="confirm-message">{message}</p>
        <div class="row">
          <form method="post" action="/run-now">
            <input type="hidden" name="confirm" value="1" />
            {showId ? <input type="hidden" name="showId" value={showId} /> : null}
            {from ? <input type="hidden" name="from" value={from} /> : null}
            {stepByStep ? <input type="hidden" name="stepByStep" value="1" /> : null}
            <button class="btn primary" type="submit">
              Yes, run again
            </button>
          </form>
          <a class="btn" href={from ? `/shows/${from}` : "/"}>
            Cancel
          </a>
        </div>
      </div>
    </Page>
  );
}

/** After this long without activity an unfinished run's page says the step may be stuck. */
const STALL_NOTE_MS = 10 * 60_000;

/** A length of time in words: "45 seconds", "3 minutes 20 seconds", "1 hour 5 minutes". */
export function spanText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (s < 60) return unit(s, "second");
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 && m < 10 ? `${unit(m, "minute")} ${unit(s % 60, "second")}` : unit(m, "minute");
  return m % 60 ? `${unit(Math.floor(m / 60), "hour")} ${unit(m % 60, "minute")}` : unit(Math.floor(m / 60), "hour");
}

/**
 * While an episode is being made: the step it is in and for how long, what it is doing right now,
 * about how long is left while composing, and when it last showed a sign of work, so a slow step
 * can be told from a stuck one.
 */
function NowPanel({ run }: { run: Run }) {
  const now = clock.now().getTime();
  const last = run.history.at(-1);
  const inStep = last ? (now - new Date(last.at).getTime()) / 1000 : 0;
  const quiet = run.activityAt ? (now - new Date(run.activityAt).getTime()) / 1000 : undefined;
  const total = (now - new Date(run.attemptStartedAt).getTime()) / 1000;
  const cp = run.status === "composing" ? composeProgress(run, now) : undefined;
  return (
    <div class="notice" data-testid="now">
      <strong>
        Now: {STATUS_LABEL[run.status]}, for {spanText(inStep)} so far
      </strong>{" "}
      <span class="muted">(the episode was started {spanText(total)} ago)</span>
      {cp ? (
        <>
          <br />
          <span data-testid="now-detail">
            {cp.now}
            {cp.elapsedSec !== undefined ? ` (${spanText(cp.elapsedSec)} on this so far)` : ""}.
          </span>
          {cp.leftSec !== undefined ? (
            <>
              <br />
              <span data-testid="time-left">
                About {spanText(Math.max(60, Math.ceil(cp.leftSec / 60) * 60))} left until the video is composed
                {cp.rate ? `: this server takes about ${cp.rate.toFixed(1)} seconds for each second of video` : ", going by a typical speed until the first clip is done"}.
              </span>
            </>
          ) : null}
        </>
      ) : run.activity ? (
        <>
          <br />
          <span data-testid="now-detail">{run.activity}.</span>
        </>
      ) : null}
      <br />
      <span class="small muted" data-testid="heartbeat">
        {quiet !== undefined ? `Last sign of work: ${quiet < 3 ? "just now" : `${spanText(quiet)} ago`}. ` : ""}
        This page keeps itself up to date every 5 seconds.
        {run.status === "composing" ? " While composing, progress is noted every 5 seconds; more than a minute without a sign of work means something is wrong." : ""}
      </span>
    </div>
  );
}

function agoText(iso: string) {
  const min = Math.max(0, Math.round((clock.now().getTime() - new Date(iso).getTime()) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"} ago`;
  return `${Math.round(h / 24)} days ago`;
}

const fmtTime = (iso: string, timeZone: string) =>
  new Date(iso).toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit", second: "2-digit" });
const OUTCOME_TEXT = { running: "waiting for an answer", written: "script written", rewrite: "asked for a rewrite", failed: "failed", "cut off": "cut off" } as const;

/** The script's requests to the writing service: the one under way, and each earlier one with its error. */
function WritingAttempts({ run, tz }: { run: Run; tz: string }) {
  const attempts = run.writing?.attempts ?? [];
  if (!attempts.length) return null;
  const now = attempts.at(-1)!;
  const writing = run.status === "writing";
  const lastError = [...attempts].reverse().find((a) => a.outcome === "failed" || a.outcome === "cut off");
  return (
    <div class={`notice ${writing && lastError ? "warn" : "ok"}`} data-testid="writing-attempts">
      {writing && now.outcome === "running" ? (
        <strong data-testid="writing-now">
          Writing... attempt {now.n}, started at {fmtTime(now.startedAt, tz)}.
        </strong>
      ) : writing && run.writing?.nextAt ? (
        <strong data-testid="writing-now">Writing: trying again at {fmtTime(run.writing.nextAt, tz)}.</strong>
      ) : (
        <strong>Writing the script:</strong>
      )}
      {writing && lastError ? (
        <span data-testid="writing-error">
          {" "}
          Last problem from the writing service{lastError.status ? ` (${lastError.status})` : ""}: {lastError.message}
        </span>
      ) : null}
      <ul class="small" style="margin:6px 0 0">
        {attempts.map((a) => (
          <li data-testid="writing-attempt">
            Attempt {a.n}, started {fmtTime(a.startedAt, tz)}
            {a.ms !== undefined ? `, took ${(a.ms / 1000).toFixed(1)} s` : ""}: {OUTCOME_TEXT[a.outcome]}
            {a.status ? ` (status ${a.status})` : ""}
            {a.message && (a.outcome !== "written" || a.message !== "Script written.") ? `. ${a.message}` : ""}
            {a.answer ? (
              <div class="small" data-testid="writing-answer" style="white-space:pre-wrap;opacity:.85">
                The writer's answer began: “{a.answer}”
              </div>
            ) : null}
            {a.discarded?.length ? (
              <details class="small" data-testid="writing-discarded">
                <summary>
                  Left out of the script: {a.discarded.length} {a.discarded.length === 1 ? "piece" : "pieces"} of the writer's answer that {a.discarded.length === 1 ? "was" : "were"} not story content
                </summary>
                <ul style="margin:4px 0 0">
                  {a.discarded.map((d) => (
                    <li style="white-space:pre-wrap;opacity:.85">{d}</li>
                  ))}
                </ul>
              </details>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function EpisodePage({ run, settings, reconnect, showId, msg, kind }: { run: Run; settings: Settings; reconnect: boolean; /** The episode's show, when it still exists: the page leads back to it. */ showId?: string } & Msg) {
  const tz = settings.timeZone;
  // Every step that is still being worked on, composing included: the page then keeps itself up to date every few seconds.
  const active = ACTIVE.includes(run.status);
  const action = (name: string, label: string, cls = "btn") => (
    <form method="post" action={`/episodes/${run.id}/${name}`}>
      <button class={cls} type="submit" data-testid={`btn-${name}`}>
        {label}
      </button>
    </form>
  );
  const failed = run.status === "failed";
  const canStartOver = !run.youtube && ["failed", "needs_attention", "rejected", "skipped", "paused"].includes(run.status);
  // A step-by-step episode waiting at its script: the words can still be changed, and nothing is made yet.
  const earlyEdit = run.status === "paused" && run.pausedAt === "script";
  return (
    <Page title={run.title || `Episode ${run.id}`} nav="dashboard" refresh={active ? 5 : undefined}>
      <p data-testid="episode-back">{showId ? <a href={`/shows/${showId}`}>← {run.showName ?? "The show"}: episodes</a> : <a href="/episodes">← All episodes</a>}</p>
      <EpisodeMenu />
      <div class="head">
        <div>
          <h1 {...menuAttrs(run)}>{run.title || `Episode for ${fmtDay(run.date)}`}</h1>
          <p class="sub">
            <span data-testid="episode-show-name">{run.showName ?? "AI Daily"}</span> · {fmtDay(run.date)} ·{" "}
            {run.trigger === "schedule" ? "started by the schedule" : "started with Run now"}
            {run.stepByStep ? ", step by step" : ""} · <StatusBadge status={run.status} />
          </p>
        </div>
        <div class="row">
          {failed && !run.youtube ? action("retry", "Retry", "btn primary") : null}
          {run.status === "needs_attention" && run.error?.code === "too_few" ? action("proceed", "Proceed anyway", "btn primary") : null}
          {canStartOver ? action("start-over", "Start over", "btn") : null}
          {run.status === "review" ? action("approve", "Approve and post", "btn primary") : null}
          {run.status === "review" ? action("reject", "Reject", "btn danger") : null}
          <a class="btn danger" href={`/episodes/${encodeURIComponent(run.id)}/delete`} data-testid="btn-delete">
            Delete
          </a>
        </div>
      </div>
      {active ? <NowPanel run={run} /> : null}
      {run.activityAt ? (
        <p class="small muted" data-testid="last-activity">
          Last activity: {fmtDateTime(run.activityAt, tz)} ({agoText(run.activityAt)}){run.activity ? ` · ${run.activity}` : ""}
          {active && clock.now().getTime() - new Date(run.activityAt).getTime() > STALL_NOTE_MS ? (
            <strong data-testid="stalled"> · Nothing has happened for a while, so this step may be stuck. It is tried again on the next ticks and stops with a message if it keeps failing.</strong>
          ) : null}
        </p>
      ) : null}
      <Flash msg={msg} kind={kind} />
      <PausedPanel run={run} />
      <ReconnectNotice show={reconnect && run.error?.code === "youtube_auth"} />
      {run.error && (run.status === "failed" || run.status === "needs_attention") ? (
        <div class="notice err" role="alert" data-testid="error">
          <strong>{run.status === "failed" ? `Failed at: ${STEP_LABEL[run.error.step]}.` : "Needs attention."}</strong> {run.error.message}
          {failed ? " Retry carries on from this step and keeps everything done before it; Start over begins again from gathering news." : ""}
        </div>
      ) : null}
      <WritingAttempts run={run} tz={tz} />
      {run.skippedReason ? <div class="notice warn">{run.skippedReason}</div> : null}
      {run.sourceProblems?.length ? (
        <div class="notice warn">Some sources could not be read and were left out: {run.sourceProblems.join("; ")}.</div>
      ) : null}
      {run.status === "review" ? (
        <div class="notice warn">This video is waiting for you. Watch it below, then approve to post it or reject to leave it unposted.</div>
      ) : null}

      {run.show ? (
        <details class="card" data-testid="show-snapshot" id="settings-used">
          <summary>
            <strong>Show settings this episode was made with</strong> <span class="muted small">(kept as they were, even if the show was edited since)</span>
          </summary>
          <dl class="kv" style="margin-top:12px">
            <dt>Show</dt>
            <dd>{run.show.name}</dd>
            <dt>Avatar</dt>
            <dd>{run.show.avatarId || "–"}{run.show.angledAvatarId ? ` (angled look ${run.show.angledAvatarId})` : ""}</dd>
            <dt>Voice</dt>
            <dd>{run.show.voiceId || "–"}</dd>
            <dt>Engine</dt>
            <dd>{run.show.engine}</dd>
            <dt>YouTube visibility</dt>
            <dd>{run.show.privacy}</dd>
            <dt>Stock charts</dt>
            <dd>{run.show.charts ? "On" : "Off"}</dd>
            <dt>Sources</dt>
            <dd>{[...run.show.sources.filter((x) => x.enabled).map((x) => x.name), ...run.show.searchTerms.filter((t) => t.enabled).map((t) => `“${t.text}”`)].join(", ") || "–"}</dd>
            {run.show.audience ? (
              <>
                <dt>Audience</dt>
                <dd style="white-space:pre-wrap">{run.show.audience}</dd>
              </>
            ) : null}
            {run.show.humor || run.show.humorNotes ? (
              <>
                <dt>Humor</dt>
                <dd>{[run.show.humor ? run.show.humor[0]!.toUpperCase() + run.show.humor.slice(1) : "", run.show.humor === "none" ? "" : run.show.humorNotes].filter(Boolean).join(": ")}</dd>
              </>
            ) : null}
            <dt>Voice delivery</dt>
            <dd data-testid="snapshot-voice">
              {voiceText(run.show.voice)}
              {run.show.pronunciations?.length ? `; ${run.show.pronunciations.length} pronunciation${run.show.pronunciations.length === 1 ? "" : "s"} (${run.show.pronunciations.map((p) => `${p.term} as “${p.say}”`).join(", ")})` : ""}
              {run.show.heygenGlossary ? "; HeyGen workspace glossary" : ""}
            </dd>
            <dt>Script written by</dt>
            <dd data-testid="snapshot-ai">{choiceText(run.show.ai?.write)}</dd>
            <dt>Sign-on</dt>
            <dd>{run.show.signOn}{run.show.signOnInherited ? " (global)" : ""}</dd>
            <dt>Sign-off</dt>
            <dd>{run.show.signOff}{run.show.signOffInherited ? " (global)" : ""}</dd>
          </dl>
          <h3>Subject prompt</h3>
          <pre class="desc small" data-testid="snapshot-prompt">{run.show.prompt}</pre>
        </details>
      ) : (
        <details class="card" data-testid="show-snapshot">
          <summary>
            <strong>Made before shows existed</strong> <span class="muted small">with the settings of the time and the original AI Daily prompt</span>
          </summary>
          <pre class="desc small">{DEFAULT_PROMPT}</pre>
        </details>
      )}
      <div class="grid">
        <section class="card" aria-labelledby="h-video">
          <h2 id="h-video">Video</h2>
          {run.video ? (
            run.video.url.startsWith("fake:") || (run.video.filePath && config.media === "fake") ? (
              <p class="muted">Stand-in video (trial mode): there is no real video to play.</p>
            ) : run.finalRemovedAt ? (
              <p class="muted">The video file was removed by clean-up; it is still on YouTube.</p>
            ) : (
              <video controls preload="metadata" src={run.video.url} poster={run.video.thumbnailUrl} />
            )
          ) : (
            <p class="muted">{active ? "Not made yet." : "No video for this episode."}</p>
          )}
          <dl class="kv" style="margin-top:12px">
            <dt>Length</dt>
            <dd data-testid="length">{run.video ? formatDuration(run.video.durationSec) : "–"}</dd>
            <dt>Estimated cost</dt>
            <dd>{run.video?.estimatedCost !== undefined ? `$${run.video.estimatedCost.toFixed(2)}` : "–"}</dd>
            <dt>YouTube</dt>
            <dd>
              {run.youtube ? (
                <a href={run.youtube.url} target="_blank" rel="noopener" data-testid="youtube-link">
                  Watch on YouTube ({run.youtube.privacy})
                </a>
              ) : (
                "Not posted"
              )}
            </dd>
            <dt>Made</dt>
            <dd data-testid="made-how">
              {run.mode === "composite"
                ? `Composed on the server (${run.presenterMode === "green" ? "presenter filmed on green" : "see-through presenter"})${run.video?.size ? `, ${run.video.size}` : ""}`
                : run.mode === "fallback"
                  ? "By HeyGen, with its own background picture"
                  : "–"}
            </dd>
            <dt>Script</dt>
            <dd>{run.scriptWords ? `${run.scriptWords} words, about ${formatDuration((run.scriptWords / paceOf(settings.wordsPerMinute, run.show)) * 60)}` : "–"}</dd>
          </dl>
        </section>
        {run.fallbackNote ? (
          <p class="notice warn" data-testid="fallback-note">
            {run.fallbackNote}
          </p>
        ) : null}
        {run.clips ? <EpisodeClips run={run} /> : null}
        <section class="card" aria-labelledby="h-steps">
          <h2 id="h-steps">What happened</h2>
          <ol class="steps" data-testid="history">
            {run.history.map((h, i) => {
              // How long each step took: until the next entry, or until now for the step still going.
              const next = run.history[i + 1];
              const until = next ? new Date(next.at).getTime() : active ? clock.now().getTime() : undefined;
              const took = until !== undefined ? (until - new Date(h.at).getTime()) / 1000 : undefined;
              return (
                <li>
                  <time datetime={h.at}>{fmtDateTime(h.at, tz)}</time>
                  <span>
                    <strong>{STATUS_LABEL[h.status]}</strong>
                    {took !== undefined && took >= 1 ? <span class="muted" data-testid="step-took"> · {next ? "took" : "so far"} {spanText(took)}</span> : null}
                    {h.note ? <span class="muted"> · {h.note}</span> : null}
                  </span>
                </li>
              );
            })}
            {run.heygen?.states.map((s) => (
              <li>
                <time datetime={s.at}>{fmtDateTime(s.at, tz)}</time>
                <span class="muted">HeyGen: {s.status}</span>
              </li>
            ))}
          </ol>
        </section>
      </div>

      <section class="card" aria-labelledby="h-script">
        <h2 id="h-script">Script</h2>
        {run.signOn ? (
          <p class="fixed small" data-testid="sign-on">
            <strong>Sign-on:</strong> {run.signOn}
          </p>
        ) : null}
        {run.status === "review" || earlyEdit ? (
          <form method="post" action={`/episodes/${run.id}/script`}>
            <label for="script">{earlyEdit ? "Edit before approving (nothing has been made yet, so saving costs nothing)" : "Edit before approving (saving makes the video again with the new script, at HeyGen's usual cost)"}</label>
            <p class="hint">Keep the lines with only --- between stories. The sign-on and sign-off are set in the show's Settings tab, or in the global Settings.</p>
            <textarea id="script" name="script" style="min-height:320px">
              {run.script}
            </textarea>
            <div class="row" style="margin-top:8px">
              <button class="btn" type="submit">
                {earlyEdit ? "Save script" : "Save and make the video again"}
              </button>
            </div>
          </form>
        ) : run.script ? (
          <div class="script" data-testid="script">
            {run.script}
          </div>
        ) : (
          <p class="muted">No script yet.</p>
        )}
        {run.signOff ? (
          <p class="fixed small" data-testid="sign-off">
            <strong>Sign-off:</strong> {run.signOff}
          </p>
        ) : null}
      </section>
      <EpisodeClipChoices run={run} />
      <EpisodeScenes run={run} />

      <section class="card" aria-labelledby="h-sources">
        <h2 id="h-sources">Sources used</h2>
        {run.chosen?.length ? (
          <ol data-testid="sources">
            {run.chosen.map((s) => (
              <li style="margin-bottom:8px">
                <strong>{s.title}</strong> <StoryAgeNote s={s} />
                <ul>
                  {s.sources.map((x) => (
                    <li>
                      <a href={x.url} target="_blank" rel="noopener">
                        {x.outlet}
                      </a>{" "}
                      <span class="muted small">· {fmtDateTime(x.publishedAt, tz)}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        ) : (
          <p class="muted">None yet.</p>
        )}
        {run.stories && run.chosen && run.stories.length > run.chosen.length ? (
          <p class="muted small">
            {run.stories.length} stories from the last 24 hours were found; the {run.chosen.length} used are those closest to the show's subject, the most widely reported first.
          </p>
        ) : null}
        {run.chosen?.some((s) => s.fillIn) ? (
          <p class="small" data-testid="fill-in-note">
            {run.chosen.filter((s) => s.fillIn).length} of these stories {run.chosen.filter((s) => s.fillIn).length === 1 ? "is a fill-in" : "are fill-ins"}, added because too few
            stories on the show's subject came out in the last 24 hours (this show needs at least {run.show?.minStories ?? 4}). Fill-ins are real stories from the show's sources: first
            less closely related ones from the last 24 hours, then older ones, up to 7 days. The script calls older stories earlier news, not today's.
          </p>
        ) : null}
        {!run.chosen?.length && run.found?.length ? (
          <>
            <p class="small">Stories found (not enough for this show's minimum):</p>
            <ol data-testid="found">
              {run.found.map((s) => (
                <li>
                  <strong>{s.title}</strong> <StoryAgeNote s={s} /> <span class="muted small">· {s.sources.map((x) => x.outlet).join(", ")}</span>
                </li>
              ))}
            </ol>
          </>
        ) : null}
      </section>

      <section class="card" aria-labelledby="h-desc">
        <h2 id="h-desc">YouTube title and description</h2>
        {run.title ? (
          <>
            <p>
              <strong data-testid="title">{run.title}</strong>
            </p>
            <pre class="desc" data-testid="description">
              {run.description}
            </pre>
          </>
        ) : (
          <p class="muted">Written together with the script.</p>
        )}
      </section>
    </Page>
  );
}

export type SettingsView = {
  settings: Settings;
  secrets: Record<string, boolean>;
  /** The server was started with an SMTP_URL, used while no email server is entered here. */
  smtpFromHost?: boolean;
  /** The last four characters of each saved key ("" for a short one); never the key itself. */
  secretEndings?: Partial<Record<string, string>>;
  /** Why the saved keys cannot be read, when they cannot. */
  secretsProblem?: string;
  avatars?: Choice[];
  voices?: Choice[];
  choicesError?: string;
  reconnect: boolean;
  youtubeConnected: boolean;
  timeZones: string[];
  /** Changes when the background changes, so the preview picture is fetched again. */
  stamp: string;
  /** The password comes from DASHBOARD_PASSWORD, so it cannot be changed here. */
  passwordFromEnvironment?: boolean;
} & Msg;

function Picker({ name, label, value, options, hint }: { name: string; label: string; value: string; options?: Choice[]; hint: string }) {
  return (
    <>
      <label for={name}>{label}</label>
      {options?.length ? (
        <select id={name} name={name}>
          <option value="">Choose…</option>
          {options.some((o) => o.id === value) || !value ? null : (
            <option value={value} selected>
              {value} (current)
            </option>
          )}
          {options.map((o) => (
            <option value={o.id} selected={o.id === value}>
              {o.name}
              {o.detail ? ` (${o.detail})` : ""}
            </option>
          ))}
        </select>
      ) : (
        <input id={name} name={name} type="text" value={value} />
      )}
      <p class="hint">{hint}</p>
    </>
  );
}

function SecretField({ name, label, saved, ending, unreadable, hint }: { name: string; label: string; saved: boolean; ending?: string; unreadable?: boolean; hint?: string }) {
  const badge = unreadable ? "Can't be read" : saved ? (ending ? `Saved, ends in …${ending}` : "Saved") : "Not set";
  return (
    <>
      <label for={name}>
        {label}{" "}
        <span class={`badge ${unreadable ? "b-bad" : saved ? "b-ok" : "b-muted"}`} data-testid={`saved-${name}`}>
          {badge}
        </span>
      </label>
      {/* "new-password" and the password-manager opt-outs stop browsers filling in the dashboard password here. */}
      <input
        id={name}
        name={name}
        type="password"
        autocomplete="new-password"
        spellcheck={false}
        data-lpignore="true"
        data-1p-ignore="true"
        data-bwignore="true"
        data-form-type="other"
        placeholder={saved ? "Leave empty to keep the saved one" : ""}
      />
      {hint ? <p class="hint">{hint}</p> : null}
    </>
  );
}

function TestButton({ service, label }: { service: string; label: string }) {
  return (
    <form method="post" action={`/settings/test/${service}`} style="display:inline">
      <button class="btn" type="submit" data-testid={`test-${service}`}>
        {label}
      </button>
    </form>
  );
}

export function SettingsPage(v: SettingsView) {
  const s = v.settings;
  const callback = `${config.publicUrl || "<your dashboard address>"}/api/youtube/callback`;
  return (
    <Page title="Settings" nav="settings">
      <div class="head">
        <div>
          <h1>Settings</h1>
          <p class="sub">What every show shares. Changes apply from the next run.</p>
        </div>
      </div>
      <SettingsTabs current="general" />
      <Flash msg={v.msg} kind={v.kind} />
      {v.secretsProblem ? (
        <div class="notice err" role="alert" data-testid="secrets-problem">
          {v.secretsProblem}
        </div>
      ) : null}
      <ReconnectNotice show={v.reconnect} />
      <form method="post" action="/settings" id="settings">
        <div class="grid">
          <section class="card" aria-labelledby="h-sched">
            <h2 id="h-sched">Schedule and posting</h2>
            <label for="runTime">Daily run time</label>
            <input id="runTime" name="runTime" type="time" value={s.runTime} required />
            <label for="timeZone">Time zone</label>
            <select id="timeZone" name="timeZone">
              {v.timeZones.map((z) => (
                <option value={z} selected={z === s.timeZone}>
                  {z}
                </option>
              ))}
            </select>
            <p class="hint">The time every show runs unless it has its own time.</p>
            <label class="check">
              <input type="checkbox" name="preview" value="1" checked={s.preview} /> Hold each video for my approval before posting
            </label>
            <label for="alertEmail">Alert email</label>
            <input id="alertEmail" name="alertEmail" type="email" value={s.alertEmail} />
            <p class="hint">Gets an email when a run fails, needs attention, or waits for approval.</p>
            <label for="videoProxy">Video proxy (optional)</label>
            <input id="videoProxy" name="videoProxy" type="text" maxlength={300} value={s.videoProxy} placeholder="socks5h://127.0.0.1:1055" autocomplete="off" spellcheck={false} data-testid="video-proxy" />
            <p class="hint">
              Only for shows that take video clips from the web. YouTube and some other sites turn servers away; with a proxy address here, a site that turns this server away is asked again through
              the proxy, and nothing else goes through it. Use socks5h://, socks5:// or http://, with a name and password in the address if the proxy needs them. Leave empty for none.
            </p>
          </section>
          <section class="card" aria-labelledby="h-mail" id="email-server">
            <h2 id="h-mail">Email server</h2>
            <p class="hint">
              The app sends its alert emails through this server (SMTP), with the sign-in your email provider gives you for sending mail from an app. Many providers need
              an "app password" made for this, not your normal password. Leave the server empty to send no email{v.smtpFromHost ? " other than through the SMTP_URL the server was started with" : ""}.
            </p>
            <label for="smtpHost">Server</label>
            <input id="smtpHost" name="smtpHost" type="text" value={s.smtpHost} placeholder="smtp.example.com" autocomplete="off" data-testid="smtp-host" />
            <div class="row">
              <div>
                <label for="smtpPort">Port</label>
                <input id="smtpPort" name="smtpPort" type="number" min="1" max="65535" step="1" value={String(s.smtpPort)} style="max-width:8em" />
              </div>
              <div>
                <label for="smtpSecurity">Security</label>
                <select id="smtpSecurity" name="smtpSecurity">
                  <option value="starttls" selected={s.smtpSecurity === "starttls"}>
                    STARTTLS (usually port 587)
                  </option>
                  <option value="tls" selected={s.smtpSecurity === "tls"}>
                    SSL/TLS (usually port 465)
                  </option>
                  <option value="none" selected={s.smtpSecurity === "none"}>
                    None, not encrypted (port 25)
                  </option>
                </select>
              </div>
            </div>
            <label for="smtpUser">User name</label>
            <input id="smtpUser" name="smtpUser" type="text" value={s.smtpUser} placeholder="you@example.com" autocomplete="off" />
            <SecretField name="smtpPassword" label="Password" ending={undefined} unreadable={Boolean(v.secretsProblem)} saved={v.secrets.smtpPassword ?? false} hint="Stored encrypted and never shown again. Leave empty to keep the saved one." />
            <label for="mailFrom">From</label>
            <input id="mailFrom" name="mailFrom" type="text" value={s.mailFrom} placeholder="Daily AI News <you@example.com>" autocomplete="off" />
            <p class="hint">Who the emails come from. Most servers only accept an address that belongs to the user name; empty uses the user name. Save, then press Test email below.</p>
          </section>
          <section class="card" aria-labelledby="h-video">
            <h2 id="h-video">Presenter and video</h2>
            <p class="notice small" data-testid="per-show-note">
              Each show has its own avatar, voice, engine, news sources, YouTube visibility and optional run time. Open a show from the{" "}
              <a href="/#shows">Dashboard</a> and set them on its Settings tab.
            </p>
            <label for="wordsPerMinute">Speaking pace (words a minute)</label>
            <input id="wordsPerMinute" name="wordsPerMinute" type="number" min="80" max="250" value={String(s.wordsPerMinute)} />
            <p class="hint">Sets the script length so videos last 1 to 5 minutes. Adjust if videos come out shorter or longer than expected.</p>
          </section>
          <section class="card" aria-labelledby="h-limits">
            <h2 id="h-limits">Cost and limits</h2>
            <label for="costPerMinute">HeyGen price per minute (US$)</label>
            <input id="costPerMinute" name="costPerMinute" type="number" step="0.01" min="0" value={String(s.costPerMinute)} />
            <p class="hint">HeyGen charges per minute of video by engine and does not report each video's price, so the dashboard estimates it from this.</p>
            <label for="monthlyVideoLimit">Monthly video limit</label>
            <input id="monthlyVideoLimit" name="monthlyVideoLimit" type="number" min="0" value={String(s.monthlyVideoLimit)} />
            <p class="hint">Runs stop making videos once this many were made this month. 0 means no limit.</p>
            <label for="timeoutMinutes">Give up on a run after (minutes)</label>
            <input id="timeoutMinutes" name="timeoutMinutes" type="number" min="1" value={String(s.timeoutMinutes)} />
            <label for="videoSize">Video size</label>
            <select id="videoSize" name="videoSize">
              <option value="1080p" selected={s.videoSize === "1080p"}>1080p (1920 by 1080)</option>
              <option value="720p" selected={s.videoSize === "720p"}>720p (1280 by 720), faster to put together</option>
            </select>
            <p class="hint">The test renders on the server show which one finishes in good time; see the README.</p>
          </section>
        </div>
        <VideoLookFields s={s} />
        <section class="card" aria-labelledby="h-keys">
          <h2 id="h-keys">Service keys</h2>
          <p class="hint">Keys are stored encrypted and never shown again after saving.</p>
          <div class="grid">
            <div>
              <SecretField name="heygenKey" label="HeyGen API key" ending={v.secretEndings?.heygenKey} unreadable={Boolean(v.secretsProblem)} saved={v.secrets.heygenKey ?? false} />
              <SecretField name="anthropicKey" label="AI writing service key (Anthropic)" ending={v.secretEndings?.anthropicKey} unreadable={Boolean(v.secretsProblem)} saved={v.secrets.anthropicKey ?? false} />
              <SecretField
                name="openaiKey"
                label="OpenAI key (optional)"
                ending={v.secretEndings?.openaiKey} unreadable={Boolean(v.secretsProblem)} saved={v.secrets.openaiKey ?? false}
                hint="Only needed by a show that picks OpenAI for writing, suggesting sources or choosing clips (on the show's Settings tab)."
              />
              <SecretField
                name="veniceKey"
                label="Venice key (optional)"
                ending={v.secretEndings?.veniceKey} unreadable={Boolean(v.secretsProblem)} saved={v.secrets.veniceKey ?? false}
                hint="Only needed by a show that picks Venice."
              />
              <SecretField name="newsApiKey" label="News service key (NewsAPI, optional)" ending={v.secretEndings?.newsApiKey} unreadable={Boolean(v.secretsProblem)} saved={v.secrets.newsApiKey ?? false} />
              <SecretField
                name="priceApiKey"
                label="Stock-price key (Alpha Vantage, free)"
                ending={v.secretEndings?.priceApiKey} unreadable={Boolean(v.secretsProblem)} saved={v.secrets.priceApiKey ?? false}
                hint="For stock charts on stories about listed companies. Without it those stories get a headline card."
              />
              <SecretField
                name="pixabayKey"
                label="Pixabay key (stock video and photos, free)"
                ending={v.secretEndings?.pixabayKey} unreadable={Boolean(v.secretsProblem)} saved={v.secrets.pixabayKey ?? false}
                hint="For a video clip on some stories (each show sets how many). Free at pixabay.com/api/docs. One of the two keys is enough."
              />
              <SecretField
                name="pexelsKey"
                label="Pexels key (stock video and photos, optional)"
                ending={v.secretEndings?.pexelsKey} unreadable={Boolean(v.secretsProblem)} saved={v.secrets.pexelsKey ?? false}
                hint="A second library, searched before Pixabay when its key is saved. From pexels.com/api, when Pexels is giving out keys."
              />
            </div>
            <div>
              <SecretField name="googleClientId" label="Google sign-in client ID" ending={v.secretEndings?.googleClientId} unreadable={Boolean(v.secretsProblem)} saved={v.secrets.googleClientId ?? false} />
              <SecretField
                name="googleClientSecret"
                label="Google sign-in client secret"
                ending={v.secretEndings?.googleClientSecret} unreadable={Boolean(v.secretsProblem)} saved={v.secrets.googleClientSecret ?? false}
                hint={`In Google Cloud, add this return address: ${callback}`}
              />
            </div>
          </div>
        </section>
        <div class="row" style="margin-bottom:16px">
          <button class="btn primary" type="submit" data-testid="save-settings">
            Save settings
          </button>
        </div>
      </form>
      <BackgroundSection s={s} stamp={v.stamp} />
      <section class="card" aria-labelledby="h-conn">
        <h2 id="h-conn">Connections</h2>
        <p>
          YouTube:{" "}
          <span class={`badge ${v.youtubeConnected && !v.reconnect ? "b-ok" : "b-warn"}`}>
            {v.reconnect ? "Needs reconnecting" : v.youtubeConnected ? "Connected" : "Not connected"}
          </span>{" "}
          <a class="btn" href="/api/youtube/connect">
            {v.youtubeConnected ? "Reconnect YouTube" : "Connect YouTube"}
          </a>
        </p>
        <p class="hint">Check that each service works with the saved keys:</p>
        <div class="row">
          <TestButton service="news" label="Test news sources" />
          <TestButton service="writer" label="Test AI writing" />
          <TestButton service="openai" label="Test OpenAI" />
          <TestButton service="venice" label="Test Venice" />
          <TestButton service="heygen" label="Test HeyGen" />
          <TestButton service="youtube" label="Test YouTube" />
          <TestButton service="email" label="Test email" />
          <TestButton service="prices" label="Test stock prices" />
          <TestButton service="pixabay" label="Test Pixabay" />
          <TestButton service="pexels" label="Test Pexels" />
        </div>
      </section>
      <ChangePassword fromEnvironment={v.passwordFromEnvironment ?? false} />
    </Page>
  );
}

const CLIP_STATE = (c: NonNullable<Run["clips"]>[number]) =>
  c.composed
    ? `Composed${c.composeSeconds ? ` in ${spanText(c.composeSeconds)}` : ""}`
    : c.error
      ? "Problem"
      : c.composeStartedAt
        ? `Composing now, ${c.composePercent ?? 0}%`
        : c.raw
          ? c.reused
            ? "Reused, waiting to compose"
            : "Rendered, waiting to compose"
          : c.heygenId
            ? "Rendering at HeyGen"
            : "Waiting";

/** Each presenter clip's progress (FR-13): rendered, composed, reused, or its problem. */
export function EpisodeClips({ run }: { run: Run }) {
  const clips = run.clips ?? [];
  const rendered = clips.filter((c) => c.raw).length;
  const composed = clips.filter((c) => c.composed).length;
  return (
    <section class="card" aria-labelledby="h-clips" data-testid="clips">
      <h2 id="h-clips">Clips</h2>
      <p class="small" data-testid="clip-progress">
        Presenter clips rendered: {rendered} of {clips.length} · composed: {composed} of {clips.length}
      </p>
      <table class="list">
        <thead>
          <tr>
            <th>Clip</th>
            <th>Length</th>
            <th>State</th>
          </tr>
        </thead>
        <tbody>
          {clips.map((c, i) => (
            <tr>
              <td data-label="Clip">{c.kind === "sign_on" ? "Sign-on" : c.kind === "sign_off" ? "Sign-off" : `Story ${i}: ${c.headline ?? ""}`}</td>
              <td data-label="Length" class="num">
                {c.rawSeconds ? `${Math.round(c.rawSeconds)} s` : "–"}
              </td>
              <td data-label="State">
                <span class={`badge ${c.composed ? "b-ok" : c.error ? "b-bad" : c.composeStartedAt ? "b-warn" : "b-info"}`} style="white-space:normal">
                  {CLIP_STATE(c)}
                </span>
                {c.error ? <div class="small">{c.error}</div> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
