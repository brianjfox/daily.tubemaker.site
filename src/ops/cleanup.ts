// Clean-up of old files (FR-66): an episode's working clips go a set number of days after it was
// posted (default 7) and its finished video after a longer period (default 30). Records, scripts,
// sources and YouTube links stay. An episode that is not posted (still being made, failed, needs
// attention, waiting for review) is never touched.
import { existsSync } from "node:fs";
import { clock, log } from "../config";
import { files } from "../files/store";
import { pruneClipCache } from "../heygen/presenter";
import { store } from "../store";

/** Saved sign-on and sign-off clips not used for this many days are removed. */
export const KEEP_UNUSED_CLIPS_DAYS = 30;

export type CleanupReport = { clipsRemoved: string[]; finalsRemoved: string[]; cacheRemoved: number };

export async function cleanUp(): Promise<CleanupReport> {
  const s = await store.settings();
  const now = clock.now().getTime();
  const report: CleanupReport = { clipsRemoved: [], finalsRemoved: [], cacheRemoved: 0 };
  for (const summary of await store.allRuns()) {
    if (summary.status !== "posted") continue;
    const run = await store.getRun(summary.id);
    if (!run?.youtube) continue;
    const days = (now - new Date(run.youtube.postedAt).getTime()) / 86400_000;
    let changed = false;
    if (days >= s.keepClipsDays && !run.filesRemovedAt) {
      files.removeEpisode(run.id, "work");
      run.filesRemovedAt = clock.now().toISOString();
      for (const c of run.clips ?? []) {
        if (!c.reused) c.raw = undefined;
        c.composed = undefined;
      }
      report.clipsRemoved.push(run.id);
      changed = true;
    }
    if (days >= s.keepFinalDays && !run.finalRemovedAt) {
      if (existsSync(files.finalPath(run.id))) files.remove(files.finalPath(run.id));
      run.finalRemovedAt = clock.now().toISOString();
      report.finalsRemoved.push(run.id);
      changed = true;
    }
    if (changed) await store.saveRun(run);
  }
  report.cacheRemoved = await pruneClipCache(KEEP_UNUSED_CLIPS_DAYS);
  if (report.clipsRemoved.length || report.finalsRemoved.length || report.cacheRemoved)
    log.info(`clean-up: working clips of ${report.clipsRemoved.length} episodes, ${report.finalsRemoved.length} finished videos and ${report.cacheRemoved} unused saved clips removed`);
  return report;
}
