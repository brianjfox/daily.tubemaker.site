// The go-live switch (FR-63, IR-15). Until the owner turns it on, the daily schedule starts nothing and
// a manual run stops at "Ready for review", so the new server never posts the same day's episode as
// the old Cloudflare app. The page banner reads the last known value without waiting.
import { clock } from "./config";
import { store } from "./store";

let known = false;
/** The last value read or saved, for the page banner. */
export const liveNow = () => known;

export async function isLive(): Promise<boolean> {
  known = Boolean((await store.state()).scheduleLive);
  return known;
}

export async function setLive(on: boolean) {
  await store.saveState({ scheduleLive: on, liveChangedAt: clock.now().toISOString() });
  known = on;
}
