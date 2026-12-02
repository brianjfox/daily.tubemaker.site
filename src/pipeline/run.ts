import { join as pathJoin } from "node:path";
import { clock, config, log, sleep, writeTimeoutMs } from "../config";
import { PlainError, withRetry, WriterError } from "../retry";
import { services } from "../services";
import { store } from "../store";
import { ACTIVE, CHECKPOINT_TEXT, STATUS_LABEL, summarize, type Checkpoint, type Picture, type Run, type Status, type Step, type Story, type WriteAttempt } from "../types";
import { dedupe, rank } from "./dedupe";
import { answerSnippet, budget, countWords, finishDrafts, MAX_DRAFTS, nextAsk, sentenceRange, takeDraft, MAX_SECONDS, MIN_SECONDS, splitBlocks, joinParts, spokenText, type Written } from "./script";
import type { FeedItem, PriceSeries } from "../services/types";
import { loadBackground } from "../video/background";
import { graphicFor, HostCutOff, pictureFaults, scenePng, type GraphicInput } from "../video/pictures";
import { planScenes } from "../video/scenes";
import type { PresetName } from "../video/presets";
import { ActionError } from "../errors";
import { DEFAULT_SHOW_ID, type Show, type ShowSnapshot } from "../show-types";
import { activeShows, defaultShow, getShow, snapshotOf } from "../shows/store";
import { paceOf, sayAs } from "../heygen/voice";
import { chooseStories, DEFAULT_MIN_STORIES, gatherStories } from "./gather";
import { composeNext, deliveryOf, joinFinal, planComposite, requestClips, waitClips } from "./composite";
import { modeFor } from "../heygen/presenter";
import { isLive } from "../golive";
import { findFootage, footageCredits, footageFor, stillOverlay } from "./footage";
import { files } from "../files/store";
import { cachedSeries } from "../prices/cache";

/** Set at start-up from the ffmpeg check: without ffmpeg, episodes use HeyGen's own background. */
export const composeAvailable = { ok: true, why: "" };

/*
 * A run moves on in short turns: advance() takes the run, does every step it can right away and
 * stops when it is finished, waits for the owner, or waits for HeyGen to finish the video. Each turn
 * checks HeyGen once, so no turn waits minutes for a render.
 *
 * The app drives a run itself in the background: a turn, a short pause, the next turn.
 */

const running = new Map<string, Promise<void>>();
let background = true;

/** Switched off by tests that step a run by hand: runs then move on only through advanceActive(). */
export function driveInBackground(on: boolean) {
  background = on;
}
export const isRunning = (id: string) => running.has(id);
export const drivesInBackground = () => background;
export async function waitIdle() {
  while (running.size) await Promise.all([...running.values()]);
}

/** Longer than any one turn can last (a tick lasts at most a few minutes), so two never overlap. */
const LEASE_MS = 16 * 60_000;
/**
 * A picture turn draws one picture, which takes a second or so. Its lease is short, so when the turn
 * is cut off part-way (the server stopped or restarted, and nothing in the code ran after that) it
 * can be tried again a few minutes later.
 */
export const PICTURE_LEASE_MS = 3 * 60_000;

/**
 * A writing turn sends one request, given up after writeTimeoutMs. Its lease runs out a little after
 * that, so when the host stops the request the next tick carries on within a couple of minutes.
 */
export const writeLeaseMs = () => writeTimeoutMs() + 45_000;
/** Failed or cut-off requests to the writing service before the run stops with a plain message. */
export const MAX_WRITE_FAILURES = 3;

/** Why the script could not be written, in plain words, from the failed attempts. */
function writingFailed(failed: WriteAttempt[]) {
  const last = failed.at(-1);
  const cutOffs = failed.filter((a) => a.outcome === "cut off").length;
  const hint =
    last?.outcome === "cut off"
      ? " Requests were stopped before the writing service answered. Press Retry to try again."
      : last?.status === 401 || last?.status === 403
        ? " Check the writing service key and the account's credit in Settings, then press Retry."
        : " Press Retry to try again; if it keeps happening, check the writing service's status page and your account's limits.";
  const what = failed.length === 1 ? "The writing service could not write the script" : `The writing service failed ${failed.length} times in a row${cutOffs ? ` (${cutOffs} cut off)` : ""}`;
  return `${what}. Last problem: ${last?.message ?? "unknown"}${hint}`;
}

export type Turn = "done" | "later" | "again" | "busy";

/**
 * One turn of a run. "later" means it waits for HeyGen and needs another turn soon; "again" means
 * it stopped to keep the turn short (one picture per turn) and can go on at once.
 */
export async function advance(id: string): Promise<Turn> {
  const holder = crypto.randomUUID();
  const now = clock.now().getTime();
  if (!(await store.claim(id, holder, now, now + LEASE_MS))) return "busy";
  let cutOff = false;
  try {
    const run = await store.getRun(id);
    if (!run) return "done";
    const lease = async (ms: number) => {
      const t = clock.now().getTime();
      await store.claim(id, holder, t, t + ms);
    };
    return await execute(run, lease);
  } catch (e) {
    cutOff = e instanceof HostCutOff;
    throw e;
  } finally {
    // A request the host stops runs nothing more, so its lease stays until it runs out.
    if (!cutOff) await store.release(id, holder);
  }
}

/** Ask for a run to move on, at once and in the background. */
export function startRun(id: string): Promise<void> {
  if (!background) return Promise.resolve();
  const existing = running.get(id);
  if (existing) return existing;
  const p = (async () => {
    for (;;) {
      const turn = await advance(id);
      if (turn === "later") await sleep(config.pollMs);
      else if (turn !== "again") break;
    }
  })()
    .catch((e) => log.info(`run ${id} stopped: ${(e as Error).message}`))
    .finally(() => running.delete(id));
  running.set(id, p);
  return p;
}

/** Give every unfinished run its next turn, one after another. */
export async function advanceActive() {
  for (const r of await store.allRuns()) {
    if (!ACTIVE.includes(r.status) || isRunning(r.id)) continue;
    try {
      await advance(r.id);
    } catch (e) {
      log.info(`run ${r.id} could not move on: ${(e as Error).message}`);
    }
  }
}

export function localDateTime(d: Date, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}
export const today = async () => localDateTime(clock.now(), (await store.settings()).timeZone).date;

/**
 * A new run for a show (the default show when none is given), holding a copy of the show's settings
 * as they are now. Its id is made from the date, the show and a count, so two ticks starting the
 * same show's run at once write the same record rather than two.
 */
export async function createRun(date: string, trigger: Run["trigger"], forShow?: Show, opts: { stepByStep?: boolean } = {}): Promise<Run> {
  const show = forShow ?? (await defaultShow());
  const n0 = (await store.runsForDate(date)).filter((r) => r.showId === show.id).length + 1;
  // A deleted episode's id, or one left free by a deletion in between, is never taken again.
  const taken = new Set([...(await store.runsForDate(date)), ...(await store.deletedForDate(date))].map((r) => r.id));
  const idFor = (n: number) => (show.id === DEFAULT_SHOW_ID ? `${date}-${n}` : `${date}-${show.id}-${n}`);
  let n = n0;
  while (taken.has(idFor(n))) n++;
  const now = clock.now().toISOString();
  const run: Run = {
    id: idFor(n),
    showId: show.id,
    showName: show.name,
    show: snapshotOf(show, await store.settings()),
    date,
    trigger,
    status: "waiting",
    createdAt: now,
    attemptStartedAt: now,
    updatedAt: now,
    history: [{ status: "waiting", at: now, note: `${trigger === "schedule" ? "Started by the daily schedule" : "Started with Run now"} for ${show.name}${opts.stepByStep ? ", step by step" : ""}` }],
    ...(opts.stepByStep ? { stepByStep: true } : {}),
  };
  await store.saveRun(run);
  log.info(`run ${run.id} created (${trigger})`);
  return run;
}

/** The show settings a run is made with: its own copy, taken when it started (FR-15, FR-45). */
async function snap(run: Run): Promise<ShowSnapshot> {
  if (!run.show) {
    // A run started before shows existed: it belongs to the default show and takes its settings now.
    const show = (run.showId && (await getShow(run.showId, true))) || (await defaultShow());
    run.show = snapshotOf(show, await store.settings());
    run.showId = show.id;
    run.showName = run.showName ?? show.name;
    await store.saveRun(run);
  }
  return run.show;
}

/** The monthly video limit counts every show's videos together (NFR-10). */
async function monthlyLimitReason(run: Run): Promise<string | undefined> {
  const s = await store.settings();
  if (s.monthlyVideoLimit <= 0) return undefined;
  const month = run.date.slice(0, 7);
  const used = (await store.spendRuns()).filter((r) => r.id !== run.id && r.madeVideo && r.date.slice(0, 7) === month).length;
  return used >= s.monthlyVideoLimit ? `Skipped: the monthly limit of ${s.monthlyVideoLimit} videos across all shows is reached. Raise it in Settings to continue.` : undefined;
}

/** Note what the run is doing now (saved with the run's next save). */
function touch(run: Run, what: string) {
  run.activityAt = clock.now().toISOString();
  run.activity = what;
}

async function setStatus(run: Run, status: Status, note?: string) {
  const now = clock.now().toISOString();
  if (run.status !== status || note) run.history.push({ status, at: now, ...(note ? { note } : {}) });
  // Each change of step is in the server's log, so a slow or stuck episode can be followed there.
  if (run.status !== status) log.info(`run ${run.id}: ${STATUS_LABEL[run.status] ?? "started"} -> ${STATUS_LABEL[status]}${note ? ` (${note.slice(0, 160)})` : ""}`);
  if (run.status !== status || !run.activityAt) touch(run, note ?? STATUS_LABEL[status]);
  run.status = status;
  run.updatedAt = now;
  await store.saveRun(run);
}

class TimeoutError extends PlainError {}

async function checkTimeout(run: Run) {
  const limit = (await store.settings()).timeoutMinutes;
  if (clock.now().getTime() - new Date(run.attemptStartedAt).getTime() > limit * 60_000)
    throw new TimeoutError(`The run did not finish within the ${limit} minute time limit.`, "timeout");
}

async function alert(run: Run, what: string) {
  const to = (await store.settings()).alertEmail;
  if (!to) return;
  const link = config.publicUrl ? `${config.publicUrl}/episodes/${run.id}` : `episode ${run.id}`;
  try {
    await services().mail.send(to, `${run.showName ?? "Daily AI News"} ${run.date}: ${what}`, `${what}.\n${run.error ? `Reason: ${run.error.message}\n` : ""}Open: ${link}`);
  } catch (e) {
    log.info(`alert email for ${run.id} could not be sent`);
  }
}

/** Whether a step-by-step run still has to stop at a checkpoint: it stops there once, until the owner approves it. */
const gate = (run: Run, at: Checkpoint) => Boolean(run.stepByStep) && !run.approvedSteps?.includes(at);

async function nextStep(run: Run): Promise<Step | "review" | "done" | { pause: Checkpoint }> {
  if (run.youtube) return "done";
  if (!run.stories) return "gather";
  if (!run.chosen) return "choose";
  if (!run.script || !run.parts) return gate(run, "stories") ? { pause: "stories" } : "write";
  if (gate(run, "script")) return { pause: "script" };
  if (run.mode === "composite") {
    const clips = run.clips;
    // The search for stock video and photos is part of preparing the pictures; it comes before they are drawn.
    if (!clips || !run.pictures || (!run.video && !run.footageDone)) return "pictures";
    if (!run.video) {
      if (run.footage?.length && gate(run, "clips")) return { pause: "clips" };
      if (run.pictures.some((p) => !p.imageId)) return "pictures";
      if (clips.some((c) => !c.raw && !c.heygenId)) return gate(run, "presenter") ? { pause: "presenter" } : "render";
      if (clips.some((c) => !c.raw)) return "wait";
      if (clips.some((c) => !c.composed)) return "compose";
      return "join";
    }
  } else {
    if (!run.heygen && (!run.scenes || !run.pictures || run.pictures.some((p) => !p.imageId))) return "pictures";
    if (!run.heygen) return gate(run, "presenter") ? { pause: "presenter" } : "render";
    if (!run.video) return "wait";
  }
  // Until go-live is on, nothing is posted: every finished video waits for review (FR-63). A step-by-step episode always does.
  if (!run.approvedAt && (run.stepByStep || !(await isLive()) || (await store.settings()).preview)) return "review";
  return "post";
}

const STEP_STATUS: Record<Step, Status> = { gather: "gathering", choose: "gathering", write: "writing", pictures: "preparing", render: "rendering", wait: "rendering", compose: "composing", join: "composing", post: "posting" };
/** Composing and joining may take many minutes (NFR-20); the run's own time limit still applies. */
const COMPOSE_LEASE_MS = 3 * 60 * 60_000;

/** A picture whose drawing was cut off this many times stops the run with a plain message. */
export const MAX_PICTURE_TRIES = 3;

/** Which picture, in words: "the opening picture" or "story 3's picture (Close camera)". */
function pictureName(run: Run, pic: Picture) {
  if (!pic.storyId) return "the opening and closing picture";
  const n = (run.parts ?? []).findIndex((p) => p.storyId === pic.storyId) + 1;
  const cam = pic.preset.charAt(0).toUpperCase() + pic.preset.slice(1);
  return `story ${n}'s picture (${cam} camera)`;
}

/** Stock-price requests: at most this many charts per video, and this many requests a day (the free tier allows 25). */
export const CHARTS_PER_VIDEO = 4;
export const PRICE_REQUESTS_PER_DAY = 20;
/** Scene pictures are kept this long for the episode pages, then removed to save space. */
export const KEEP_PICTURES_DAYS = 45;

/** Prices for a story's chart, or why there is no chart (the story then gets its headline card). */
async function chartData(run: Run, ticker: string): Promise<{ series?: PriceSeries; problem?: string }> {
  const charts = (run.pictures ?? []).filter((p) => p.graphic === "chart").length;
  if (charts >= CHARTS_PER_VIDEO) return { problem: `Only ${CHARTS_PER_VIDEO} stock charts are made per video, so ${ticker} got the headline card.` };
  if (!(await store.secret("priceApiKey"))) return { problem: `No stock-price key is saved, so ${ticker} got the headline card. Add the free key in Settings.` };
  const r = await cachedSeries(ticker);
  if (r.unknown) return { problem: `The stock-price service does not know the ticker ${ticker}, so the headline card was used.` };
  if (r.series && !r.stale) return { series: r.series };
  if (/used up/.test(r.problem ?? "")) return { problem: `Today's stock-price requests are used up, so ${ticker} got the headline card.` };
  return { problem: `${r.problem?.replace(/\.$/, "") ?? `The stock-price service could not give prices for ${ticker}`}, so the headline card was used.` };
}

/** Plan the scenes from the script and settings (kept on the run, so Retry makes the same video). */
async function plan(run: Run) {
  const sh = await snap(run);
  return planScenes({ date: run.date, parts: run.parts!, signOn: run.signOn ?? sh.signOn, signOff: run.signOff ?? sh.signOff, avatarId: sh.avatarId, angledAvatarId: sh.angledAvatarId });
}

async function execute(run: Run, lease: (ms: number) => Promise<void> = async () => {}): Promise<Turn> {
  let step: Step | undefined;
  try {
    for (;;) {
      const next = await nextStep(run);
      if (next === "done") {
        if (run.status !== "posted") await setStatus(run, "posted");
        return "done";
      }
      if (next === "review") {
        if (run.status !== "review") {
          await setStatus(run, "review", "Waiting for your approval");
          await alert(run, "a video is waiting for your approval");
        }
        return "done";
      }
      if (typeof next === "object") {
        // Step by step: stop here until the owner approves (continueRun).
        if (run.status !== "paused" || run.pausedAt !== next.pause) {
          run.pausedAt = next.pause;
          await setStatus(run, "paused", `${CHECKPOINT_TEXT[next.pause].made}. Waiting for you to approve before ${CHECKPOINT_TEXT[next.pause].next}`);
        }
        return "done";
      }
      step = next;
      await checkTimeout(run);
      await lease(step === "pictures" ? PICTURE_LEASE_MS : step === "write" ? writeLeaseMs() : step === "compose" || step === "join" ? COMPOSE_LEASE_MS : LEASE_MS);
      await setStatus(run, STEP_STATUS[step]);
      const outcome = await STEP_FNS[step](run);
      if (outcome === "stop") return "done";
      if (outcome === "later" || outcome === "again") return outcome;
    }
  } catch (e) {
    if (e instanceof HostCutOff) throw e;
    const plain = e instanceof PlainError;
    const message = plain ? e.message : `Unexpected problem: ${(e as Error)?.message ?? e}`;
    const code = plain ? e.code : undefined;
    run.error = { step: step ?? "gather", message, ...(code ? { code } : {}) };
    run.failedStep = step;
    if (code === "youtube_auth") await store.saveState({ youtubeNeedsReconnect: true });
    await setStatus(run, "failed", message);
    log.info(`run ${run.id} failed at ${step}: ${message}`);
    await alert(run, `the run failed at "${step}"`);
    return "done";
  }
}

/** Draw one scene picture and save it (FR-29 to FR-31). */
async function makePicture(run: Run, sh: ShowSnapshot, pic: Picture) {
  const bg = await loadBackground(sh.background);
  if (pictureFaults.cutOff) throw new HostCutOff("stopped by the host (test)");
  let overlay = "";
  pic.warning = undefined;
  if (pic.storyId) {
    const index = run.parts!.findIndex((p) => p.storyId === pic.storyId);
    const part = run.parts![index]!;
    const story = run.chosen?.find((x) => x.id === pic.storyId);
    // A stock photo found for this story takes the graphic box (src/pipeline/footage.ts).
    const still = footageFor(run, pic.storyId, "still");
    const photo = still?.imageId ? await stillOverlay(still.imageId) : undefined;
    if (photo) {
      pic.graphic = "photo";
      pic.ticker = undefined;
      overlay = photo;
    } else {
      const input: GraphicInput = { headline: part.headline, label: story?.sources[0]?.outlet ?? "AI news" };
      // A show with stock charts off always gets the headline card (FR-37).
      if (part.ticker && sh.charts) {
        const d = await chartData(run, part.ticker);
        if (d.series) input.series = d.series;
        if (d.problem) input.chartProblem = d.problem;
      }
      const g = graphicFor(input);
      pic.graphic = g.kind;
      pic.ticker = g.kind === "chart" ? input.series!.ticker : undefined;
      if (g.warning) pic.warning = g.warning;
      overlay = g.svg;
    }
  } else pic.graphic = "none";
  let png: Uint8Array;
  try {
    png = await scenePng(bg, pic.preset as PresetName, overlay);
  } catch (e) {
    if (!overlay) throw new PlainError("The background picture could not be drawn. Choose another background in Settings, then press Retry.", "background");
    png = await scenePng(bg, pic.preset as PresetName);
    const hadPhoto = pic.graphic === "photo";
    pic.graphic = "none";
    if (hadPhoto) {
      const f = footageFor(run, pic.storyId, "still");
      if (f) Object.assign(f, { kind: "none", note: "The photo could not be drawn on the scene picture." });
    }
    pic.warning = `${pic.warning ? `${pic.warning} ` : ""}The graphic could not be drawn, so the scene shows the background alone.`;
  }
  pic.imageId = await store.saveImage("scene", "image/png", png, clock.now().toISOString());
  if (pic.warning) {
    const n = run.parts!.findIndex((p) => p.storyId === pic.storyId) + 1;
    run.warnings = [...(run.warnings ?? []), `Story ${n}: ${pic.warning}`];
  }
}

/** The description as posted: the episode's own, then where the stock video and photos came from (YouTube allows 5,000 characters). */
export function describeWithCredits(run: Run): string {
  const credits = footageCredits(run);
  const own = run.description ?? "";
  return credits && own.length + credits.length + 2 <= 5000 ? `${own}\n\n${credits}` : own;
}

type StepFn = (run: Run) => Promise<void | "stop" | "later" | "again">;

const STEP_FNS: Record<Step, StepFn> = {
  async gather(run) {
    const sh = await snap(run);
    const limit = await monthlyLimitReason(run);
    if (limit) {
      run.skippedReason = limit;
      run.error = { step: "gather", message: limit, code: "limit" };
      await setStatus(run, "skipped", limit);
      return "stop";
    }
    const { stories, older, problems } = await gatherStories(services().news, sh, new Date(run.attemptStartedAt));
    run.stories = stories;
    run.olderStories = older.length ? older : undefined;
    run.sourceProblems = problems;
    await store.saveRun(run);
    if (!run.stories.length && !older.length) {
      run.skippedReason = `No news, skipped: no stories were published by ${sh.name}'s sources in the last 24 hours, or in the 7 days before.`;
      await setStatus(run, "skipped", run.skippedReason);
      return "stop";
    }
  },
  async choose(run) {
    const s = await store.settings();
    const sh = await snap(run);
    const max = budget(paceOf(s.wordsPerMinute, sh), run.stories!.length, countWords(sh.signOn) + countWords(sh.signOff)).maxStories;
    const min = Math.min(sh.minStories ?? DEFAULT_MIN_STORIES, max);
    const chosen = chooseStories(run.stories!, sh.prompt, max, { older: run.olderStories, minStories: min });
    if (chosen.length < min && !run.proceedWithFew) {
      const message = tooFewMessage(chosen.length, min, sh.name);
      run.found = chosen;
      run.error = { step: "choose", message, code: "too_few" };
      await setStatus(run, "needs_attention", message);
      await alert(run, "an episode needs your attention");
      return "stop";
    }
    run.chosen = chosen;
    run.found = undefined;
    run.error = undefined;
    await store.saveRun(run);
  },
  // One request to the writing service per turn. Each attempt is noted before it is sent, so a request
  // the host stopped (nothing in the code runs after that) is seen by the next turn and counted. Rate
  // limits, overload, timeouts and unreadable answers are tried again on a later turn after a short
  // pause; after MAX_WRITE_FAILURES of them, or a refused key, the run fails with a plain message.
  async write(run) {
    const s = await store.settings();
    const sh = await snap(run);
    const w = (run.writing ??= { attempts: [] });
    const now = clock.now();
    const open = w.attempts.at(-1);
    if (open?.outcome === "running") {
      open.outcome = "cut off";
      open.endedAt = now.toISOString();
      open.message =
        "No answer was recorded: the request was stopped before the writing service answered, most likely by the host's time limit for one request.";
    }
    const failures = () => w.attempts.filter((a) => a.outcome === "failed" || a.outcome === "cut off");
    if (failures().length >= MAX_WRITE_FAILURES) throw new PlainError(writingFailed(failures()), "writing");
    const at = (d: Date) => localDateTime(d, s.timeZone).time;
    if (w.nextAt && now < new Date(w.nextAt)) {
      touch(run, `Writing: waiting until ${at(new Date(w.nextAt))} to try again`);
      await store.saveRun(run);
      return "later";
    }
    const fixed = countWords(sh.signOn) + countWords(sh.signOff);
    const b = budget(paceOf(s.wordsPerMinute, sh), run.chosen!.length, fixed);
    // Make the script from the blocks kept, leaving out the stories the writer did not write.
    const finish = async (result: Written, attempt?: WriteAttempt) => {
      const kept = run.chosen!.filter((st) => result.parts.some((p) => p.storyId === st.id));
      const dropped = run.chosen!.filter((st) => !kept.includes(st));
      if (dropped.length) {
        run.chosen = kept;
        const note = `Left out ${dropped.length} ${dropped.length === 1 ? "story" : "stories"} the writing service did not write: ${dropped.map((d) => `"${d.title}"`).join(", ")}.`;
        if (attempt) attempt.message = `Script written. ${note}`;
        touch(run, `Writing: ${note}`);
      }
      if (attempt) {
        attempt.outcome = "written";
        if (result.note) attempt.message = `${attempt.message ?? "Script written."} ${result.note}`;
        if (!attempt.message) attempt.message = "Script written.";
      }
      run.script = result.script;
      run.parts = result.parts;
      run.signOn = sh.signOn;
      run.signOff = sh.signOff;
      run.scriptWords = result.words;
      run.title = makeTitle(run.date, run.chosen!, sh.name);
      run.description = makeDescription(run.date, run.chosen!, sh.name);
      w.feedback = undefined;
      w.last = undefined;
      w.got = undefined;
      w.thin = undefined;
      w.short = undefined;
      await store.saveRun(run);
    };
    // Back after "Proceed anyway" when the writer left stories out: use the blocks there are, or,
    // with none, ask the writing service afresh.
    if (w.short) {
      w.short = undefined;
      if (w.got?.length) return finish(finishDrafts(w.got, w.feedback, b, fixed));
      w.since = w.attempts.length;
      w.feedback = undefined;
      w.last = undefined;
      w.got = undefined;
      w.thin = undefined;
    }
    const drafts = w.attempts.filter((a) => a.outcome === "rewrite" && a.n > (w.since ?? 0)).length;
    const attempt: WriteAttempt = { n: w.attempts.length + 1, startedAt: now.toISOString(), outcome: "running" };
    w.attempts.push(attempt);
    w.nextAt = undefined;
    const ask = nextAsk(run.chosen!, b, w.got);
    // The show's sentences per story, as the run's copy of the show has them.
    const sentences = sentenceRange(sh, run.chosen!.length, b.minWords);
    const only = ask.stories.length < run.chosen!.length ? ` for the ${ask.stories.length} missing ${ask.stories.length === 1 ? "story" : "stories"}` : "";
    touch(run, `Writing: attempt ${attempt.n}, started at ${at(now)}${drafts ? ` (rewrite ${drafts} of ${MAX_DRAFTS - 1}${only})` : ""}`);
    await store.saveRun(run);
    const started = Date.now();
    let text: string;
    try {
      text = await services().writer.write({ prompt: sh.prompt, template: sh.template ?? "", stories: ask.stories, date: prettyDate(run.date), ...ask.budget, minSentences: sentences.min, maxSentences: sentences.max, audience: sh.audience, humor: sh.humor, humorNotes: sh.humorNotes, ai: sh.ai?.write, signOn: sh.signOn, signOff: sh.signOff, feedback: w.feedback });
    } catch (e) {
      const we = e instanceof WriterError ? e : undefined;
      attempt.outcome = "failed";
      attempt.endedAt = clock.now().toISOString();
      attempt.ms = we?.ms ?? Date.now() - started;
      if (we?.status) attempt.status = we.status;
      attempt.message = (e as Error)?.message || String(e);
      // A missing key needs the owner, not another attempt.
      if (e instanceof PlainError) throw e;
      if ((we && !we.retryable) || failures().length >= MAX_WRITE_FAILURES) throw new PlainError(writingFailed(failures()), "writing");
      const pause = Math.min(we?.retryAfterMs ?? config.retryBaseMs * 4, 60_000);
      w.nextAt = new Date(clock.now().getTime() + pause).toISOString();
      touch(run, `Writing: attempt ${attempt.n} failed (${attempt.message}); trying again at ${at(new Date(w.nextAt))}`);
      await store.saveRun(run);
      log.info(`run ${run.id}: writing attempt ${attempt.n} failed: ${attempt.message}`);
      return "later";
    }
    attempt.endedAt = clock.now().toISOString();
    attempt.ms = Date.now() - started;
    const j = takeDraft(text, run.chosen!, b, fixed, { feedback: w.feedback, last: w.last, got: w.got, thin: w.thin }, drafts, { signOn: sh.signOn, signOff: sh.signOff, sentences });
    // Text that was not story content never reaches the script; it is listed on the episode page.
    if (j.discarded.length) {
      attempt.discarded = j.discarded;
      log.info(`run ${run.id}: attempt ${attempt.n}: left out ${j.discarded.length} piece(s) of the writer's answer that were not story content`);
    }
    if ("done" in j) return finish(j.done, attempt);
    attempt.outcome = "rewrite";
    attempt.answer = answerSnippet(text);
    if ("again" in j) {
      attempt.message = `Draft needs a rewrite: ${j.again.feedback}`;
      w.feedback = j.again.feedback;
      w.last = j.again.last;
      w.got = j.again.got;
      w.thin = j.again.thin;
      log.info(`run ${run.id}: draft ${attempt.n} needs a rewrite: ${j.again.feedback} Answer began: ${attempt.answer.slice(0, 200)}`);
      await store.saveRun(run);
      return "again";
    }
    // The last draft still left stories out: drop those when the show's minimum is still met.
    const { parts, missing, reason } = j.short;
    const max = budget(paceOf(s.wordsPerMinute, sh), run.stories?.length ?? run.chosen!.length, fixed).maxStories;
    const needed = run.proceedWithFew ? 1 : Math.min(sh.minStories ?? DEFAULT_MIN_STORIES, max);
    attempt.message = `${reason} After ${MAX_DRAFTS} tries ${missing.length} ${missing.length === 1 ? "story is" : "stories are"} still missing.`;
    if (parts.length >= needed) return finish(finishDrafts(parts, reason, b, fixed), attempt);
    w.got = parts.length ? parts : undefined;
    w.feedback = reason;
    w.short = true;
    const message =
      `The writing service wrote ${parts.length} of the ${run.chosen!.length} stories after ${MAX_DRAFTS} tries, and this show needs at least ${needed}. ${reason} ` +
      `Its last answer began: "${attempt.answer}" Nothing was made or posted. ` +
      (parts.length
        ? `Press "Proceed anyway" to make the episode with the ${parts.length === 1 ? "story" : `${parts.length} stories`} that were written, or Start over.`
        : `Press "Proceed anyway" to ask the writing service again, or check the show's writing instructions and Start over.`);
    run.error = { step: "write", message, code: "too_few" };
    await setStatus(run, "needs_attention", message);
    await alert(run, "an episode needs your attention");
    return "stop";
  },

  // The picture for each scene, one per turn, each saved as soon as it is made. Each try is noted
  // before drawing begins, so a try the host cut off is seen by the next turn and counted.
  async pictures(run) {
    const sh = await snap(run);
    if (!sh.avatarId) throw new PlainError(`No avatar chosen for ${sh.name}. Pick an avatar on the show's page.`, "setup");
    if (!run.pictures || (run.mode === "composite" ? !run.clips : !run.scenes)) {
      const mode = run.mode === "fallback" ? "fallback" : composeAvailable.ok ? await modeFor(sh.avatarId) : "fallback";
      if (mode !== "fallback") await planComposite(run, sh, mode);
      else {
        const p = await plan(run);
        run.mode = "fallback";
        run.scenes = p.scenes;
        run.pictures = p.pictures;
        run.lookUsed = p.lookUsed;
        run.warnings = [];
        const why = run.fallbackNote ?? (!composeAvailable.ok ? composeAvailable.why : "This presenter is set to use HeyGen's own background picture, so the app does not place it over the room.");
        run.fallbackNote = why;
      }
      await store.saveRun(run);
      const before = new Date(clock.now().getTime() - KEEP_PICTURES_DAYS * 86400_000).toISOString();
      await store.pruneImages("scene", before).catch(() => 0);
      await store.pruneImages("footage", before).catch(() => 0);
    }
    if (!run.pictures) return;
    // Stock video and photos for some stories, one search per turn (src/pipeline/footage.ts), before the pictures are drawn.
    if (run.mode === "composite" && !run.footageDone) {
      if ((await findFootage(run, sh)) === "again") return "again";
      // Step by step: what was found is shown for approval before any picture is drawn.
      if (run.stepByStep) return;
    }
    const pic = run.pictures.find((p) => !p.imageId);
    if (!pic) return;
    const what = pictureName(run, pic);
    if (pic.startedAt) {
      // A try began and never ended, not even with an error: the server stopped part-way through.
      const tries = pic.attempts ?? 1;
      log.info(`run ${run.id}: making ${what} was cut off (try ${tries})`);
      if (tries >= MAX_PICTURE_TRIES) {
        pic.startedAt = undefined;
        pic.error = `Cut off ${tries} times before it was finished.`;
        throw new PlainError(`Making ${what} was interrupted ${tries} times before it was finished. Press Retry to try again.`, "interrupted");
      }
      pic.error = `Try ${tries} was cut off before it was finished; trying again.`;
    }
    pic.attempts = (pic.attempts ?? 0) + 1;
    pic.startedAt = clock.now().toISOString();
    const made = run.pictures.filter((p) => p.imageId).length;
    touch(run, `Making ${what}, ${made + 1} of ${run.pictures.length} (try ${pic.attempts} of ${MAX_PICTURE_TRIES})`);
    await store.saveRun(run);
    try {
      await makePicture(run, sh, pic);
    } catch (e) {
      if (e instanceof HostCutOff) throw e;
      pic.startedAt = undefined;
      pic.error = e instanceof PlainError ? e.message : `Could not be made: ${(e as Error)?.message ?? e}`;
      throw e;
    }
    pic.startedAt = undefined;
    pic.attempts = undefined;
    pic.error = undefined;
    touch(run, `Made ${what}, ${made + 1} of ${run.pictures.length}`);
    await store.saveRun(run);
    // One picture per turn keeps each request short; the next turn makes the next one.
    if (run.pictures.some((p) => !p.imageId)) return "again";
  },
  async render(run) {
    const sh = await snap(run);
    if (!sh.avatarId) throw new PlainError(`No avatar chosen for ${sh.name}. Pick an avatar on the show's page.`, "setup");
    const limit = await monthlyLimitReason(run);
    if (limit) {
      run.skippedReason = limit;
      run.error = { step: "render", message: limit, code: "limit" };
      await setStatus(run, "skipped", limit);
      return "stop";
    }
    if (run.mode === "composite") {
      const r = await requestClips(run, sh);
      return r === "fallback" ? "again" : undefined;
    }
    // Each picture goes to HeyGen once; a retry sends the same pictures again without remaking them.
    for (const pic of run.pictures!) {
      if (pic.assetId) continue;
      const img = pic.imageId ? await store.image(pic.imageId) : undefined;
      if (!img) {
        pic.imageId = undefined; // removed meanwhile: the next turn makes it again
        await store.saveRun(run);
        return;
      }
      pic.assetId = await services().heygen.uploadAsset(img.bytes, `${run.id}-${pic.key}.png`, img.mime);
      await store.saveRun(run);
    }
    // The presenter looks come from the run's copy of its show, so a Retry uses the settings the run started with.
    for (const sc of run.scenes!) sc.avatarId = sc.look === "angled" && sh.angledAvatarId ? sh.angledAvatarId : sh.avatarId;
    const asset = (key: string) => run.pictures!.find((p) => p.key === key)!.assetId!;
    const attempt = run.history.filter((h) => h.status === "rendering").length;
    const requestKey = `${run.id}-${attempt}`;
    const delivery = await deliveryOf(run, sh);
    const videoId = await withRetry("HeyGen", () => services().heygen.create({
      ...delivery,
      voiceId: sh.voiceId,
      title: run.title!,
      engine: sh.engine,
      requestKey,
      // spokenText again here, so even a run planned before it existed never sends "---" or markdown.
      scenes: run.scenes!.map((sc) => ({ avatarId: sc.avatarId, script: sayAs(spokenText(sc.text), sh.pronunciations), backgroundAssetId: asset(sc.picture) })).filter((sc) => sc.script),
    }));
    run.avatarId = sh.avatarId;
    run.voiceId = sh.voiceId;
    run.heygen = { videoId, requestKey, states: [{ status: "requested", at: clock.now().toISOString() }] };
    await store.saveRun(run);
  },
  // One look at HeyGen per turn; until the video is done the run comes back for another turn.
  async wait(run) {
    if (run.mode === "composite") return waitClips(run);
    const v = await withRetry("HeyGen", () => services().heygen.status(run.heygen!.videoId));
    const states = run.heygen!.states;
    if (states[states.length - 1]?.status !== v.status) {
      states.push({ status: v.status, at: clock.now().toISOString() });
      await store.saveRun(run);
    }
    if (v.status === "failed") {
      const why = v.failure || "no reason given";
      run.heygen = undefined; // a retry must make a new video
      throw new PlainError(`HeyGen could not make the video: ${why}.`, "render_failed");
    }
    if (v.status === "completed" && v.url) {
      const dur = v.durationSec ?? 0;
      const cost = Math.round((dur / 60) * (await store.settings()).costPerMinute * 100) / 100;
      run.video = { url: v.url, durationSec: dur, ...(v.thumbnailUrl ? { thumbnailUrl: v.thumbnailUrl } : {}), estimatedCost: cost };
      await store.saveRun(run);
      if (dur < MIN_SECONDS || dur > MAX_SECONDS) {
        run.error = { step: "wait", message: `The finished video is ${formatDuration(dur)} long, outside the 1 to 5 minute range, so it was not posted. Use "Start over" to write a new script.`, code: "length" };
        await setStatus(run, "needs_attention", run.error.message);
        await alert(run, "a video needs your attention");
        return "stop";
      }
      return;
    }
    return "later";
  },
  async compose(run) {
    return composeNext(run);
  },
  async join(run) {
    const sh = await snap(run);
    const r = await joinFinal(run, sh, (await store.settings()).costPerMinute);
    if (r) return r;
    const dur = run.video!.durationSec;
    if (dur < MIN_SECONDS || dur > MAX_SECONDS) {
      run.error = { step: "join", message: `The finished video is ${formatDuration(dur)} long, outside the 1 to 5 minute range, so it was not posted. Use "Start over" to write a new script.`, code: "length" };
      await setStatus(run, "needs_attention", run.error.message);
      await alert(run, "a video needs your attention");
      return "stop";
    }
  },
  async post(run) {
    if (run.youtube) return;
    if (run.postingStartedAt && !run.youtube) {
      // The server stopped during an upload: look on the channel for this episode before uploading again (FR-16).
      const found = await findOnChannel(run);
      if (found === "unknown")
        throw new PlainError("An earlier upload was interrupted and the channel could not be checked. Check your YouTube channel: if the video is there, it was posted; otherwise press Retry.", "interrupted");
      if (found) {
        const { privacy } = await snap(run);
        run.youtube = { videoId: found, url: `https://www.youtube.com/watch?v=${found}`, privacy, postedAt: clock.now().toISOString() };
        run.postingStartedAt = undefined;
        run.error = undefined;
        run.failedStep = undefined;
        await store.saveRun(run);
        log.info(`run ${run.id}: the interrupted upload had reached YouTube (${found}); not uploaded again`);
        return;
      }
    }
    const { privacy } = await snap(run);
    run.postingStartedAt = clock.now().toISOString();
    await store.saveRun(run);
    try {
      const { videoId } = await services().youtube.upload({ videoUrl: run.video!.url, ...(run.video!.filePath ? { filePath: run.video!.filePath } : {}), title: run.title!, description: describeWithCredits(run), privacy, runId: run.id });
      run.youtube = { videoId, url: `https://www.youtube.com/watch?v=${videoId}`, privacy, postedAt: clock.now().toISOString() };
    } catch (e) {
      // The upload may have reached YouTube even though its answer was lost: the next turn checks the channel first.
      if (!(e instanceof PlainError)) {
        await store.saveRun(run);
        throw new PlainError(`The upload to YouTube was interrupted (${(e as Error)?.message ?? e}). Press Retry: the channel is checked first, so it is never posted twice.`, "interrupted");
      }
      run.postingStartedAt = undefined;
      await store.saveRun(run);
      throw e;
    }
    run.postingStartedAt = undefined;
    await store.saveRun(run);
    run.error = undefined;
    run.failedStep = undefined;
    await store.saveRun(run);
  },
};

/** Whether an interrupted upload reached the channel: its video id, null when not there, "unknown" when the channel could not be read. */
async function findOnChannel(run: Run): Promise<string | null | "unknown"> {
  const list = services().youtube.recentUploads;
  if (!list) return "unknown";
  try {
    const recent = await list.call(services().youtube);
    return recent.find((v) => v.description.includes(`Episode ${run.id}`))?.videoId ?? null;
  } catch {
    return "unknown";
  }
}

export function prettyDate(date: string) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** The YouTube title: the show's name and the date, then the top story (FR-11). */
export function makeTitle(date: string, stories: Story[], showName = "AI Daily") {
  const d = new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const head = `${showName}, ${d}`;
  const top = stories[0]?.title;
  const full = top ? `${head}: ${top}` : head;
  return full.length <= 100 ? full : `${full.slice(0, 97).trimEnd()}...`;
}

export function makeDescription(date: string, stories: Story[], showName = "AI Daily") {
  const lines = [
    `${showName}: the news for ${prettyDate(date)}.`,
    "",
    "In this episode:",
    ...stories.map((s) => `- ${s.title}`),
    "",
    "Sources:",
    ...stories.flatMap((s) => s.sources.map((x) => `${x.outlet}: ${x.title} ${x.url}`)),
    "",
    "This video is AI generated: the presenter is an AI avatar made with HeyGen, and the script was written by AI using only the sources listed above.",
  ];
  return lines.join("\n");
}

export function formatDuration(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}


// ---------- owner actions ----------

export { ActionError };

async function getOr404(id: string) {
  const run = await store.getRun(id);
  if (!run) throw new ActionError("Episode not found.", 404);
  return run;
}

/**
 * Run now for one show (the default show when none is named, FR-17, FR-42). A run already under way
 * for that show is returned; once that show posted today the owner is asked first. Another show's
 * post does not count.
 */
export async function runNow(confirm: boolean, showId?: string, opts: { stepByStep?: boolean } = {}): Promise<Run> {
  const show = showId ? await getShow(showId) : await defaultShow();
  if (!show) throw new ActionError("Show not found.", 404);
  const date = await today();
  const runs = (await store.runsForDate(date)).filter((r) => r.showId === show.id);
  // An episode waiting at a step-by-step stop counts as under way: it is opened rather than a second one started.
  const active = runs.find((r) => isRunning(r.id) || ACTIVE.includes(r.status) || r.status === "paused");
  if (active) return (await store.getRun(active.id))!;
  if (runs.some((r) => r.youtube) && !confirm)
    throw new ActionError(`Today's ${show.name} episode is already on YouTube. Run again anyway? This will make and post a second ${show.name} video for today.`, 409, true);
  const run = await createRun(date, "manual", show, opts);
  void startRun(run.id);
  return run;
}

/**
 * Step by step: approve the checkpoint an episode waits at and go on to the next step. With finish,
 * the episode is made without stopping again (it then posts or waits for review as any episode does).
 */
export async function continueRun(id: string, finish = false): Promise<Run> {
  const run = await getOr404(id);
  if (run.status !== "paused" || !run.pausedAt) throw new ActionError("Only a step-by-step episode that is waiting for you can be continued.");
  if (isRunning(id)) return run;
  const was = run.pausedAt;
  run.approvedSteps = [...(run.approvedSteps ?? []), was];
  run.pausedAt = undefined;
  if (finish) run.stepByStep = undefined;
  run.attemptStartedAt = clock.now().toISOString();
  await setStatus(run, "waiting", `Approved by you: ${CHECKPOINT_TEXT[was].made.toLowerCase()}${finish ? "; finishing without more stops" : ""}`);
  void startRun(id);
  return run;
}

/**
 * After a story's video clip or photo was changed while its episode waits for review: that story's
 * clip is composed again (its scene picture drawn again when a photo came or went) and the clips are
 * joined again. The presenter clips are kept, so HeyGen is asked for nothing.
 */
export async function remakeStory(run: Run, storyId: string, redraw: boolean, note: string): Promise<void> {
  const c = run.clips?.find((x) => x.kind === "story" && x.storyId === storyId);
  if (c) Object.assign(c, { composed: undefined, composeAttempts: undefined, composeSeconds: undefined, error: undefined });
  const pic = redraw ? run.pictures?.find((p) => p.storyId === storyId) : undefined;
  if (pic) {
    if (pic.imageId) await store.deleteImage(pic.imageId).catch(() => {});
    Object.assign(pic, { imageId: undefined, attempts: undefined, startedAt: undefined, error: undefined });
    // The picture as written out for composing is made again from the new one.
    files.remove(pathJoin(files.workDir(run.id), `plate-${pic.key}.png`));
  }
  run.video = undefined;
  run.join = undefined;
  run.attemptStartedAt = clock.now().toISOString();
  await setStatus(run, "composing", note);
  void startRun(run.id);
}

/** "Run all enabled shows": one run each; asks first when any of them already posted today. */
export async function runAllNow(confirm: boolean): Promise<Run[]> {
  const shows = (await activeShows()).filter((s) => s.enabled);
  if (!shows.length) throw new ActionError("No show is switched on. Switch one on in the list of shows on the Dashboard, or pick a show to run.", 400);
  const date = await today();
  const todays = await store.runsForDate(date);
  const posted = shows.filter((s) => todays.some((r) => r.showId === s.id && r.youtube));
  if (posted.length && !confirm)
    throw new ActionError(`${posted.map((s) => s.name).join(", ")} already posted today. Run all enabled shows anyway? Those shows will post a second video for today.`, 409, true);
  const out: Run[] = [];
  for (const s of shows) out.push(await runNow(true, s.id));
  return out;
}

export async function retry(id: string): Promise<Run> {
  const run = await getOr404(id);
  if (run.youtube) throw new ActionError("This episode is already on YouTube, so there is nothing to retry.");
  if (run.status !== "failed") throw new ActionError(`Retry is only for failed episodes; this one is "${STATUS_LABEL[run.status]}".`);
  if (isRunning(id)) return run;
  run.attemptStartedAt = clock.now().toISOString();
  // postingStartedAt stays: an interrupted upload is looked for on the channel before any new upload (FR-16).
  // Pictures not made yet get their full number of tries again.
  for (const pic of run.pictures ?? []) {
    if (pic.imageId) continue;
    pic.attempts = undefined;
    pic.startedAt = undefined;
    pic.error = undefined;
  }
  if (run.failedStep === "write") run.writing = undefined;
  for (const c of run.clips ?? []) {
    if (!c.composed) c.composeAttempts = undefined;
    c.error = undefined;
  }
  await setStatus(run, "waiting", `Retry from "${run.failedStep ?? "start"}"`);
  void startRun(id);
  return run;
}

export async function startOver(id: string): Promise<Run> {
  const run = await getOr404(id);
  if (run.youtube) throw new ActionError("This episode is already on YouTube. Use Run now for a new one.");
  if (!["failed", "needs_attention", "rejected", "skipped", "paused"].includes(run.status) || isRunning(id))
    throw new ActionError(`Start over is only for failed, rejected, skipped, flagged or waiting step-by-step episodes.`);
  for (const k of ["stories", "olderStories", "found", "chosen", "proceedWithFew", "script", "parts", "signOn", "signOff", "scenes", "pictures", "lookUsed", "warnings", "scriptWords", "writing", "title", "description", "heygen", "video", "error", "failedStep", "approvedAt", "skippedReason", "sourceProblems", "postingStartedAt", "mode", "presenterMode", "clips", "fallbackNote", "footage", "footageDone", "join", "pausedAt", "approvedSteps"] as const)
    delete (run as any)[k];
  files.removeEpisode(id, "all");
  run.attemptStartedAt = clock.now().toISOString();
  await setStatus(run, "waiting", "Started over");
  void startRun(id);
  return run;
}

/** What the owner reads when a show is short of its minimum number of stories, even with fill-ins. */
export function tooFewMessage(found: number, min: number, showName: string): string {
  const n = found === 1 ? "1 story was" : `${found} stories were`;
  return (
    `Only ${n} found for ${showName}, and this show needs at least ${min}. ` +
    "The app also looked at less closely related stories and at stories up to 7 days old, and found no more. " +
    `Nothing was made or posted. Press "Proceed anyway" to make the episode with ${found === 1 ? "this story" : `these ${found} stories`}, or lower the show's minimum number of stories.`
  );
}

/** "Proceed anyway": make an episode that is short of its show's minimum with the stories that were found. */
export async function proceedAnyway(id: string): Promise<Run> {
  const run = await getOr404(id);
  if (run.status !== "needs_attention" || run.error?.code !== "too_few")
    throw new ActionError("Proceed anyway is only for an episode that found fewer stories than its show needs.");
  if (isRunning(id)) return run;
  run.proceedWithFew = true;
  run.error = undefined;
  run.attemptStartedAt = clock.now().toISOString();
  await setStatus(run, "waiting", "Proceeding with fewer stories than the show's minimum");
  void startRun(id);
  return run;
}

const notLiveQuestion = (run: Run) =>
  `The schedule is off (not live yet), so nothing posts by itself. Post ${run.showName ?? "this show"}'s episode to YouTube anyway?`;

export async function approve(id: string, confirm = true): Promise<Run> {
  const run = await getOr404(id);
  if (run.status !== "review") throw new ActionError("Only an episode that is ready for review can be approved.");
  if (!confirm && !(await isLive())) throw new ActionError(notLiveQuestion(run), 409, true);
  run.approvedAt = clock.now().toISOString();
  run.attemptStartedAt = run.approvedAt;
  await setStatus(run, "posting", "Approved");
  void startRun(id);
  return run;
}

/**
 * Whether "Post video" applies: the video is finished, it is not on YouTube, and nothing is working on
 * the episode. That is an episode ready for review, a rejected one, or one that failed after its video
 * was made (for example while posting).
 */
export function canPost(run: Pick<Run, "id" | "status"> & { video?: unknown; youtube?: unknown }): boolean {
  return Boolean(run.video) && !run.youtube && ["review", "rejected", "failed"].includes(run.status) && !isRunning(run.id);
}

/** Why "Post video" is greyed out for an episode, in the owner's words ("" when it can be posted). */
export function postBlocked(run: Pick<Run, "id" | "status"> & { video?: unknown; youtube?: unknown }): string {
  if (canPost(run)) return "";
  if (run.youtube || run.status === "posted") return "This video is already on YouTube.";
  if (run.status === "posting") return "This video is being posted now.";
  return "The video is not finished being made.";
}

/** "Post video": post an episode's finished video to YouTube, whether it waits for review, was rejected, or failed after the video was made. */
export async function post(id: string, confirm = true): Promise<Run> {
  const run = await getOr404(id);
  if (run.status === "review") return approve(id, confirm);
  if (!canPost(run)) throw new ActionError(postBlocked(run) || "This episode cannot be posted now.");
  if (!confirm && !(await isLive())) throw new ActionError(notLiveQuestion(run), 409, true);
  const was = run.status;
  run.approvedAt = clock.now().toISOString();
  run.attemptStartedAt = run.approvedAt;
  run.error = undefined;
  run.failedStep = undefined;
  await setStatus(run, "posting", was === "rejected" ? "Posted after being rejected" : "Posting again");
  void startRun(id);
  return run;
}

export async function reject(id: string): Promise<Run> {
  const run = await getOr404(id);
  if (run.status !== "review") throw new ActionError("Only an episode that is ready for review can be rejected.");
  await setStatus(run, "rejected", "Rejected; not posted");
  return run;
}

const dayWords = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** Whether an episode can be deleted now, and what the owner reads before confirming (or why not). */
export function deleteInfo(run: Run, todayDate: string): { allowed: boolean; message: string } {
  const name = run.title ? `"${run.title}"` : `the ${run.showName ?? "AI Daily"} episode for ${dayWords(run.date)}`;
  if (ACTIVE.includes(run.status) || isRunning(run.id))
    return {
      allowed: false,
      message: `This episode is still being made ("${STATUS_LABEL[run.status]}"), so it cannot be deleted now. Wait until it finishes or fails, then delete it.`,
    };
  const parts = [`Delete ${name} (${run.showName ?? "AI Daily"}, ${dayWords(run.date)})? Its script, sources, pictures and history are removed from this app for good.`];
  if (run.youtube)
    parts.push(
      `It is already on YouTube. This removes it from this app only: it does NOT delete the YouTube video, which stays on your channel at ${run.youtube.url}. To take it off YouTube, delete it in YouTube Studio.`,
    );
  if (run.date === todayDate)
    parts.push(`The daily schedule will not make another ${run.showName ?? "AI Daily"} episode today in its place; press Run now if you want a new one.`);
  return { allowed: true, message: parts.join(" ") };
}

/**
 * Delete an episode for good: its pictures, then its record. An episode still being made is refused.
 * Its summary is remembered (see store.forgetRun) so the schedule does not make a new one for that
 * show and day by itself, and a video it made still counts toward the month's limit and costs.
 */
export async function deleteEpisode(id: string, confirm: boolean): Promise<{ id: string; wasOnYouTube: boolean }> {
  const first = await getOr404(id);
  const info = deleteInfo(first, await today());
  if (!info.allowed) throw new ActionError(info.message, 409);
  if (!confirm) throw new ActionError(info.message, 409, true);
  // Hold the run so no turn picks it up (and saves it back) while it is being removed.
  const holder = `delete-${crypto.randomUUID()}`;
  const now = clock.now().getTime();
  if (!(await store.claim(id, holder, now, now + 2 * 60_000)))
    throw new ActionError("This episode is being worked on right now. Try again in a minute.", 409);
  try {
    const run = await store.getRun(id);
    if (!run) throw new ActionError("Episode not found.", 404);
    const again = deleteInfo(run, await today());
    if (!again.allowed) throw new ActionError(again.message, 409);
    for (const pic of run.pictures ?? []) if (pic.imageId) await store.deleteImage(pic.imageId);
    for (const f of run.footage ?? []) if (f.imageId) await store.deleteImage(f.imageId);
    // Its video files go too (FR-65); saved sign-on and sign-off clips stay for other episodes.
    files.removeEpisode(id, "all");
    await store.forgetRun(summarize(run), clock.now().toISOString());
    log.info(`episode ${id} deleted by the owner${run.youtube ? " (its YouTube video was left in place)" : ""}`);
    return { id, wasOnYouTube: Boolean(run.youtube) };
  } finally {
    await store.release(id, holder);
  }
}

/** FR-23: change the script while reviewing; the video is made again with the new script. */
export async function editScript(id: string, script: string): Promise<Run> {
  const run = await getOr404(id);
  // A step-by-step episode waiting at its script: nothing is made yet, so only the words change.
  const early = run.status === "paused" && run.pausedAt === "script";
  if (run.status !== "review" && !early) throw new ActionError("The script can only be edited while the episode is ready for review, or while a step-by-step episode waits at its script.");
  const text = script.trim();
  if (!text) throw new ActionError("The script cannot be empty.", 400);
  const blocks = splitBlocks(text);
  const parts = run.parts ?? [];
  if (blocks.length !== parts.length)
    throw new ActionError(`Keep one line with only --- between stories: the script needs ${parts.length} story blocks and has ${blocks.length}.`, 400);
  run.parts = parts.map((p, i) => ({ ...p, text: spokenText(blocks[i]!).replace(/\s+/g, " ") }));
  run.script = joinParts(run.parts);
  run.scriptWords = countWords(run.script) - (run.parts.length - 1) + countWords(run.signOn ?? "") + countWords(run.signOff ?? "");
  if (early) {
    await setStatus(run, "paused", "Script edited by you");
    return run;
  }
  if (run.mode === "composite" && run.clips) {
    // New words for the story clips; a clip whose words did not change keeps its presenter clip.
    for (const c of run.clips) {
      const part = run.parts.find((p) => p.storyId === c.storyId);
      if (c.kind !== "story" || !part) continue;
      const text = spokenText(part.text).replace(/\s+/g, " ");
      if (text === c.text) {
        c.composed = undefined;
        continue;
      }
      Object.assign(c, { text, heygenId: undefined, heygenState: undefined, raw: undefined, rawSeconds: undefined, composed: undefined, error: undefined, composeAttempts: undefined });
    }
  } else if (run.scenes) run.scenes = (await plan(run)).scenes; // same pictures, new words
  run.heygen = undefined;
  run.video = undefined;
  run.join = undefined;
  run.attemptStartedAt = clock.now().toISOString();
  await setStatus(run, "rendering", "Script edited; making the video again");
  void startRun(id);
  return run;
}

/** After YouTube is reconnected, carry on with posts that were waiting for it. */
export async function resumeAfterReconnect() {
  await store.saveState({ youtubeNeedsReconnect: false });
  for (const run of await store.allRuns()) {
    if (run.status === "failed" && run.error?.code === "youtube_auth") await retry(run.id);
  }
}

/** On start-up and each scheduler tick on Bun: carry on with runs that were in progress. */
export async function resumeInterrupted() {
  if (!background) return;
  for (const run of await store.allRuns()) {
    if (ACTIVE.includes(run.status) && !isRunning(run.id)) {
      log.info(`resuming run ${run.id}`);
      void startRun(run.id);
    }
  }
}
