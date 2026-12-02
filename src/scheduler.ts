import { clock, config, log } from "./config";
import { createRun, localDateTime, resumeInterrupted, startRun } from "./pipeline/run";
import type { Show } from "./show-types";
import { activeShows } from "./shows/store";
import { store } from "./store";
import type { RunSummary, Settings } from "./types";
import { isLive } from "./golive";

/** At most this many new runs start per tick, so shows due at the same time are staggered (FR-49). */
export const NEW_RUNS_PER_TICK = 2;

/** The time a show runs each day: its own, or the global one (FR-1). */
export const runTimeOf = (show: Pick<Show, "runTime">, s: Pick<Settings, "runTime">) => show.runTime || s.runTime;

/** Enabled shows whose time has passed today and that have no run today yet, earliest time first. */
export function dueShows(shows: Show[], s: Settings, todays: RunSummary[], time: string): Show[] {
  return shows
    .filter((sh) => sh.enabled && !sh.deletedAt && time >= runTimeOf(sh, s) && !todays.some((r) => r.showId === sh.id))
    .sort((a, b) => runTimeOf(a, s).localeCompare(runTimeOf(b, s)) || a.createdAt.localeCompare(b.createdAt));
}

/**
 * The episodes that count a show's day as done for the schedule: the day's episodes and the ones the
 * owner deleted, so deleting an episode never makes the schedule start a new one for that day.
 * Run now does not look at deleted ones, so it can always make a new one.
 */
export async function dayDone(date: string): Promise<RunSummary[]> {
  return [...(await store.runsForDate(date)), ...(await store.deletedForDate(date))];
}

/**
 * Called every half minute by the server's own loop, at start-up (which catches up on a run missed
 * earlier the same day, FR-67), and by the optional /api/tick address (FR-68).
 * Each enabled show whose time has passed in the configured time zone and that has no episode today
 * gets its run. Because it only looks at "has today's run happened yet", a run missed while the app
 * was down starts as soon as the app is back the same day (NFR-2). One show's problem never stops
 * another's run from starting.
 */
export async function tick() {
  const s = await store.settings();
  const { date, time } = localDateTime(clock.now(), s.timeZone);
  await resumeInterrupted();
  // Until go-live is on, the schedule starts nothing (FR-63).
  if (!(await isLive())) return;
  const due = dueShows(await activeShows(), s, await dayDone(date), time);
  for (const show of due.slice(0, NEW_RUNS_PER_TICK)) {
    try {
      log.info(`scheduled run of ${show.name} for ${date} (set for ${runTimeOf(show, s)} ${s.timeZone})`);
      const run = await createRun(date, "schedule", show);
      void startRun(run.id);
    } catch (e) {
      log.info(`scheduled run of ${show.name} could not start: ${(e as Error).message}`);
    }
  }
}

/** When a show runs next, in words ("today at 07:00" or "tomorrow at 07:00"); "off" when switched off. */
export function nextRunText(show: Show, s: Settings, todays: RunSummary[], time: string): string {
  if (!show.enabled) return "off";
  const at = runTimeOf(show, s);
  const doneToday = todays.some((r) => r.showId === show.id);
  return time < at && !doneToday ? `today at ${at}` : `tomorrow at ${at}`;
}

/** Next run of each show by id. */
export async function nextRuns(): Promise<Record<string, string>> {
  const s = await store.settings();
  const { date, time } = localDateTime(clock.now(), s.timeZone);
  const todays = await dayDone(date);
  return Object.fromEntries((await activeShows()).map((sh) => [sh.id, nextRunText(sh, s, todays, time)]));
}

/** The soonest next run over the enabled shows, as words, for the Episodes page. */
export async function nextRunAt(): Promise<string> {
  const s = await store.settings();
  const { date, time } = localDateTime(clock.now(), s.timeZone);
  const todays = await dayDone(date);
  const enabled = (await activeShows()).filter((sh) => sh.enabled);
  if (!enabled.length) return "not scheduled: no show is switched on";
  if (!(await isLive())) return "not scheduled: the schedule is off until you go live (Settings, Server tab)";
  const texts = enabled.map((sh) => nextRunText(sh, s, todays, time));
  const today = texts.filter((t) => t.startsWith("today")).sort();
  return today[0] ?? texts.sort()[0]!;
}

const safeTick = () => tick().catch((e) => log.info(`scheduler problem: ${(e as Error).message}`));

let timer: ReturnType<typeof setInterval> | undefined;
export function startScheduler() {
  void safeTick();
  timer = setInterval(safeTick, config.tickMs);
}
export function stopScheduler() {
  if (timer) clearInterval(timer);
}
