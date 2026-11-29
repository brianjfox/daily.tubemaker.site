import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

process.env.FAKE_SERVICES = "1";
process.env.POLL_MS = "5";
process.env.RETRY_BASE_MS = "1";
process.env.QUIET_LOGS = "1";
process.env.DASHBOARD_PASSWORD = "test-password";
process.env.SECRET_KEY = "test-secret-key";

const { createApp } = await import("../src/app");
const { store } = await import("../src/store");
const { clock } = await import("../src/config");
const { fakeControl } = await import("../src/services/fake");
const { waitIdle, driveInBackground } = await import("../src/pipeline/run");
const { useStorage } = await import("../src/store");
const { serverStorage } = await import("../src/storage/server");
const { setLive } = await import("../src/golive");
const { saveCapability } = await import("../src/heygen/presenter");

export { store, clock, fakeControl, waitIdle };

/** Read everything again from the data folder, as a restarted app does. */
export function reopen() {
  useStorage(serverStorage(process.env.DATA_DIR!));
}

export const HEYGEN_KEY = "hg_live_SECRET_123456";

/**
 * A fresh, empty app with stand-in services and a signed-in owner, with go-live on. The stand-in
 * presenters use HeyGen's own background (the earlier method) unless a presenter mode is given:
 * "transparent" or "green" makes episodes the composite way, with the stand-in for ffmpeg.
 */
export async function fresh(settings: Record<string, unknown> = {}, opts: { mode?: "transparent" | "green" | "fallback"; live?: boolean } = {}) {
  await waitIdle();
  process.env.DATA_DIR = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "news-test-"));
  driveInBackground(true);
  reopen();
  fakeControl.reset();
  clock.reset();
  await store.saveSettings({ ...(await store.settings()), avatarId: "avatar-anna", voiceId: "voice-clear", timeZone: "UTC", runTime: "23:59", ...settings } as any);
  await store.saveSecrets({ heygenKey: HEYGEN_KEY, youtubeRefreshToken: "refresh-token-SECRET-9876" });
  await setLive(opts.live ?? true);
  for (const a of ["avatar-anna", "avatar-james"]) await saveCapability(a, { mode: opts.mode ?? "fallback", validatedPresets: ["wide", "medium", "close"] });
  const app = createApp();
  const login = await app.request("/api/login", { method: "POST", body: JSON.stringify({ password: "test-password" }), headers: { "content-type": "application/json" } });
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  async function call(method: string, path: string, body?: unknown) {
    const res = await app.request(path, {
      method,
      headers: { cookie, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, text };
  }
  return { app, cookie, call, dataDir: process.env.DATA_DIR! };
}

export async function runNowAndWait(call: Awaited<ReturnType<typeof fresh>>["call"], confirm = false) {
  const r = await call("POST", "/api/runs", { confirm });
  await waitIdle();
  if (r.status !== 202) return { ...r, episode: undefined as any, actions: undefined as any };
  const d = await call("GET", `/api/episodes/${r.json.episode.id}`);
  return { ...r, episode: d.json.episode, actions: d.json.actions };
}

export async function episode(call: Awaited<ReturnType<typeof fresh>>["call"], id: string) {
  return (await call("GET", `/api/episodes/${id}`)).json;
}
