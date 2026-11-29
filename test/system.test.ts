// The first-run password set-up, the Video tools panel and the domain and address parts of the Server
// page, driven through the dashboard with stand-ins for downloads, name lookups and web requests.
// Let's Encrypt itself is in test/https.test.ts.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { clock, fresh, store } from "./helpers";
import { createApp } from "../src/app";
import { limits } from "../src/auth";
import { bundledTool, config, saved } from "../src/config";
import { normalizeDomain } from "../src/ops/https";
import { getJob, resetSystem, system } from "../src/ops/system";
import { autoInstallVideoTools, RELEASES, runSelfTest, videoToolsControl } from "../src/ops/video-tools";
import { checkFfmpeg } from "../src/compose/ffmpeg";
import { composeAvailable } from "../src/pipeline/run";

const IP = "203.0.113.7";

async function waitJob(kind: "video-tools" | "https") {
  await getJob(kind)?.done;
  return getJob(kind)!;
}

const original = { ...videoToolsControl };
beforeEach(() => limits.reset());
afterEach(async () => {
  await getJob("video-tools")?.done;
  await getJob("https")?.done;
  resetSystem();
  Object.assign(videoToolsControl, original, { releases: RELEASES });
  clock.reset();
  process.env.MEDIA = "";
  process.env.DASHBOARD_PASSWORD = "test-password";
  process.env.NODE_ENV = "";
  saved.publicUrl = "";
  saved.httpsDomain = "";
});

describe("first-run password set-up", () => {
  async function noPassword() {
    await fresh();
    delete process.env.DASHBOARD_PASSWORD;
    return createApp();
  }
  const form = (app: ReturnType<typeof createApp>, path: string, fields: Record<string, string>, cookie = "") =>
    app.request(path, { method: "POST", body: new URLSearchParams(fields), headers: cookie ? { cookie } : {} });

  test("every page goes to set-up until a password is set; it is kept hashed, signs the owner in, and the page is gone after", async () => {
    const app = await noPassword();
    for (const path of ["/", "/shows", "/settings", "/server", "/episodes/x", "/login"]) {
      const r = await app.request(path);
      expect(r.status).toBe(302);
      expect(r.headers.get("location")).toBe("/setup");
    }
    expect((await app.request("/api/settings")).status).toBe(403);
    expect((await app.request("/health")).status).toBe(200);
    const page = await (await app.request("/setup")).text();
    expect(page).toContain("Set your dashboard password");
    expect(page).toContain("Whoever opens this address first sets the password");
    expect(page).toContain("At least 10 characters");

    const short = await form(app, "/setup", { password: "123456789", again: "123456789" });
    expect(short.status).toBe(400);
    expect(await short.text()).toContain("at least 10 characters");
    const differ = await form(app, "/setup", { password: "0123456789", again: "0123456780" });
    expect(await differ.text()).toContain("not the same");
    expect((await store.state()).dashboardPassword).toBeUndefined();

    const ok = await form(app, "/setup", { password: "my long password", again: "my long password" });
    expect(ok.status).toBe(303);
    expect(ok.headers.get("location")).toBe("/");
    const cookie = ok.headers.get("set-cookie")!.split(";")[0]!;
    expect((await app.request("/settings", { headers: { cookie } })).status).toBe(200);
    const kept = (await store.state()).dashboardPassword!;
    expect(kept.hash).toStartWith("$argon2id$");
    expect(JSON.stringify(await store.state())).not.toContain("my long password");

    // Gone after: the page and a second try both go to sign-in, and the password stays.
    expect((await app.request("/setup")).headers.get("location")).toBe("/login");
    expect((await form(app, "/setup", { password: "an attacker pw", again: "an attacker pw" })).headers.get("location")).toBe("/login");
    expect((await store.state()).dashboardPassword!.hash).toBe(kept.hash);
    expect((await app.request("/")).headers.get("location")).toBe("/login");
    expect((await form(app, "/login", { password: "my long password" })).status).toBe(303);
    expect((await form(app, "/login", { password: "wrong password" })).status).toBe(401);
  });

  test("set-up is rate-limited", async () => {
    const app = await noPassword();
    const tries = [];
    for (let i = 0; i < 12; i++) tries.push((await form(app, "/setup", { password: "short", again: "short" })).status);
    expect(tries.slice(0, 10).every((s) => s === 400)).toBe(true);
    expect(tries[10]).toBe(429);
    const blocked = await form(app, "/setup", { password: "my long password", again: "my long password" });
    expect(blocked.status).toBe(429);
    expect(await blocked.text()).toContain("Too many tries");
    expect((await store.state()).dashboardPassword).toBeUndefined();
  });

  test("Change password in Settings: needs the current one, signs other browsers out", async () => {
    const app = await noPassword();
    const made = await form(app, "/setup", { password: "first password", again: "first password" });
    const cookie = made.headers.get("set-cookie")!.split(";")[0]!;
    const other = (await form(app, "/login", { password: "first password" })).headers.get("set-cookie")!.split(";")[0]!;
    expect(await (await app.request("/settings", { headers: { cookie } })).text()).toContain("Change password");

    const wrong = await form(app, "/settings/password", { current: "not it", password: "second password", again: "second password" }, cookie);
    expect(decodeURIComponent(wrong.headers.get("location")!)).toContain("current password is not right");
    const short = await form(app, "/settings/password", { current: "first password", password: "short", again: "short" }, cookie);
    expect(decodeURIComponent(short.headers.get("location")!)).toContain("at least 10 characters");

    const changed = await form(app, "/settings/password", { current: "first password", password: "second password", again: "second password" }, cookie);
    expect(decodeURIComponent(changed.headers.get("location")!)).toContain("Password changed");
    const mine = changed.headers.get("set-cookie")!.split(";")[0]!;
    expect((await app.request("/settings", { headers: { cookie: mine } })).status).toBe(200);
    expect((await app.request("/settings", { headers: { cookie: other } })).status).toBe(302);
    expect((await form(app, "/login", { password: "first password" })).status).toBe(401);
    expect((await form(app, "/login", { password: "second password" })).status).toBe(303);
  });

  test("DASHBOARD_PASSWORD in the environment skips set-up and cannot be changed in Settings", async () => {
    const { app, cookie } = await fresh();
    expect((await app.request("/setup")).headers.get("location")).toBe("/login");
    const page = await (await app.request("/settings", { headers: { cookie } })).text();
    expect(page).toContain("changed there, not here");
    const r = await app.request("/settings/password", { method: "POST", body: new URLSearchParams({ current: "test-password", password: "0123456789", again: "0123456789" }), headers: { cookie } });
    expect(decodeURIComponent(r.headers.get("location")!)).toContain("cannot be changed here");
  });

  test("wrong sign-in passwords are rate-limited", async () => {
    const { app } = await fresh();
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await app.request("/api/login", { method: "POST", body: JSON.stringify({ password: "nope" }), headers: { "content-type": "application/json" } })).status;
    expect(last).toBe(429);
  });
});

describe("Video tools", () => {
  /** A stand-in release: small gzip files whose checksums are known, served by a stand-in download site. */
  function standInRelease(opts: { corrupt?: boolean } = {}) {
    const script = (name: string) => `#!/bin/sh\necho "${name} version 6.0-standin"\n`;
    const files = new Map<string, Buffer>();
    const items = (["ffmpeg", "ffprobe"] as const).map((name) => {
      const gz = Buffer.from(gzipSync(Buffer.from(script(name))));
      const url = `https://downloads.test/${name}-linux-x64.gz`;
      files.set(url, gz);
      return { name, url, sha256: createHash("sha256").update(opts.corrupt && name === "ffprobe" ? Buffer.from("other") : gz).digest("hex"), size: gz.length };
    });
    videoToolsControl.releases = { x64: items };
    videoToolsControl.arch = () => "x64";
    const fetched: string[] = [];
    system.fetch = async (url: string) => {
      fetched.push(url);
      const body = files.get(url);
      return body ? new Response(body as BodyInit, { headers: { "content-length": String(body.length) } }) : new Response("missing", { status: 404 });
    };
    return { fetched };
  }

  test("Download video tools: fetched over HTTPS, checksum verified, made runnable in the data folder, used before the system's copy, and the self-test runs", async () => {
    const { call, dataDir } = await fresh();
    process.env.MEDIA = "real";
    const { fetched } = standInRelease();
    videoToolsControl.check = async () => (bundledTool("ffmpeg") ? { ok: true, message: "ffmpeg 6.0 is ready." } : { ok: false, message: "Video tools not ready: videos cannot be put together." });
    let tested = 0;
    videoToolsControl.selfTest = async () => {
      tested++;
      return { ok: true, message: "Self-test passed: a 1.0-second video." };
    };
    composeAvailable.ok = false;

    const before = (await call("GET", "/server")).text;
    expect(before).toContain("Not ready");
    expect(before).toContain("Download video tools");
    expect(before).not.toMatch(/apt-get|apt install|sudo|log in to/i);
    expect(config.ffmpeg).toBe("ffmpeg");

    expect((await call("POST", "/server/video-tools/download")).status).toBe(303);
    const job = await waitJob("video-tools");
    expect(job.status).toBe("ok");
    expect(fetched).toEqual(["https://downloads.test/ffmpeg-linux-x64.gz", "https://downloads.test/ffprobe-linux-x64.gz"]);
    const polled = (await call("GET", "/api/system/jobs/video-tools")).json;
    expect(polled.output).toContain("ffmpeg: checksum verified.");
    expect(polled.output).toMatch(/ffprobe: [\d.]+ of [\d.]+ MB \(100%\)/);
    expect(polled.message).toContain("no restart needed");
    const ffmpegPath = join(dataDir, "tools/ffmpeg-6.0/ffmpeg");
    expect(config.ffmpeg).toBe(ffmpegPath);
    expect(config.ffprobe).toBe(join(dataDir, "tools/ffmpeg-6.0/ffprobe"));
    expect(statSync(ffmpegPath).mode & 0o111).toBeTruthy();
    expect(Bun.spawnSync([ffmpegPath]).stdout.toString()).toContain("ffmpeg version 6.0-standin");
    // The font is a real TTF file given by its full path.
    expect([...readFileSync(join(dataDir, "tools/fonts/Roboto-Bold.ttf")).subarray(0, 4)]).toEqual([0, 1, 0, 0]);
    expect(tested).toBe(1);
    expect(composeAvailable.ok).toBe(true);
    const after = (await call("GET", "/server")).text;
    expect(after).toContain("Ready");
    expect(after).toContain("the copy the app downloaded into its data folder");
    expect(after).toContain("Passed");
    expect(after).toContain("Download video tools again");

    // Run self-test on its own.
    videoToolsControl.selfTest = async () => ({ ok: false, message: "ffmpeg could not make the test video (no encoder)." });
    const r = await call("POST", "/server/video-tools/test");
    expect(r.status).toBe(303);
    expect((await store.state()).videoToolsTest).toMatchObject({ ok: false, message: "ffmpeg could not make the test video (no encoder)." });
  });

  test("a download whose checksum differs is refused and not used", async () => {
    const { call, dataDir } = await fresh();
    process.env.MEDIA = "real";
    standInRelease({ corrupt: true });
    videoToolsControl.check = async () => ({ ok: false, message: "Video tools not ready." });
    await call("POST", "/server/video-tools/download");
    const job = await waitJob("video-tools");
    expect(job.status).toBe("failed");
    expect(job.message).toContain("checksum differs");
    expect(existsSync(join(dataDir, "tools/ffmpeg-6.0/ffprobe"))).toBe(false);
  });

  test("an unknown kind of server gets a plain message and no button", async () => {
    const { call } = await fresh();
    process.env.MEDIA = "real";
    videoToolsControl.arch = () => "linux-riscv64";
    videoToolsControl.check = async () => ({ ok: false, message: "Video tools not ready." });
    const html = (await call("GET", "/server")).text;
    expect(html).not.toContain("btn-download-video-tools");
    expect(html).toContain("no ready-made copy");
  });

  test("start downloads by itself when missing; after a failed try not again for a day", async () => {
    await fresh();
    process.env.MEDIA = "real";
    standInRelease();
    system.fetch = async () => new Response("down", { status: 503 });
    videoToolsControl.check = async () => ({ ok: false, message: "Video tools not ready." });
    expect(await autoInstallVideoTools()).toBe("started");
    await waitJob("video-tools");
    await Bun.sleep(5);
    expect((await store.state()).videoToolsAuto?.ok).toBe(false);
    expect(await autoInstallVideoTools()).toBe("tried-before");
    clock.advance(25 * 3600_000);
    expect(await autoInstallVideoTools()).toBe("started");
    await waitJob("video-tools");
    videoToolsControl.check = async () => ({ ok: true, message: "ffmpeg 6.0 is ready." });
    expect(await autoInstallVideoTools()).toBe("present");
    process.env.VIDEO_TOOLS_AUTO_INSTALL = "0";
    videoToolsControl.check = async () => ({ ok: false, message: "Video tools not ready." });
    clock.advance(25 * 3600_000);
    expect(await autoInstallVideoTools()).toBe("skipped");
    delete process.env.VIDEO_TOOLS_AUTO_INSTALL;
  });

  test("the real self-test, when this machine has ffmpeg", async () => {
    await fresh();
    process.env.MEDIA = "real";
    if (!(await checkFfmpeg()).ok) return; // no ffmpeg here: proven on the server by the Server page's self-test
    const r = await runSelfTest();
    expect(r.message).toContain("Self-test passed");
  }, 60_000);
});

describe("Domain and address", () => {
  test("the page shows this server's address and whether the domain points here", async () => {
    await fresh();
    system.publicIp = async () => IP;
    system.resolve4 = async (name) => (name === "news.example.com" ? ["198.51.100.1"] : []);
    const app = createApp();
    const { cookie } = await fresh();
    expect(await (await app.request("/server", { headers: { cookie } })).text()).toContain(IP);
    const post = (path: string, fields: Record<string, string> = {}) => app.request(path, { method: "POST", body: new URLSearchParams(fields), headers: { cookie } });
    const saved1 = await post("/server/domain", { domain: "https://News.Example.com/" });
    expect(decodeURIComponent(saved1.headers.get("location")!)).toContain(`news.example.com points to 198.51.100.1, not to this server (${IP})`);
    expect((await store.state()).domain).toBe("news.example.com");
    system.resolve4 = async () => [];
    expect(decodeURIComponent((await post("/server/dns-check")).headers.get("location")!)).toContain(`does not point anywhere yet`);
    system.resolve4 = async () => [IP];
    expect(decodeURIComponent((await post("/server/dns-check")).headers.get("location")!)).toContain(`points to this server (${IP})`);
    expect(decodeURIComponent((await post("/server/domain", { domain: "not a domain" })).headers.get("location")!)).toContain("is not a domain name");
  });

  test("the app's address can be set and cleared by hand", async () => {
    await fresh();
    const app = createApp();
    const { cookie } = await fresh();
    const post = (v: string) => app.request("/server/public-url", { method: "POST", body: new URLSearchParams({ publicUrl: v }), headers: { cookie } });
    await post("https://news.example.com/");
    expect(config.publicUrl).toBe("https://news.example.com");
    expect(decodeURIComponent((await post("news")).headers.get("location")!)).toContain("starting with https://");
    await post("");
    expect(config.publicUrl).toBe("");
  });

  test("behind a proxy with an https PUBLIC_URL, plain http to that name goes to https; the IP and the check path do not", async () => {
    const { cookie } = await fresh();
    const app = createApp();
    process.env.NODE_ENV = "production";
    saved.publicUrl = "https://news.example.com";
    const r = await app.request("http://news.example.com/server", { headers: { cookie, "x-forwarded-proto": "http" } });
    expect(r.status).toBe(301);
    expect(r.headers.get("location")).toBe("https://news.example.com/server");
    expect((await app.request(`http://${IP}/server`, { headers: { cookie, "x-forwarded-proto": "http" } })).status).toBe(200);
    expect((await app.request("http://news.example.com/.well-known/acme-challenge/x", { headers: { "x-forwarded-proto": "http" } })).status).toBe(404);
    const secure = await app.request("http://news.example.com/server", { headers: { cookie, "x-forwarded-proto": "https" } });
    expect(secure.status).toBe(200);
    expect(secure.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect((await app.request(`http://${IP}/health`)).headers.get("strict-transport-security")).toBeNull();
  });

  test("helpers: domain cleaning", () => {
    expect(normalizeDomain(" HTTPS://News.Example.com:443/path ")).toEqual({ domain: "news.example.com" });
    expect("problem" in normalizeDomain("138.197.72.188")).toBe(true);
    expect("problem" in normalizeDomain("localhost")).toBe(true);
  });
});
