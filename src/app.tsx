import { Hono, type Context } from "hono";
import { randomBytes } from "node:crypto";
import { checkPassword, clientIp, endSession, guard, isSecure, issueSession, limits } from "./auth";
import { acmeChallenge } from "./ops/https";
import { passwordProblem, passwordSource, savePassword } from "./dashboard-password";
import { clock, config, log } from "./config";
import * as pipeline from "./pipeline/run";
import { ActionError, composeAvailable } from "./pipeline/run";
import { PlainError } from "./retry";
import { nextRunAt, nextRuns } from "./scheduler";
import { DEFAULT_SHOW_ID, SHOW_LIMIT, type Show } from "./show-types";
import { allShows, applyLegacyFields, defaultShow, getShow } from "./shows/store";
import { showRoutes, showRows } from "./web/show-routes";
import { DashboardPage } from "./web/dashboard";
import { services } from "./services";
import { SECRET_NAMES, store, type SecretName } from "./store";
import { ACTIVE, byNewest, SettingsSchema, type Run, type RunSummary, type Settings } from "./types";
import { ConfirmApprovePage, ConfirmDeletePage, ConfirmRunPage, EpisodePage, EpisodesPage, LoginPage, SettingsPage, SetupPage } from "./web/pages";
import { videoRoutes } from "./web/video-routes";
import { clipRoutes } from "./web/clip-routes";
import { serverRoutes } from "./web/server-routes";
import { isLive } from "./golive";

const TIME_ZONES: string[] = (Intl as any).supportedValuesOf?.("timeZone") ?? ["UTC"];
if (!TIME_ZONES.includes("UTC")) TIME_ZONES.unshift("UTC");

/**
 * The shows the All episodes list can be filtered by: every show with episodes or still present, a
 * deleted or renamed show under the name its episodes carry (FR-43).
 */
export function showFilterList(runs: RunSummary[], shows: Show[]) {
  const out = new Map<string, { id: string; name: string; deleted: boolean }>();
  for (const s of shows) if (!s.deletedAt) out.set(s.id, { id: s.id, name: s.name, deleted: false });
  for (const r of runs) {
    if (out.has(r.showId)) continue;
    const s = shows.find((x) => x.id === r.showId);
    out.set(r.showId, { id: r.showId, name: s?.deletedAt ? s.name : r.showName, deleted: Boolean(s?.deletedAt) });
  }
  return [...out.values()];
}

function summary(r: RunSummary) {
  return {
    id: r.id,
    showId: r.showId,
    showName: r.showName,
    date: r.date,
    title: r.title ?? null,
    status: r.status,
    durationSec: r.video?.durationSec ?? null,
    youtubeUrl: r.youtube?.url ?? null,
  };
}

/** Which keys are saved (true or false each), their last four characters, and why they cannot be read, if so. */
async function secretInfo() {
  const status = await store.secretStatus();
  const flags = Object.fromEntries(SECRET_NAMES.map((n) => [n, n in status.endings])) as Record<SecretName, boolean>;
  return { flags, endings: status.endings, problem: status.problem };
}

const SECRET_LABELS: Record<SecretName, string> = {
  heygenKey: "HeyGen key",
  anthropicKey: "AI writing service key",
  newsApiKey: "news service key",
  googleClientId: "Google sign-in client ID",
  googleClientSecret: "Google sign-in client secret",
  youtubeRefreshToken: "YouTube connection",
  priceApiKey: "stock-price key",
  pexelsKey: "Pexels key",
  pixabayKey: "Pixabay key",
  smtpPassword: "email server password",
  openaiKey: "OpenAI key",
  veniceKey: "Venice key",
};
/** Why a filled-in field was not saved: browsers fill the dashboard password into password fields. */
const ignoredNote = (names: SecretName[]) =>
  names.length
    ? ` The ${names.map((n) => SECRET_LABELS[n]).join(" and ")} field held your dashboard password (the browser fills it in), so the saved key was kept.`
    : "";

/** The month's videos and cost; deleted episodes that made a video still count (they were paid for). */
async function monthStats() {
  const all = await store.spendRuns();
  const month = (await pipeline.today()).slice(0, 7);
  const runs = all.filter((r) => r.date.startsWith(month) && r.madeVideo);
  const cost = runs.reduce((a, r) => a + (r.video?.estimatedCost ?? 0), 0);
  return { count: runs.length, cost };
}

const bgStamp = (bg: Settings["background"]) => (bg.kind === "default" ? "default" : bg.imageId);

const reconnectNeeded = async () => Boolean((await store.state()).youtubeNeedsReconnect);

/**
 * Every typed value loses the spaces, tabs and line breaks at its start and end (inside a value,
 * such as a multi-line message, they stay), in nested lists too. A value of only whitespace becomes "".
 */
export function trimDeep(v: unknown): unknown {
  if (typeof v === "string") return v.trim();
  if (Array.isArray(v)) return v.map(trimDeep);
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype)
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trimDeep(x)]));
  return v;
}

/** Apply a settings change; secrets go to the encrypted store, the rest to settings. */
export async function updateSettings(input: Record<string, unknown>) {
  const current = await store.settings();
  // The background changes only through its own checked routes.
  const { background: _ignored, ...rest } = trimDeep(input) as Record<string, unknown>;
  const next = SettingsSchema.safeParse({ ...current, ...rest });
  if (!next.success) {
    const first = next.error.issues[0];
    const field = String(first?.path[0] ?? "");
    if (field === "signOn" || field === "signOff") throw new ActionError(`Could not save: ${first?.message ?? "the message is not valid"}.`, 400);
    throw new ActionError(`Could not save: ${first?.path.join(".") || "settings"} ${first?.message ?? "is not valid"}.`, 400);
  }
  for (const z of [next.data.timeZone]) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: z });
    } catch {
      throw new ActionError(`Unknown time zone "${z}".`, 400);
    }
  }
  await store.saveSettings(next.data);
  // Avatar, voice, engine, visibility and sources now belong to a show: given here, they change the default show.
  await applyLegacyFields(rest);
}

/** Settings as the API shows them: the older per-show fields are read from the default show. */
async function settingsView(): Promise<Settings> {
  const s = await store.settings();
  const d = await defaultShow();
  return { ...s, avatarId: d.avatarId, voiceId: d.voiceId, engine: d.engine, privacy: d.privacy, sources: d.sources, angledAvatarId: d.angledAvatarId };
}

function parseSources(text: string): Settings["sources"] {
  const out: Settings["sources"] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [name, url] = line.split("|").map((x) => x.trim());
    if (!name || !url) throw new ActionError(`Each source line needs a name, a "|" and a feed address: "${line.trim()}"`, 400);
    try {
      new URL(url);
    } catch {
      throw new ActionError(`"${url}" is not a web address.`, 400);
    }
    out.push({ name, url, enabled: true });
  }
  return out;
}

export async function testService(name: string): Promise<{ ok: boolean; message: string }> {
  const svc = services();
  try {
    switch (name) {
      case "heygen":
        return { ok: true, message: await svc.heygen.test() };
      case "youtube":
        return { ok: true, message: await svc.youtube.test() };
      case "writer":
        return { ok: true, message: await svc.writer.test() };
      case "openai":
      case "venice":
        return { ok: true, message: await svc.writer.test(name) };
      case "email":
        return { ok: true, message: await svc.mail.test((await store.settings()).alertEmail) };
      case "prices":
        return { ok: true, message: await svc.prices.test() };
      case "pexels":
      case "pixabay":
        return { ok: true, message: await svc.footage.test(name) };
      case "news": {
        const sources = (await defaultShow()).sources.filter((s) => s.enabled);
        const results = await Promise.all(
          sources.map((s) =>
            svc.news.fetchSource(s, { fresh: true }).then(
              (items) => ({ name: s.name, ok: true, n: items.length }),
              () => ({ name: s.name, ok: false, n: 0 }),
            ),
          ),
        );
        const bad = results.filter((r) => !r.ok).map((r) => r.name);
        const good = results.filter((r) => r.ok).length;
        if (!good) return { ok: false, message: "None of the news sources could be read." };
        return { ok: true, message: `${good} of ${results.length} sources answered.${bad.length ? ` Not answering: ${bad.join(", ")}.` : ""}` };
      }
      default:
        return { ok: false, message: "Unknown service." };
    }
  } catch (e) {
    return { ok: false, message: e instanceof PlainError ? e.message : "The test failed with an unexpected problem." };
  }
}

const redirectUri = (c: Context) => `${config.publicUrl || new URL(c.req.url).origin}/api/youtube/callback`;

/**
 * A changing request must come from the dashboard itself: when the browser names where it came from
 * (Origin, or else Referer), that must be this address. Together with the session cookie (SameSite=Lax),
 * this stops another site from deleting through a signed-in browser.
 */
export function sameOrigin(c: Context): boolean {
  const from = c.req.header("origin") || c.req.header("referer");
  if (!from || from === "null") return !from;
  try {
    const here = new URL(c.req.url);
    const there = new URL(from);
    const forwarded = c.req.header("x-forwarded-host");
    return there.host === here.host || (forwarded !== undefined && there.host === forwarded) || (config.publicUrl !== "" && there.origin === new URL(config.publicUrl).origin);
  } catch {
    return false;
  }
}

function back(c: Context, to: string, msg: string, kind: "ok" | "err" = "ok") {
  return c.redirect(`${to}?msg=${encodeURIComponent(msg)}&kind=${kind}`, 303);
}

export function createApp() {
  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof ActionError) return c.json({ error: err.message, needsConfirm: err.needsConfirm || undefined }, err.status);
    log.info(`request problem on ${c.req.path}: ${err.message}`);
    return c.json({ error: "Something went wrong." }, 500);
  });

  app.use("*", async (c, next) => {
    await next();
    if (config.production && isSecure(c)) c.header("Strict-Transport-Security", "max-age=31536000");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "same-origin");
  });
  app.get("/health", (c) => c.text("ok"));
  // Let's Encrypt's HTTP-01 check file, answered on plain http before any sign-in or redirect.
  app.get("/.well-known/acme-challenge/:token", (c) => {
    const answer = acmeChallenge(c.req.param("token"));
    return answer ? c.text(answer) : c.text("Not found", 404);
  });
  app.use("*", guard);

  // ---------- sign-in ----------
  app.get("/login", (c) => c.html(<LoginPage />));
  const tooMany = "Too many wrong passwords from this address. Wait 15 minutes, then try again.";
  app.post("/login", async (c) => {
    const body = await c.req.parseBody();
    if (!(await checkPassword(String(body.password ?? "")))) {
      if (!limits.login.hit(clientIp(c))) return c.html(<LoginPage error={tooMany} />, 429);
      return c.html(<LoginPage error="That password is not right." />, 401);
    }
    await issueSession(c);
    return c.redirect("/", 303);
  });
  app.post("/api/login", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { password?: string };
    if (!(await checkPassword(String(body.password ?? "")))) {
      if (!limits.login.hit(clientIp(c))) return c.json({ error: tooMany }, 429);
      return c.json({ error: "That password is not right." }, 401);
    }
    await issueSession(c);
    return c.json({ ok: true });
  });
  // First run: the guard sends every page here until a password is set, and away from here after.
  app.get("/setup", (c) => c.html(<SetupPage />));
  app.post("/setup", async (c) => {
    const ip = clientIp(c);
    if (!limits.setup.hit(ip) || !limits.setupAll.hit("all")) return c.html(<SetupPage error="Too many tries. Wait 15 minutes, then try again." />, 429);
    const body = await c.req.parseBody();
    const pw = String(body.password ?? "");
    const problem = passwordProblem(pw, String(body.again ?? ""));
    if (problem) return c.html(<SetupPage error={problem} />, 400);
    if (!(await savePassword(pw, { onlyIfNone: true }))) return c.redirect("/login", 303);
    log.info("The dashboard password was set on the set-up page.");
    await issueSession(c);
    return c.redirect("/", 303);
  });
  app.post("/settings/password", async (c) => {
    const body = await c.req.parseBody();
    if ((await passwordSource()) === "environment") return back(c, "/settings", "The password is set in the server's settings (DASHBOARD_PASSWORD), so it cannot be changed here.", "err");
    if (!(await checkPassword(String(body.current ?? "")))) {
      if (!limits.login.hit(clientIp(c))) return back(c, "/settings", tooMany, "err");
      return back(c, "/settings", "The current password is not right. The password was not changed.", "err");
    }
    const pw = String(body.password ?? "");
    const problem = passwordProblem(pw, String(body.again ?? ""));
    if (problem) return back(c, "/settings", `${problem} The password was not changed.`, "err");
    await savePassword(pw);
    log.info("The dashboard password was changed in Settings.");
    await issueSession(c);
    return back(c, "/settings", "Password changed. Other browsers signed in with the old password are signed out.");
  });
  app.post("/logout", (c) => {
    endSession(c);
    return c.redirect("/login", 303);
  });

  // ---------- JSON API ----------
  app.get("/api/episodes", async (c) => {
    const all = await store.allRuns();
    const show = c.req.query("show");
    return c.json({
      episodes: (show ? all.filter((r) => r.showId === show) : all).map(summary),
      showFilter: showFilterList(all, await allShows()),
      nextRun: await nextRunAt(),
      nextRuns: await nextRuns(),
      youtubeNeedsReconnect: await reconnectNeeded(),
    });
  });
  app.get("/api/episodes/:id", async (c) => {
    const run = await store.getRun(c.req.param("id"));
    if (!run) return c.json({ error: "Episode not found." }, 404);
    const actions = {
      retry: run.status === "failed" && !run.youtube,
      startOver: !run.youtube && ["failed", "needs_attention", "rejected", "skipped", "paused"].includes(run.status),
      continue: run.status === "paused",
      proceed: run.status === "needs_attention" && run.error?.code === "too_few",
      approve: run.status === "review",
      reject: run.status === "review",
      post: pipeline.canPost(run),
      delete: pipeline.deleteInfo(run, await pipeline.today()).allowed,
    };
    return c.json({ episode: run, actions });
  });
  app.post("/api/runs", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { confirm?: boolean; showId?: string; all?: boolean; stepByStep?: boolean };
    if (body.all) {
      const runs = await pipeline.runAllNow(Boolean(body.confirm));
      return c.json({ episodes: runs, episode: runs[0] }, 202);
    }
    const episode = await pipeline.runNow(Boolean(body.confirm), body.showId ? String(body.showId) : undefined, { stepByStep: body.stepByStep === true });
    await store.saveState({ lastRunShow: episode.showId });
    return c.json({ episode }, 202);
  });
  const actions: Record<string, (id: string) => Promise<Run>> = {
    retry: pipeline.retry,
    "start-over": pipeline.startOver,
    proceed: pipeline.proceedAnyway,
    approve: pipeline.approve,
    reject: pipeline.reject,
  };
  app.post("/api/episodes/:id/:action{retry|start-over|approve|reject|proceed|post}", async (c) => {
    const action = c.req.param("action");
    if (action === "approve" || action === "post") {
      // While the schedule is off, Approve and Post ask first.
      const body = (await c.req.json().catch(() => ({}))) as { confirm?: boolean };
      return c.json({ episode: await pipeline[action](c.req.param("id"), body.confirm === true) });
    }
    return c.json({ episode: await actions[action]!(c.req.param("id")) });
  });
  // Delete an episode: answers 409 with the confirmation text (needsConfirm) until { confirm: true } is sent.
  app.delete("/api/episodes/:id", async (c) => {
    if (!sameOrigin(c)) return c.json({ error: "This request did not come from the dashboard." }, 403);
    const body = (await c.req.json().catch(() => ({}))) as { confirm?: boolean };
    return c.json({ deleted: await pipeline.deleteEpisode(c.req.param("id"), body.confirm === true) });
  });
  app.put("/api/episodes/:id/script", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { script?: string };
    return c.json({ episode: await pipeline.editScript(c.req.param("id"), String(body.script ?? "")) });
  });
  app.get("/api/settings", async (c) => {
    const info = await secretInfo();
    return c.json({
      settings: await settingsView(),
      secrets: info.flags,
      secretEndings: info.endings,
      secretsProblem: info.problem ?? null,
      youtubeNeedsReconnect: await reconnectNeeded(),
    });
  });
  app.put("/api/settings", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
    const { secrets, ...rest } = body;
    await updateSettings(rest);
    let ignored: SecretName[] = [];
    if (secrets && typeof secrets === "object") {
      // A blank value keeps the saved key; null removes it.
      const patch: Partial<Record<SecretName, string | null>> = {};
      for (const n of SECRET_NAMES) if (typeof secrets[n] === "string" || secrets[n] === null) patch[n] = secrets[n];
      ignored = (await store.saveSecrets(patch)).ignored;
    }
    const info = await secretInfo();
    return c.json({ settings: await settingsView(), secrets: info.flags, secretEndings: info.endings, secretsProblem: info.problem ?? null, ignoredSecrets: ignored });
  });
  app.get("/api/heygen/choices", async (c) => {
    try {
      const [avatars, voices] = await Promise.all([services().heygen.listAvatars(), services().heygen.listVoices()]);
      return c.json({ avatars, voices });
    } catch (e) {
      return c.json({ error: e instanceof PlainError ? e.message : "HeyGen could not be reached." }, 502);
    }
  });
  serverRoutes(app);
  videoRoutes(app);
  clipRoutes(app);
  showRoutes(app);
  app.post("/api/test/:service", async (c) => c.json(await testService(c.req.param("service"))));

  app.get("/api/youtube/connect", async (c) => {
    if (!config.fake && (!(await store.secret("googleClientId")) || !(await store.secret("googleClientSecret"))))
      return back(c, "/settings", "Add the Google sign-in client ID and secret first, then connect YouTube.", "err");
    const state = randomBytes(16).toString("hex");
    await store.saveState({ oauthState: state });
    return c.redirect(await services().youtube.authUrl(state, redirectUri(c)));
  });
  app.get("/api/youtube/callback", async (c) => {
    const { code, state, error } = c.req.query();
    if (error || !code) return back(c, "/settings", "YouTube was not connected: permission was not given.", "err");
    if (!state || state !== (await store.state()).oauthState) return back(c, "/settings", "YouTube was not connected: the sign-in link expired. Try again.", "err");
    try {
      await services().youtube.exchangeCode(code, redirectUri(c));
    } catch (e) {
      return back(c, "/settings", e instanceof PlainError ? e.message : "YouTube could not be connected.", "err");
    }
    await store.saveState({ oauthState: "" });
    await pipeline.resumeAfterReconnect();
    return back(c, "/settings", "YouTube is connected.");
  });

  // ---------- pages ----------
  app.get("/", async (c) => {
    const all = await store.allRuns();
    const m = await monthStats();
    const rows = await showRows();
    const month = (await pipeline.today()).slice(0, 7);
    const byShow = new Map<string, { name: string; count: number; cost: number }>();
    for (const r of await store.spendRuns()) {
      if (!r.madeVideo || !r.date.startsWith(month)) continue;
      const e = byShow.get(r.showId) ?? { name: r.showName, count: 0, cost: 0 };
      e.count++;
      e.cost += r.video?.estimatedCost ?? 0;
      byShow.set(r.showId, e);
    }
    // The newest episode on YouTube of each show that still exists (the runs come newest first).
    const latest: RunSummary[] = [];
    for (const { show } of rows) {
      const r = all.find((x) => x.showId === show.id && x.youtube);
      if (r) latest.push(r);
    }
    latest.sort(byNewest);
    // List or tiles: the choice is kept, so the Dashboard opens the same way next time.
    const state = await store.state();
    const asked = c.req.query("view");
    const view = asked === "tiles" || asked === "list" ? asked : (state.showView ?? "list");
    if (view !== (state.showView ?? "list")) await store.saveState({ showView: view });
    return c.html(
      <DashboardPage
        latest={latest}
        rows={rows}
        view={view}
        limit={SHOW_LIMIT}
        lastShow={state.lastRunShow}
        costByShow={[...byShow.values()]}
        settings={await store.settings()}
        nextRun={await nextRunAt()}
        reconnect={await reconnectNeeded()}
        fake={config.fake}
        composeProblem={composeAvailable.ok ? undefined : composeAvailable.why}
        monthCount={m.count}
        monthCost={m.cost}
        active={all.some((r) => ACTIVE.includes(r.status))}
        episodes={all.length}
        msg={c.req.query("msg")}
        kind={c.req.query("kind")}
      />,
    );
  });
  // Every show's episodes in one list, those of deleted shows too (FR-43).
  app.get("/episodes", async (c) => {
    const all = await store.allRuns();
    const filterShow = c.req.query("show") || undefined;
    return c.html(
      <EpisodesPage
        runs={filterShow ? all.filter((r) => r.showId === filterShow) : all}
        filter={showFilterList(all, await allShows())}
        filterShow={filterShow}
        settings={await store.settings()}
        msg={c.req.query("msg")}
        kind={c.req.query("kind")}
      />,
    );
  });
  app.post("/run-now", async (c) => {
    const body = await c.req.parseBody();
    const showId = body.showId ? String(body.showId) : undefined;
    // Pressed on a show's own Episodes tab: messages go back there.
    const from = body.from && (await getShow(String(body.from))) ? String(body.from) : undefined;
    const home = from ? `/shows/${from}` : "/";
    const stepByStep = body.stepByStep === "1";
    try {
      if (showId === "all") {
        const runs = await pipeline.runAllNow(body.confirm === "1");
        return back(c, "/", `Started ${runs.length} run${runs.length === 1 ? "" : "s"}: ${runs.map((r) => r.showName).join(", ")}.`);
      }
      const run = await pipeline.runNow(body.confirm === "1", showId, { stepByStep });
      await store.saveState({ lastRunShow: run.showId });
      return c.redirect(`/episodes/${run.id}`, 303);
    } catch (e) {
      if (e instanceof ActionError && e.needsConfirm) return c.html(<ConfirmRunPage message={e.message} showId={showId} from={from} stepByStep={stepByStep} />);
      if (e instanceof ActionError) return back(c, home, e.message, "err");
      throw e;
    }
  });
  app.get("/episodes/:id", async (c) => {
    const run = await store.getRun(c.req.param("id"));
    if (!run) return c.notFound();
    const show = await getShow(run.showId ?? DEFAULT_SHOW_ID);
    return c.html(
      <EpisodePage run={run} settings={await store.settings()} reconnect={await reconnectNeeded()} showId={show?.id} msg={c.req.query("msg")} kind={c.req.query("kind")} />,
    );
  });
  // The confirmation page for deleting an episode (the Delete button and the right-click menu open it).
  app.get("/episodes/:id/delete", async (c) => {
    const run = await store.getRun(c.req.param("id"));
    if (!run) return c.notFound();
    return c.html(<ConfirmDeletePage run={run} info={pipeline.deleteInfo(run, await pipeline.today())} />);
  });
  app.post("/episodes/:id/delete", async (c) => {
    const id = c.req.param("id");
    if (!sameOrigin(c)) return c.text("This request did not come from the dashboard.", 403);
    const body = await c.req.parseBody();
    if (body.confirm !== "1") return c.redirect(`/episodes/${encodeURIComponent(id)}/delete`, 303);
    try {
      // Back to the show the episode belonged to, or to the full list when that show is gone.
      const was = await store.getRun(id);
      const show = was ? await getShow(was.showId ?? DEFAULT_SHOW_ID) : undefined;
      const done = await pipeline.deleteEpisode(id, true);
      return back(c, show ? `/shows/${show.id}` : "/episodes", done.wasOnYouTube ? "Episode deleted from the app. Its YouTube video was not touched." : "Episode deleted.");
    } catch (e) {
      if (e instanceof ActionError) return back(c, e.status === 404 ? "/episodes" : `/episodes/${encodeURIComponent(id)}`, e.message, "err");
      throw e;
    }
  });
  const DONE: Record<string, string> = {
    retry: "Retrying from the step that failed.",
    "start-over": "Starting over from gathering news.",
    proceed: "Making the episode with the stories that were found.",
    approve: "Approved. Posting to YouTube.",
    post: "Posting to YouTube.",
    reject: "Rejected. The video will not be posted.",
  };
  app.post("/episodes/:id/:action{retry|start-over|approve|reject|proceed|post}", async (c) => {
    const id = c.req.param("id");
    const action = c.req.param("action");
    const posts = action === "approve" || action === "post";
    try {
      if (posts && !(await isLive())) await pipeline[action](id, false);
      else if (action === "post") await pipeline.post(id);
      else await actions[action]!(id);
      return back(c, `/episodes/${id}`, DONE[action]!);
    } catch (e) {
      if (e instanceof ActionError && e.needsConfirm && posts) return c.html(<ConfirmApprovePage id={id} message={e.message} />);
      if (e instanceof ActionError) return back(c, `/episodes/${id}`, e.message, "err");
      throw e;
    }
  });
  app.post("/episodes/:id/script", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.parseBody();
    try {
      const run = await pipeline.editScript(id, String(body.script ?? ""));
      return back(c, `/episodes/${id}`, run.status === "paused" ? "Script saved. Nothing has been made yet; approve the step to go on." : "Script saved. The video is being made again.");
    } catch (e) {
      if (e instanceof ActionError) return back(c, `/episodes/${id}`, e.message, "err");
      throw e;
    }
  });

  app.get("/settings", async (c) => {
    let avatars, voices, choicesError: string | undefined;
    const info = await secretInfo();
    const flags = info.flags;
    if (info.problem) choicesError = info.problem;
    else if (flags.heygenKey) {
      try {
        [avatars, voices] = await Promise.race([
          Promise.all([services().heygen.listAvatars(), services().heygen.listVoices()]),
          new Promise<never>((_, rej) => setTimeout(() => rej(new PlainError("HeyGen took too long to list avatars and voices.")), 8000)),
        ]);
      } catch (e) {
        choicesError = `Could not load the avatar and voice lists: ${e instanceof PlainError ? e.message : "HeyGen could not be reached."} You can type their IDs instead.`;
      }
    } else choicesError = "Save a HeyGen key to choose from your avatars and voices.";
    return c.html(
      <SettingsPage
        settings={await settingsView()}
        secrets={flags}
        secretEndings={info.endings}
        secretsProblem={info.problem}
        smtpFromHost={Boolean(config.smtpUrl)}
        avatars={avatars}
        voices={voices}
        choicesError={choicesError}
        reconnect={await reconnectNeeded()}
        youtubeConnected={flags.youtubeRefreshToken ?? false}
        timeZones={TIME_ZONES}
        passwordFromEnvironment={(await passwordSource()) === "environment"}
        stamp={bgStamp((await store.settings()).background)}
        msg={c.req.query("msg")}
        kind={c.req.query("kind")}
      />,
    );
  });
  app.post("/settings", async (c) => {
    const b = await c.req.parseBody();
    const str = (k: string) => String(b[k] ?? "").trim();
    try {
      await updateSettings({
        runTime: str("runTime"),
        timeZone: str("timeZone"),
        // These now live on each show's page; an older form that still sends them changes the default show.
        ...(b.avatarId !== undefined ? { avatarId: str("avatarId") } : {}),
        ...(b.voiceId !== undefined ? { voiceId: str("voiceId") } : {}),
        ...(b.engine !== undefined ? { engine: str("engine") } : {}),
        ...(b.privacy !== undefined ? { privacy: str("privacy") } : {}),
        ...(b.sources !== undefined ? { sources: parseSources(String(b.sources)) } : {}),
        preview: b.preview === "1",
        wordsPerMinute: Number(str("wordsPerMinute")),
        costPerMinute: Number(str("costPerMinute")),
        monthlyVideoLimit: Number(str("monthlyVideoLimit")),
        timeoutMinutes: Number(str("timeoutMinutes")),
        ...(b.videoSize !== undefined ? { videoSize: str("videoSize") } : {}),
        alertEmail: str("alertEmail"),
        ...(b.videoProxy !== undefined ? { videoProxy: str("videoProxy") } : {}),
        // The email server (a form without these fields leaves it as it is).
        ...(b.smtpHost !== undefined
          ? { smtpHost: str("smtpHost"), smtpPort: Number(str("smtpPort") || 587), smtpSecurity: str("smtpSecurity") || "starttls", smtpUser: str("smtpUser"), mailFrom: str("mailFrom") }
          : {}),
        // Spoken word for word: only the ends are trimmed (on save) and the browser's line endings made plain.
        ...(b.signOn !== undefined ? { signOn: String(b.signOn).replace(/\r\n/g, "\n") } : {}),
        ...(b.signOff !== undefined ? { signOff: String(b.signOff).replace(/\r\n/g, "\n") } : {}),
        ...(b.angledAvatarId !== undefined ? { angledAvatarId: str("angledAvatarId") } : {}),
      });
      // A field left blank keeps the saved key.
      const patch: Partial<Record<SecretName, string>> = {};
      for (const n of ["heygenKey", "anthropicKey", "newsApiKey", "googleClientId", "googleClientSecret", "priceApiKey", "pexelsKey", "pixabayKey", "smtpPassword", "openaiKey", "veniceKey"] as const) if (str(n)) patch[n] = str(n);
      const { ignored } = await store.saveSecrets(patch);
      return back(c, "/settings", `Settings saved. They apply from the next run.${ignoredNote(ignored)}`);
    } catch (e) {
      if (e instanceof ActionError) return back(c, "/settings", e.message, "err");
      throw e;
    }
  });
  app.post("/settings/test/:service", async (c) => {
    const r = await testService(c.req.param("service"));
    return back(c, "/settings", r.message, r.ok ? "ok" : "err");
  });

  return app;
}

export { clock };
