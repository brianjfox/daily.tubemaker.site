// How each avatar look's presenter is placed over the room (FR-8, FR-31, FR-50), and the saved
// sign-on and sign-off clips reused while their words, avatar, look and voice are unchanged (FR-60).
import { createHash } from "node:crypto";
import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { clock } from "../config";
import { files } from "../files/store";
import { storage, store, type AvatarCapability } from "../store";

export type PresenterMode = AvatarCapability["mode"];
export const MODE_LABEL: Record<PresenterMode, string> = {
  transparent: "Placed over the room (see-through video from HeyGen)",
  green: "Placed over the room (filmed on green, removed by the app)",
  fallback: "Not placed over the room: HeyGen's own background picture, no camera moves",
};

export async function avatarCapabilities(): Promise<Record<string, AvatarCapability>> {
  return (await store.state()).avatarModes ?? {};
}
export async function capabilityOf(avatarId: string): Promise<AvatarCapability | undefined> {
  return (await avatarCapabilities())[avatarId];
}
export async function saveCapability(avatarId: string, patch: Partial<AvatarCapability>) {
  const all = await avatarCapabilities();
  const now = clock.now().toISOString();
  const next: AvatarCapability = { ...(all[avatarId] ?? { mode: "transparent" as const }), ...patch, at: now };
  await store.saveState({ avatarModes: { ...all, [avatarId]: next } });
  return next;
}

/** The mode to try first for an avatar: what is known, else see-through. */
export async function modeFor(avatarId: string): Promise<PresenterMode> {
  return (await capabilityOf(avatarId))?.mode ?? "transparent";
}

/** The reuse key of a sign-on or sign-off clip. */
export function clipHash(p: { kind: string; text: string; avatarId: string; voiceId: string; engine: string; mode: string; /** How the words are spoken (src/heygen/voice.ts deliveryKey); "" changes nothing. */ delivery?: string }) {
  return createHash("sha256").update(JSON.stringify([p.kind, p.text.trim(), p.avatarId, p.voiceId, p.engine, p.mode, ...(p.delivery ? [p.delivery] : [])])).digest("hex").slice(0, 32);
}

type CacheEntry = { path: string; seconds: number; mode: string; createdAt: string; lastUsed: string };
const readCache = async () => ((await storage().getDoc("presenterCache")) as Record<string, CacheEntry> | undefined) ?? {};

/** A saved clip for this hash whose file is still there. */
export async function cachedClip(hash: string): Promise<CacheEntry | undefined> {
  const c = (await readCache())[hash];
  if (!c || !existsSync(c.path)) return undefined;
  await storage().putDoc("presenterCache", { ...(await readCache()), [hash]: { ...c, lastUsed: clock.now().toISOString() } });
  return c;
}

/** Keep a copy of a freshly made sign-on or sign-off clip for later days. */
export async function keepClip(hash: string, from: string, seconds: number, mode: string) {
  const ext = from.split(".").pop() || "mp4";
  const path = join(files.ensure(files.cacheDir()), `${hash}.${ext}`);
  if (from !== path) copyFileSync(from, path);
  const now = clock.now().toISOString();
  await storage().putDoc("presenterCache", { ...(await readCache()), [hash]: { path, seconds, mode, createdAt: now, lastUsed: now } });
}

/** Drop saved clips not used for this many days (a changed sign-on is never used again). */
export async function pruneClipCache(days: number): Promise<number> {
  const all = await readCache();
  const cutoff = new Date(clock.now().getTime() - days * 86400_000).toISOString();
  let n = 0;
  for (const [h, c] of Object.entries(all))
    if (c.lastUsed < cutoff) {
      files.remove(c.path);
      delete all[h];
      n++;
    }
  if (n) await storage().putDoc("presenterCache", all);
  return n;
}
