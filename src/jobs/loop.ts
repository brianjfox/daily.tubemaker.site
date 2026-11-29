// The server's own clock work, so no outside pinger is needed: the schedule is checked every 30
// seconds (and once at start-up, which catches up on a run missed earlier the same day, FR-67), and
// every 10 minutes the disk and the HTTPS certificate are checked, the daily clean-up runs once a day and the backup once a night.
import { clock, log } from "../config";
import { localDateTime } from "../pipeline/run";
import { startScheduler, stopScheduler } from "../scheduler";
import { store } from "../store";
import { spaceConfigured, backupControl, runBackup } from "../ops/backup";
import { cleanUp } from "../ops/cleanup";
import { diskUsage, gb } from "../ops/disk";
import { notifyOwner } from "../ops/notify";
import { renewIfDue } from "../ops/https";

/** The backup runs once a night, after this local time. */
export const BACKUP_TIME = "03:00";
const OPS_MS = 10 * 60_000;
let timer: ReturnType<typeof setInterval> | undefined;

export async function opsTick() {
  const s = await store.settings();
  const { date, time } = localDateTime(clock.now(), s.timeZone);
  const state = await store.state();
  const d = diskUsage();
  if (d.level !== "ok" && state.diskWarnedAt?.slice(0, 10) !== clock.now().toISOString().slice(0, 10)) {
    await store.saveState({ diskWarnedAt: clock.now().toISOString() });
    await notifyOwner(
      d.level === "stop" ? "the server's disk is full; no new videos" : "the server's disk is getting full",
      `The disk is ${Math.round(d.usedShare * 100)}% used (${gb(d.free)} free).${d.level === "stop" ? " No new video is put together until space is freed." : ""} Lower the clean-up periods in Settings or delete old episodes.`,
    );
  }
  if (state.lastCleanupDate !== date) {
    await store.saveState({ lastCleanupDate: date });
    await cleanUp().catch((e) => log.info(`clean-up problem: ${(e as Error).message}`));
  }
  // The HTTPS certificate renews itself 30 days before it ends (it waits 12 hours after a failed try).
  await renewIfDue().catch((e) => log.info(`certificate renewal problem: ${(e as Error).message}`));
  if (time >= BACKUP_TIME && state.lastBackupDate !== date && (spaceConfigured() || backupControl.space)) {
    await store.saveState({ lastBackupDate: date });
    await runBackup();
  }
}

const safeOps = () => opsTick().catch((e) => log.info(`server upkeep problem: ${(e as Error).message}`));

export function startLoops() {
  startScheduler();
  void safeOps();
  timer = setInterval(safeOps, OPS_MS);
}
export function stopLoops() {
  stopScheduler();
  if (timer) clearInterval(timer);
}
