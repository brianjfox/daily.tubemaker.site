// The server program and its upkeep: it starts on PORT with its data under DATA_DIR and keeps it
// across restarts; nightly backups to a stand-in storage space; the secret-key export.
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clock, fakeControl, fresh, runNowAndWait, store, waitIdle } from "./helpers";
import { memoryDb } from "./sqlite-db";
import { sqlStorage } from "../src/storage/sql";
import { serverStorage } from "../src/storage/server";
import { useStorage } from "../src/store";
import { backupControl, KEEP_BACKUPS, listBackups, runBackup, type Space } from "../src/ops/backup";
import { tick } from "../src/scheduler";
import { setLive } from "../src/golive";
import { localDateTime } from "../src/pipeline/run";
import type { Run } from "../src/types";
import { summarize } from "../src/types";

const root = join(import.meta.dir, "..");
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  backupControl.space = undefined;
});

describe("the server program", () => {
  const start = (env: Record<string, string>) =>
    Bun.spawn(["bun", "src/server.ts"], { cwd: root, env: { ...process.env, FAKE_SERVICES: "", QUIET_LOGS: "", MEDIA: "fake", ...env }, stdout: "pipe", stderr: "pipe" });
  async function waitReady(proc: ReturnType<typeof start>) {
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
    let out = "";
    const until = Date.now() + 20_000;
    while (Date.now() < until && !out.includes("Dashboard ready")) {
      const { value, done } = await reader.read();
      if (done) break;
      out += new TextDecoder().decode(value);
    }
    reader.releaseLock();
    return out;
  }

  test("starts on PORT with its data under DATA_DIR, asks for the password, and keeps what was saved across a restart", async () => {
    const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "server-"));
    const port = String(41000 + Math.floor(Math.random() * 2000));
    const env = { PORT: port, DATA_DIR: dir, NODE_ENV: "production", DASHBOARD_PASSWORD: "pw-server-test", SECRET_KEY: "", DOMAIN: "news.example.com" };
    let proc = start(env);
    try {
      const out = await waitReady(proc);
      expect(out).toContain("Dashboard ready on port");
      expect(out).toContain("schedule off");
      const base = `http://127.0.0.1:${port}`;
      expect((await fetch(`${base}/api/health`)).status).toBe(200);
      expect((await fetch(`${base}/api/episodes`)).status).toBe(401);
      // Behind a proxy with a domain, plain http to that name is sent to https; the bare address is not.
      const viaHttp = await fetch(`${base}/`, { headers: { "x-forwarded-proto": "http", host: "news.example.com" }, redirect: "manual" });
      expect(viaHttp.status).toBe(301);
      expect(viaHttp.headers.get("location")).toBe("https://news.example.com/");
      expect((await fetch(`${base}/`, { headers: { "x-forwarded-proto": "http" }, redirect: "manual" })).status).toBe(302);
      const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "pw-server-test" }) });
      const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
      const put = await fetch(`${base}/api/settings`, { method: "PUT", headers: { cookie, "content-type": "application/json", origin: base }, body: JSON.stringify({ runTime: "05:45" }) });
      expect(put.status).toBe(200);
      expect(existsSync(join(dir, "db", "app.sqlite"))).toBe(true);
      expect(existsSync(join(dir, "keys", "secret.key"))).toBe(true);
      expect(existsSync(join(dir, "logs"))).toBe(true);
      proc.kill();
      await proc.exited;
      proc = start(env);
      await waitReady(proc);
      const again = await fetch(`${base}/api/settings`, { headers: { cookie } });
      expect(again.status).toBe(200); // the same key file signs the same sessions
      expect(((await again.json()) as any).settings.runTime).toBe("05:45");
      // The key export prints the key kept in the data folder.
      const exp = Bun.spawnSync(["bun", "scripts/export-secret-key.ts"], { cwd: root, env: { ...process.env, DATA_DIR: dir, SECRET_KEY: "" } });
      expect(exp.stdout.toString()).toContain(readFileSync(join(dir, "keys", "secret.key"), "utf8").trim());
    } finally {
      proc.kill();
      await proc.exited;
    }
  }, 60_000);

  test("a restart lets go of the lease the program before left on an episode, so the episode carries on at once", async () => {
    // An episode whose program stopped while composing: its lease would otherwise hold for up to 3 hours.
    const { call, dataDir } = await fresh();
    const { episode } = await runNowAndWait(call);
    const now = Date.now();
    expect(await store.claim(episode.id, "the-program-before", now, now + 3 * 60 * 60_000)).toBe(true);
    expect(await store.claim(episode.id, "the-new-program", now, now + 60_000)).toBe(false);
    const port = String(45000 + Math.floor(Math.random() * 2000));
    const proc = start({ DATA_DIR: dataDir, PORT: port, NODE_ENV: "production", DASHBOARD_PASSWORD: "test-password", FAKE_SERVICES: "1", VIDEO_TOOLS_AUTO_INSTALL: "0" });
    try {
      const out = await waitReady(proc);
      expect(out).toContain("Let go of 1 lease left by the program that ran before");
      expect(await store.claim(episode.id, "the-new-program", Date.now(), Date.now() + 60_000)).toBe(true);
    } finally {
      proc.kill();
      await proc.exited;
    }
  }, 60_000);

  test("starts in production with nothing set and no ffmpeg: answers on PORT within seconds, asks for a password to be set on the dashboard (never printed), warns about ffmpeg", async () => {
    // What a plain droplet has: only PATH, HOME and PORT, an empty data folder, and no ffmpeg.
    const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "server-"));
    const port = String(43000 + Math.floor(Math.random() * 2000));
    const minimal = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? dir, DATA_DIR: join(dir, "data"), TMPDIR: process.env.TMPDIR ?? "", PORT: port, NODE_ENV: "production", FFMPEG_PATH: "/nonexistent/ffmpeg", FFPROBE_PATH: "/nonexistent/ffprobe", QUIET_LOGS: "", VIDEO_TOOLS_AUTO_INSTALL: "0" };
    const run = () => Bun.spawn(["bun", "src/server.ts"], { cwd: root, env: minimal, stdout: "pipe", stderr: "pipe" });
    // An earlier version made a password and only printed it to the log; it is dropped.
    const legacy = join(dir, "data", "keys", "dashboard-password");
    mkdirSync(join(dir, "data", "keys"), { recursive: true });
    writeFileSync(legacy, "old-made-up-password\n");
    let proc = run();
    try {
      const startedAt = Date.now();
      const out = await waitReady(proc);
      const base = `http://127.0.0.1:${port}`;
      expect((await fetch(`${base}/health`)).status).toBe(200);
      expect(Date.now() - startedAt).toBeLessThan(10_000);
      expect(out).toContain("Listening on http://0.0.0.0:");
      expect(out).toContain("WARNING: Video tools not ready");
      // No password is made or printed: every page goes to the set-up page until one is set.
      expect(existsSync(legacy)).toBe(false); // the earlier version's made-up password is gone
      expect(out).not.toContain("old-made-up-password");
      expect(out).toContain("No dashboard password yet");
      expect(existsSync(join(dir, "data", "keys", "secret.key"))).toBe(true);
      for (const path of ["/", "/settings", "/server", "/login"]) {
        const r = await fetch(`${base}${path}`, { redirect: "manual" });
        expect(r.status).toBe(302);
        expect(r.headers.get("location")).toBe("/setup");
      }
      expect((await fetch(`${base}/api/episodes`)).status).toBe(403);
      // No domain: plain http is served, not sent to https.
      const setup = await fetch(`${base}/setup`, { headers: { "x-forwarded-proto": "http" }, redirect: "manual" });
      expect(setup.status).toBe(200);
      const page = await setup.text();
      expect(page).toContain("Set your dashboard password");
      expect(page).toContain("Whoever opens this address first sets the password");
      const pw = "a-long-chosen-password";
      const form = (fields: Record<string, string>) => fetch(`${base}/setup`, { method: "POST", body: new URLSearchParams(fields), redirect: "manual" });
      expect((await form({ password: "short", again: "short" })).status).toBe(400);
      const made = await form({ password: pw, again: pw });
      expect(made.status).toBe(303);
      const cookie = made.headers.get("set-cookie")!.split(";")[0]!;
      const home = await fetch(`${base}/`, { headers: { cookie } });
      expect(home.status).toBe(200);
      expect(await home.text()).toContain("Video tools not ready");
      // The set-up page is gone once a password exists, and a second visitor cannot set another.
      expect((await fetch(`${base}/setup`, { redirect: "manual" })).headers.get("location")).toBe("/login");
      expect((await form({ password: "someone-elses-password", again: "someone-elses-password" })).headers.get("location")).toBe("/login");
      expect((await fetch(`${base}/login`, { redirect: "manual" })).status).toBe(200);
      // A restart keeps the password; it never shows in the log.
      proc.kill();
      await proc.exited;
      proc = run();
      const again = await waitReady(proc);
      expect(again).toContain("the one set on the dashboard");
      expect((await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: pw }) })).status).toBe(200);
      expect((await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "someone-elses-password" }) })).status).toBe(401);
      const logs = readdirSync(join(dir, "data", "logs")).map((n) => readFileSync(join(dir, "data", "logs", n), "utf8")).join("");
      expect(logs).toContain("The dashboard password was set on the set-up page.");
      for (const text of [out, again, logs]) expect(text).not.toContain(pw);
    } finally {
      proc.kill();
      await proc.exited;
    }
  }, 60_000);
});

describe("backups (NFR-9)", () => {
  function memorySpace(fail = false): Space & { objects: Map<string, Uint8Array> } {
    const objects = new Map<string, Uint8Array>();
    return {
      objects,
      async write(k, d) {
        if (fail) throw new Error("the storage space refused the upload (403)");
        objects.set(k, d);
      },
      exists: async (k) => objects.has(k),
      list: async (p) => [...objects.keys()].filter((k) => k.startsWith(p)),
      delete: async (k) => void objects.delete(k),
      read: async (k) => objects.get(k)!,
    };
  }

  test("a consistent database copy and the pictures go to the space; the last 14 are kept; a failure warns the owner", async () => {
    const { call } = await fresh({ alertEmail: "owner@example.com" }, { mode: "transparent" });
    await store.saveImage("background", "image/png", new Uint8Array([1, 2, 3]), clock.now().toISOString());
    const sp = memorySpace();
    for (let i = 1; i <= 15; i++) sp.objects.set(`daily-news-backups/db/2026-01-${String(i).padStart(2, "0")}T03-00-00-000Z.sqlite.gz`, new Uint8Array([0]));
    backupControl.space = sp;
    const r = await runBackup();
    expect(r.ok).toBe(true);
    const kept = await listBackups(sp);
    expect(kept).toHaveLength(KEEP_BACKUPS);
    expect(kept[0]).toBe(r.key!);
    const db = Bun.gunzipSync(sp.objects.get(r.key!)! as Uint8Array<ArrayBuffer>);
    expect(new TextDecoder().decode(db.subarray(0, 15))).toBe("SQLite format 3");
    expect([...sp.objects.keys()].some((k) => k.includes("/images/background-"))).toBe(true);
    expect((await call("GET", "/api/status/backup")).json.last.ok).toBe(true);

    backupControl.space = memorySpace(true);
    const bad = (await call("POST", "/api/backup/run")).json;
    expect(bad.ok).toBe(false);
    expect(fakeControl.outbox.some((m) => m.to === "owner@example.com" && m.subject.includes("backup failed"))).toBe(true);
    expect((await call("GET", "/server")).text).toContain("The backup failed");
  });
});
