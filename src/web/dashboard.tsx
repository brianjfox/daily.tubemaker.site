// The Dashboard: each show's most recently published episode, then the show chooser (a list, one
// show per line, or tiles made of each show's background with its avatar over it). Choosing a show
// opens the show interface (src/web/show-pages.tsx).
import type { RunSummary, Settings } from "../types";
import { Flash, Page, StatusBadge, fmtDay } from "./layout";
import { ReconnectNotice } from "./pages";
import { cap, summaryOf, type ShowRow } from "./show-pages";

type Msg = { msg?: string; kind?: string };

export type ShowView = "list" | "tiles";

export type DashboardView = {
  /** One entry per show that has published an episode: its newest one on YouTube. Newest first. */
  latest: RunSummary[];
  rows: ShowRow[];
  view: ShowView;
  limit: number;
  settings: Settings;
  nextRun: string;
  reconnect: boolean;
  fake: boolean;
  /** Why videos cannot be put together on this server (ffmpeg missing), if so. */
  composeProblem?: string;
  monthCount: number;
  monthCost: number;
  costByShow: { name: string; count: number; cost: number }[];
  /** The show picked last time for Run now, offered first. */
  lastShow?: string;
  /** An episode is being made right now, so the page keeps itself up to date. */
  active: boolean;
  /** How many episodes there are in all, published or not. */
  episodes: number;
} & Msg;

/** YouTube's own still for a posted video, from its link; undefined for a link that is not a YouTube video. */
export function youtubeThumb(url: string): string | undefined {
  const id = /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/.exec(url)?.[1];
  return id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : undefined;
}

function Latest({ runs }: { runs: RunSummary[] }) {
  if (!runs.length)
    return (
      <p class="card muted" data-testid="latest-empty">
        No episode has been published yet. Once a show posts one to YouTube, it appears here.
      </p>
    );
  return (
    <div class="latest" data-testid="latest">
      {runs.map((r) => {
        const thumb = r.youtube ? youtubeThumb(r.youtube.url) : undefined;
        return (
          <article class="card" data-testid="latest-episode" data-show={r.showId} data-key={`latest-${r.showId}`}>
            {thumb ? (
              <a href={`/episodes/${r.id}`} tabindex={-1} aria-hidden="true">
                <img class="thumb" src={thumb} alt="" loading="lazy" />
              </a>
            ) : null}
            <a href={`/shows/${r.showId}`} class="small" style="font-weight:600">
              {r.showName}
            </a>
            <a href={`/episodes/${r.id}`}>
              <strong>{r.title || `Episode ${r.id}`}</strong>
            </a>
            <span class="muted small">
              {fmtDay(r.date)}
              {r.youtube ? (
                <>
                  {" · "}
                  <a href={r.youtube.url} target="_blank" rel="noopener">
                    Watch on YouTube
                  </a>
                </>
              ) : null}
            </span>
          </article>
        );
      })}
    </div>
  );
}

function ShowList({ rows }: { rows: ShowRow[] }) {
  return (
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
          </tr>
        </thead>
        <tbody>
          {rows.map(({ show: s, nextRun, last }) => (
            <tr data-testid="show-row" data-key={`show-${s.id}`}>
              <td data-label="Show">
                <div class="row">
                  {s.avatarPreview ? <img src={s.avatarPreview} alt="" width="40" height="40" style="border-radius:50%;object-fit:cover" /> : null}
                  <a href={`/shows/${s.id}`} data-testid="show-link">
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
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Each show as a picture: its background as the video shows it, its current avatar over that, its name along the bottom. */
function ShowTiles({ rows }: { rows: ShowRow[] }) {
  return (
    <div class="tiles" data-testid="show-tiles">
      {rows.map(({ show: s, stamp }) => (
        <a class="tile" href={`/shows/${s.id}`} data-testid="show-tile" aria-label={`${s.name}, switched ${s.enabled ? "on" : "off"}`}>
          <img class="bg" src={`/api/shows/${s.id}/background/preview.png?v=${stamp}`} alt="" loading="lazy" />
          {s.avatarPreview ? <img class="who" src={s.avatarPreview} alt="" loading="lazy" /> : null}
          <span class="cap">
            <strong>{s.name}</strong>
            <span class={`badge ${s.enabled ? "b-ok" : "b-muted"}`}>{s.enabled ? "On" : "Off"}</span>
          </span>
        </a>
      ))}
    </div>
  );
}

export function DashboardPage(p: DashboardView) {
  const tz = p.settings.timeZone;
  const shows = p.rows.map((r) => r.show);
  const enabled = shows.filter((s) => s.enabled);
  const minutes = enabled.length * 5;
  return (
    <Page title="Dashboard" nav="dashboard" refresh={p.active ? 10 : undefined}>
      <div class="head">
        <div>
          <h1>Dashboard</h1>
          <p class="sub">
            Next automatic run {p.nextRun} ({tz}). Posting: {p.settings.preview ? "waits for your approval" : "automatic"}.
          </p>
        </div>
        <form method="post" action="/run-now" class="row">
          {shows.length ? (
            <>
              <label for="run-show" class="small" style="margin:0">
                Show
              </label>
              <select id="run-show" name="showId" data-testid="run-show" style="width:auto">
                {shows.map((s) => (
                  <option value={s.id} selected={s.id === p.lastShow}>
                    {s.name}
                    {s.enabled ? "" : " (off)"}
                  </option>
                ))}
                <option value="all">Run all enabled shows</option>
              </select>
            </>
          ) : null}
          <label class="check small" style="margin:0" title="Stop for your approval after the stories, the script, the video clips and the pictures, before anything is sent to HeyGen">
            <input type="checkbox" name="stepByStep" value="1" data-testid="step-by-step" /> Step by step
          </label>
          <button class="btn primary" type="submit" data-testid="run-now">
            Run now
          </button>
        </form>
      </div>
      <Flash msg={p.msg} kind={p.kind} />
      <ReconnectNotice show={p.reconnect} />
      {p.composeProblem ? (
        <div class="notice warn" role="alert" data-testid="ffmpeg-missing">
          {p.composeProblem} <a href="/server">Settings, Server tab</a>
        </div>
      ) : null}
      {p.fake ? <div class="notice warn">Trial mode: news, writing, HeyGen and YouTube are stand-ins. Nothing is posted and nothing is charged.</div> : null}
      <p class="muted small">
        This month: {p.monthCount} video{p.monthCount === 1 ? "" : "s"} made
        {p.settings.monthlyVideoLimit ? ` of ${p.settings.monthlyVideoLimit} allowed` : ""}, estimated cost ${p.monthCost.toFixed(2)}.
        {p.costByShow.length > 1 ? <span data-testid="cost-by-show"> By show: {p.costByShow.map((c) => `${c.name} ${c.count} (${"$"}${c.cost.toFixed(2)})`).join(", ")}.</span> : null}
      </p>

      <div class="head" style="margin-top:24px">
        <h2 style="margin:0">Latest published episodes</h2>
        {p.episodes ? (
          <a href="/episodes" data-testid="all-episodes">
            All {p.episodes} episode{p.episodes === 1 ? "" : "s"}
          </a>
        ) : null}
      </div>
      <Latest runs={p.latest} />

      <div class="head" id="shows" style="margin-top:24px">
        <div>
          <h2 style="margin:0">Shows</h2>
          <p class="sub small">
            Choose a show to see its episodes, audience, humor and settings. {p.rows.length} of {p.limit} shows.
          </p>
        </div>
        <div class="row">
          <div class="seg" role="group" aria-label="How the shows are listed" data-testid="show-view">
            <a href="/?view=list#shows" aria-current={p.view === "list" ? "true" : undefined}>
              List
            </a>
            <a href="/?view=tiles#shows" aria-current={p.view === "tiles" ? "true" : undefined}>
              Tiles
            </a>
          </div>
          <a class="btn primary" href="/shows/new" data-testid="new-show">
            New show
          </a>
        </div>
      </div>
      {enabled.length ? (
        <p class="small muted" data-testid="next-runs">
          Next runs:{" "}
          {p.rows
            .filter((r) => r.show.enabled)
            .map((r) => `${r.show.name} ${r.nextRun}`)
            .join(" · ")}
        </p>
      ) : null}
      {enabled.length > 1 ? (
        <p class="notice warn small" data-testid="minutes-estimate">
          {enabled.length} shows are switched on: up to {minutes} minutes of video a day, about ${(minutes * p.settings.costPerMinute).toFixed(2)} a day at most at
          your HeyGen price per minute. The monthly video limit in Settings counts every show.
        </p>
      ) : null}
      {p.view === "tiles" ? <ShowTiles rows={p.rows} /> : <ShowList rows={p.rows} />}
    </Page>
  );
}
