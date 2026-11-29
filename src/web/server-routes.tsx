// The server's own controls (all behind the password): go-live (IR-15), the import from the old app
// (IR-14), disk, clean-up and backups (FR-66, NFR-9, NFR-22), the finished video file, the ticker
// preview (IR-12), each presenter's placing mode and framing check (FR-27, FR-50), and the optional
// tick address (FR-68).
import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import type { Context, Hono } from "hono";
import { checkFfmpeg } from "../compose/ffmpeg";
import { clock, config, log } from "../config";
import { isLive, setLive } from "../golive";
import { avatarCapabilities, MODE_LABEL, saveCapability, type PresenterMode } from "../heygen/presenter";
import { importDefaults, importFromOldApp, importLog, type ImportReport } from "../migrate/import";
import { listBackups, runBackup, spaceConfigured } from "../ops/backup";
import { cleanUp } from "../ops/cleanup";
import { diskUsage, gb } from "../ops/disk";
import { ActionError, advanceActive, drivesInBackground, post, today } from "../pipeline/run";
import { tickerQuotes } from "../prices/cache";
import { PlainError } from "../retry";
import { tick } from "../scheduler";
import { getShow } from "../shows/store";
import { store } from "../store";
import { buildTicker, cleanSymbols, NOT_ADVICE, tickerText } from "../ticker/build";
import { PRESET_NAMES } from "../video/presets";
import { Flash, fmtDateTime, Page } from "./layout";
import { httpsView, type HttpsView } from "../ops/https";
import { videoToolsView, type VideoToolsView } from "../ops/video-tools";
import { HttpsPanel, systemRoutes, VideoToolsPanel } from "./system-panels";

function back(c: Context, to: string, msg: string, kind: "ok" | "err" = "ok") {
  return c.redirect(`${to}?msg=${encodeURIComponent(msg)}&kind=${kind}`, 303);
}
const sameText = (a: string, b: string) => timingSafeEqual(createHmac("sha256", "t").update(a).digest(), createHmac("sha256", "t").update(b).digest());

async function diskView() {
  const d = diskUsage();
  return { ...d, usedPercent: Math.round(d.usedShare * 100), text: `${gb(d.used)} used of ${gb(d.total)} (${gb(d.free)} free)` };
}
async function backupView() {
  const st = await store.state();
  return { configured: spaceConfigured(), last: st.lastBackup ?? null };
}
async function cleanupView() {
  const s = await store.settings();
  return { keepClipsDays: s.keepClipsDays, keepFinalDays: s.keepFinalDays };
}

/** The headlines of the show's last episode (or examples) with its stock list, for the plain preview. */
async function tickerPreview(showId: string, symbolsGiven?: string | string[]) {
  const show = await getShow(showId);
  if (!show) throw new ActionError("Show not found.", 404);
  const r = symbolsGiven !== undefined ? cleanSymbols(symbolsGiven) : { symbols: show.tickerSymbols };
  if ("problem" in r && r.problem) throw new ActionError(r.problem, 400);
  const runs = (await store.allRuns()).filter((x) => x.showId === showId);
  let headlines: string[] = [];
  for (const s of runs) {
    const run = await store.getRun(s.id);
    if (run?.parts?.length) {
      headlines = run.parts.map((p) => p.headline);
      break;
    }
  }
  if (!headlines.length) headlines = ["Example headline: the first story of the day", "Example headline: the second story"];
  const { quotes, problems } = r.symbols.length ? await tickerQuotes(r.symbols) : { quotes: [], problems: [] };
  const items = buildTicker(headlines, quotes);
  return { symbols: r.symbols, text: tickerText(items), items, problems, notAdvice: quotes.length ? NOT_ADVICE : undefined };
}

export function serverRoutes(app: Hono) {
  app.get("/api/health", (c) => c.json({ ok: true }));

  // The old Cloudflare tick address, kept optional (FR-68): with TICK_TOKEN set, a call only checks for due work.
  app.on(["GET", "POST"], "/api/tick", async (c) => {
    const secret = process.env.TICK_TOKEN || "";
    if (!secret) return c.json({ error: "Ticking from outside is off: the server keeps its own schedule." }, 404);
    const auth = c.req.header("authorization") || "";
    const given = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : c.req.query("token") || "";
    if (!sameText(given, secret)) return c.json({ error: "Wrong or missing token." }, 401);
    await tick().catch((e) => log.info(`schedule problem: ${(e as Error).message}`));
    if (!drivesInBackground()) await advanceActive();
    return c.json({ ok: true, time: clock.now().toISOString() });
  });

  // ---------- go live ----------
  app.get("/api/golive", async (c) => c.json({ live: await isLive(), changedAt: (await store.state()).liveChangedAt ?? null }));
  app.post("/api/golive", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { live?: boolean; confirm?: boolean };
    const on = body.live === true;
    if (on && !(await isLive()) && body.confirm !== true)
      throw new ActionError("Before going live, run the import once more so today's posts by the old app are known, and make sure the old app's schedule is stopped. Then confirm.", 409, true);
    await setLive(on);
    log.info(on ? "go-live turned on: the schedule runs and episodes post" : "go-live turned off: nothing posts");
    return c.json({ live: on });
  });

  // ---------- disk, clean-up and backups ----------
  app.get("/api/status/disk", async (c) => c.json(await diskView()));
  app.get("/api/settings/cleanup", async (c) => c.json(await cleanupView()));
  app.put("/api/settings/cleanup", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { keepClipsDays?: unknown; keepFinalDays?: unknown };
    const s = await store.settings();
    const n = (v: unknown, d: number) => (v === undefined ? d : Number(v));
    const next = { ...s, keepClipsDays: n(body.keepClipsDays, s.keepClipsDays), keepFinalDays: n(body.keepFinalDays, s.keepFinalDays) };
    if (![next.keepClipsDays, next.keepFinalDays].every((x) => Number.isInteger(x) && x >= 0 && x <= 3650))
      throw new ActionError("Clean-up periods are whole numbers of days, from 0 up.", 400);
    await store.saveSettings(next);
    return c.json(await cleanupView());
  });
  app.post("/api/cleanup/run", async (c) => c.json(await cleanUp()));
  app.get("/api/status/backup", async (c) => c.json(await backupView()));
  app.post("/api/backup/run", async (c) => c.json(await runBackup()));
  app.get("/api/status/ffmpeg", async (c) => c.json(await checkFfmpeg()));

  // ---------- import from the old app ----------
  const source = (body: Record<string, unknown>) => {
    const d = importDefaults();
    return {
      accountId: String(body.accountId || d.accountId).trim(),
      databaseId: String(body.databaseId || d.databaseId).trim(),
      token: String(body.token || process.env.CF_API_TOKEN || "").trim(),
    };
  };
  const doImport = async (body: Record<string, unknown>, write: boolean) => {
    try {
      return await importFromOldApp(source(body), { write, ...(body.oldSecretKey ? { oldSecretKey: String(body.oldSecretKey) } : {}) });
    } catch (e) {
      if (e instanceof PlainError) throw new ActionError(e.message, 400);
      throw e;
    }
  };
  app.post("/api/import/preview", async (c) => c.json(await doImport((await c.req.json().catch(() => ({}))) as Record<string, unknown>, false)));
  app.post("/api/import/run", async (c) => c.json(await doImport((await c.req.json().catch(() => ({}))) as Record<string, unknown>, true)));
  app.get("/api/import/log", async (c) => c.json({ log: await importLog() }));

  // ---------- the finished video file ----------
  app.get("/api/episodes/:id/video", async (c) => {
    const run = await store.getRun(c.req.param("id"));
    if (!run) return c.json({ error: "Episode not found." }, 404);
    const path = run.video?.filePath;
    if (!path || !existsSync(path))
      return c.json({ error: run.finalRemovedAt ? `The video file was removed by clean-up on ${run.finalRemovedAt.slice(0, 10)}; the YouTube copy is not affected.` : "This episode has no video file on the server." }, 410);
    const file = Bun.file(path);
    if (file.size < 1000 && (await file.text()).startsWith("{")) return c.json({ standIn: true, note: "Made with the stand-in for ffmpeg; there is no real video." });
    return new Response(file, { headers: { "content-type": "video/mp4", "cache-control": "private, no-store" } });
  });

  // ---------- ticker preview, presenter placing and framing ----------
  app.post("/api/shows/:id/ticker-preview", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { symbols?: string | string[] };
    return c.json(await tickerPreview(c.req.param("id"), body.symbols));
  });
  app.get("/api/avatars/capabilities", async (c) => c.json({ avatars: await avatarCapabilities() }));
  app.put("/api/avatars/:id/capability", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { mode?: string; framingChecked?: boolean };
    const id = c.req.param("id");
    const patch: Parameters<typeof saveCapability>[1] = {};
    if (body.mode !== undefined) {
      if (!["transparent", "green", "fallback"].includes(body.mode)) throw new ActionError("The presenter mode is see-through, green or fallback.", 400);
      patch.mode = body.mode as PresenterMode;
      patch.reason = "Set by the owner";
    }
    if (body.framingChecked !== undefined) patch.validatedPresets = body.framingChecked ? [...PRESET_NAMES] : [];
    return c.json({ avatar: id, capability: await saveCapability(id, patch) });
  });
  // The show page's form for the same.
  app.post("/shows/:id/presenter", async (c) => {
    const show = await getShow(c.req.param("id"));
    if (!show) return c.notFound();
    const body = await c.req.parseBody();
    if (!show.avatarId) return back(c, `/shows/${show.id}`, "Pick an avatar first.", "err");
    const patch: Parameters<typeof saveCapability>[1] = {};
    if (body.mode && ["transparent", "green", "fallback"].includes(String(body.mode))) patch.mode = String(body.mode) as PresenterMode;
    if (body.framing === "checked") patch.validatedPresets = [...PRESET_NAMES];
    if (body.framing === "unchecked") patch.validatedPresets = [];
    await saveCapability(show.avatarId, { ...patch, reason: "Set by the owner" });
    return back(c, `/shows/${show.id}`, "Presenter placing saved.");
  });
  app.post("/shows/:id/ticker-preview", async (c) => {
    const body = await c.req.parseBody();
    try {
      const p = await tickerPreview(c.req.param("id"), String(body.tickerSymbols ?? ""));
      return back(c, `/shows/${c.req.param("id")}`, `Ticker preview: ${p.text}${p.problems.length ? ` (${p.problems.join(" ")})` : ""}`);
    } catch (e) {
      if (e instanceof ActionError) return back(c, `/shows/${c.req.param("id")}`, e.message, "err");
      throw e;
    }
  });

  // ---------- the Server page ----------
  systemRoutes(app);
  app.get("/server", async (c) => {
    const [video, https] = await Promise.all([videoToolsView(), httpsView()]);
    const ff = { ok: video.ready, message: video.message };
    let backups: string[] = [];
    if (spaceConfigured()) backups = await listBackups().catch(() => []);
    return c.html(
      <ServerPage
        live={await isLive()}
        disk={await diskView()}
        backup={await backupView()}
        backups={backups}
        cleanup={await cleanupView()}
        ffmpeg={ff}
        video={video}
        https={https}
        importLog={await importLog()}
        defaults={importDefaults()}
        timeZone={(await store.settings()).timeZone}
        msg={c.req.query("msg")}
        kind={c.req.query("kind")}
      />,
    );
  });
  app.post("/server/golive", async (c) => {
    const body = await c.req.parseBody();
    const on = body.live === "on";
    if (on && body.confirm !== "1") return back(c, "/server", "Tick the box to confirm the old app's schedule is stopped, then press Go live.", "err");
    await setLive(on);
    return back(c, "/server", on ? "Live: the schedule runs and episodes post to YouTube." : "Schedule off: nothing posts.");
  });
  app.post("/server/cleanup", async (c) => {
    const body = await c.req.parseBody();
    const s = await store.settings();
    const a = Number(body.keepClipsDays);
    const b = Number(body.keepFinalDays);
    if (![a, b].every((x) => Number.isInteger(x) && x >= 0 && x <= 3650)) return back(c, "/server", "Clean-up periods are whole numbers of days, from 0 up.", "err");
    await store.saveSettings({ ...s, keepClipsDays: a, keepFinalDays: b });
    return back(c, "/server", "Clean-up periods saved.");
  });
  app.post("/server/backup", async (c) => {
    const r = await runBackup();
    return back(c, "/server", r.message, r.ok ? "ok" : "err");
  });
  app.post("/server/import", async (c) => {
    const body = (await c.req.parseBody()) as Record<string, unknown>;
    const write = body.action === "run";
    try {
      const report = await doImport(body, write);
      return c.html(
        <ServerPage
          live={await isLive()}
          disk={await diskView()}
          backup={await backupView()}
          backups={[]}
          cleanup={await cleanupView()}
          ffmpeg={{ ok: true, message: "" }}
          video={await videoToolsView()}
          https={await httpsView(false)}
          importLog={await importLog()}
          defaults={{ ...importDefaults(), accountId: String(body.accountId ?? ""), databaseId: String(body.databaseId ?? "") }}
          timeZone={(await store.settings()).timeZone}
          report={report}
          msg={write ? "Import finished. Counts below." : "Counts only: nothing was copied yet."}
          kind="ok"
        />,
      );
    } catch (e) {
      if (e instanceof ActionError) return back(c, "/server", e.message, "err");
      throw e;
    }
  });
  // Approve and Post video while not live ask first (the old app may post the same show that day).
  app.post("/episodes/:id/approve-anyway", async (c) => {
    const id = c.req.param("id");
    try {
      await post(id, true);
      return back(c, `/episodes/${id}`, "Approved. Posting to YouTube.");
    } catch (e) {
      if (e instanceof ActionError) return back(c, `/episodes/${id}`, e.message, "err");
      throw e;
    }
  });
  void today;
}

function ImportTable({ report }: { report: ImportReport }) {
  return (
    <div data-testid="import-report">
      <p class="muted small">
        {report.kind === "preview" ? "Counts only, nothing copied" : "Import"} on {report.at.slice(0, 16).replace("T", " ")} UTC
      </p>
      <table class="list">
        <thead>
          <tr>
            <th>What</th>
            <th>In the old app</th>
            <th>Here</th>
            <th>{report.kind === "preview" ? "Would be new" : "New"}</th>
            <th>{report.kind === "preview" ? "Would be updated" : "Updated"}</th>
            <th>Left alone</th>
          </tr>
        </thead>
        <tbody>
          {report.rows.map((r) => (
            <tr>
              <td data-label="What">{r.item}</td>
              <td data-label="In the old app">{r.old}</td>
              <td data-label="Here">{r.here}</td>
              <td data-label="New">{r.copied}</td>
              <td data-label="Updated">{r.updated}</td>
              <td data-label="Left alone">{r.skipped}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {report.unmatched.length ? <p class="notice warn">Not here after the import: {report.unmatched.join(", ")}</p> : null}
      {report.notes.map((n) => (
        <p class="small">{n}</p>
      ))}
    </div>
  );
}

export function ServerPage(p: {
  live: boolean;
  disk: Awaited<ReturnType<typeof diskView>>;
  backup: Awaited<ReturnType<typeof backupView>>;
  backups: string[];
  cleanup: { keepClipsDays: number; keepFinalDays: number };
  ffmpeg: { ok: boolean; message: string };
  video: VideoToolsView;
  https: HttpsView;
  importLog: ImportReport[];
  defaults: { accountId: string; databaseId: string; tokenFromEnv: boolean };
  timeZone: string;
  report?: ImportReport;
  msg?: string;
  kind?: string;
}) {
  const bar = p.disk.level === "stop" ? "err" : p.disk.level === "warn" ? "warn" : "ok";
  return (
    <Page title="Server" nav="server">
      <div class="head">
        <div>
          <h1>Server</h1>
          <p class="sub">Going live, moving data from the old app, disk space, video tools, your domain and HTTPS, clean-up and backups.</p>
        </div>
      </div>
      <Flash msg={p.msg} kind={p.kind} />
      {p.report ? (
        <section class="card">
          <h2>Import result</h2>
          <ImportTable report={p.report} />
        </section>
      ) : null}
      <section class="card" data-testid="golive">
        <h2>Go live</h2>
        {p.live ? (
          <>
            <p>
              <span class="badge b-ok">Live</span> The daily schedule runs and finished episodes post to YouTube.
            </p>
            <form method="post" action="/server/golive">
              <input type="hidden" name="live" value="off" />
              <button class="btn" type="submit">
                Turn the schedule off
              </button>
            </form>
          </>
        ) : (
          <>
            <p>
              <span class="badge b-warn">Schedule is off: not posting</span> Nothing starts by itself, and a manual run stops at "Ready for review".
            </p>
            <ol class="small">
              <li>Run the import below once more, so the episodes the old app posted today are known here and are not posted again.</li>
              <li>Stop the old app's schedule (the outside pinger that calls it every minute).</li>
              <li>Tick the box and press Go live.</li>
            </ol>
            <form method="post" action="/server/golive">
              <input type="hidden" name="live" value="on" />
              <label class="check">
                <input type="checkbox" name="confirm" value="1" /> The old app's schedule is stopped
              </label>
              <p>
                <button class="btn primary" type="submit" data-testid="btn-golive">
                  Go live
                </button>
              </p>
            </form>
          </>
        )}
      </section>

      <section class="card" data-testid="import">
        <h2>Import from the old app</h2>
        <p class="small muted">
          Reads the old Cloudflare app's database with a read-only Cloudflare token; the old app is not changed. You can run it as often as you like: nothing is copied twice. The old app's secret key unlocks your saved keys; it is used once and never shown or kept.
        </p>
        <form method="post" action="/server/import" autocomplete="off">
          <div class="grid">
            <div>
              <label for="accountId">Cloudflare account id</label>
              <input type="text" id="accountId" name="accountId" value={p.defaults.accountId} />
            </div>
            <div>
              <label for="databaseId">Old app's database id</label>
              <input type="text" id="databaseId" name="databaseId" value={p.defaults.databaseId} />
            </div>
          </div>
          <label for="token">Read-only Cloudflare token{p.defaults.tokenFromEnv ? " (leave empty to use the one in the server's settings)" : ""}</label>
          <input type="password" id="token" name="token" autocomplete="new-password" />
          <label for="oldSecretKey">Old app's secret key (SECRET_KEY), to move your saved keys</label>
          <input type="password" id="oldSecretKey" name="oldSecretKey" autocomplete="new-password" />
          <p class="hint">Leave it empty if you no longer have it; you then enter your keys once in Settings.</p>
          <div class="row" style="margin-top:12px">
            <button class="btn" type="submit" name="action" value="preview">
              Count only
            </button>
            <button class="btn primary" type="submit" name="action" value="run">
              Import
            </button>
          </div>
        </form>
        {p.importLog[0] && !p.report ? (
          <>
            <h3>Last import</h3>
            <ImportTable report={p.importLog[0]} />
          </>
        ) : null}
      </section>

      <section class="card" data-testid="disk">
        <h2>Disk</h2>
        <div class={`notice ${bar}`} data-testid="disk-level">
          {p.disk.usedPercent}% used: {p.disk.text}.{" "}
          {p.disk.level === "stop" ? "No new videos are put together until space is freed." : p.disk.level === "warn" ? "Getting full: lower the clean-up periods or delete old episodes." : ""}
        </div>
        <p class={p.ffmpeg.ok ? "small" : "notice err"}>{p.ffmpeg.message}</p>
      </section>

      <VideoToolsPanel v={p.video} />
      <HttpsPanel h={p.https} />

      <section class="card">
        <h2>Clean-up</h2>
        <form method="post" action="/server/cleanup">
          <div class="grid">
            <div>
              <label for="keepClipsDays">Remove working clips this many days after posting</label>
              <input type="number" min="0" id="keepClipsDays" name="keepClipsDays" value={String(p.cleanup.keepClipsDays)} />
            </div>
            <div>
              <label for="keepFinalDays">Remove finished video files this many days after posting</label>
              <input type="number" min="0" id="keepFinalDays" name="keepFinalDays" value={String(p.cleanup.keepFinalDays)} />
            </div>
          </div>
          <p class="hint">Records, scripts, sources and YouTube links are always kept, and episodes that are not posted are never touched.</p>
          <button class="btn" type="submit">
            Save
          </button>
        </form>
      </section>

      <section class="card" data-testid="backup">
        <h2>Backups</h2>
        {!p.backup.configured ? <p class="notice warn">No storage space is set up for backups yet. See the README, "Backups".</p> : null}
        <p>
          {p.backup.last
            ? `Last backup: ${fmtDateTime(p.backup.last.at, p.timeZone)}: ${p.backup.last.message}`
            : "No backup has been made yet."}
        </p>
        {p.backups.length ? <p class="small muted">{p.backups.length} backups in the space; newest {p.backups[0]!.split("/").pop()}.</p> : null}
        <form method="post" action="/server/backup">
          <button class="btn" type="submit">
            Back up now
          </button>
        </form>
      </section>
    </Page>
  );
}
