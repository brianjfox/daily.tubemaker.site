// The server program (FR-61): one always-on process on the droplet. It opens the SQLite database
// and the files under DATA_DIR, serves the dashboard on PORT (plain HTTP on 0.0.0.0), and runs its own
// scheduler and upkeep. It needs no settings to start: the key that unlocks saved credentials is made
// on first start and kept in the data folder, and the password is chosen on the dashboard's set-up page; the domain, HTTPS, backups and
// ffmpeg are optional and only warned about. It listens first and does slower checks afterwards.
import { accessSync, constants, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { createApp } from "./app";
import { config, log } from "./config";
import { mailSetup } from "./services/real";
import { passwordSource, removeLegacyPasswordFile } from "./dashboard-password";
import { loadSavedAddress, serveHttps } from "./ops/https";
import { setHttpsHandler } from "./ops/tls";
import { autoInstallVideoTools } from "./ops/video-tools";
import { isLive } from "./golive";
import { startLoops } from "./jobs/loop";
import { startFileLogs } from "./ops/logs";
import { ensureSecretKey, keyFilePath } from "./secret-key";
import { useMailer } from "./services/mailer";
import { nodemailerMailer } from "./services/mail-nodemailer";
import { seedTrial } from "./setup";
import { serverStorage } from "./storage/server";
import { store, useStorage } from "./store";

const started = Date.now();
process.on("unhandledRejection", (e) => log.info(`WARNING: unexpected error (the server keeps running): ${(e as Error)?.stack ?? e}`));
process.on("uncaughtException", (e) => log.info(`WARNING: unexpected error (the server keeps running): ${e?.stack ?? e}`));

log.info(`Starting Daily AI News (${config.production ? "production" : "local trial"}, Bun ${Bun.version}).`);

/** The data folder, made if missing; when it cannot be written, a folder in the home directory instead. */
function usableDataDir(): string {
  const wanted = isAbsolute(config.dataDir) ? config.dataDir : join(process.cwd(), config.dataDir);
  try {
    mkdirSync(wanted, { recursive: true });
    accessSync(wanted, constants.W_OK);
    return wanted;
  } catch (e) {
    const fallback = resolve(homedir(), "daily-ai-news-data");
    log.info(`WARNING: the data folder ${wanted} cannot be written (${(e as Error).message}). Using ${fallback} instead; set DATA_DIR to a writable folder that is kept between releases.`);
    mkdirSync(fallback, { recursive: true });
    process.env.DATA_DIR = fallback;
    return fallback;
  }
}
const dataDir = usableDataDir();

if (!config.production && !process.env.DASHBOARD_PASSWORD) {
  // Local trial: a fixed password and stand-in services, so the dashboard opens without set-up.
  process.env.DASHBOARD_PASSWORD = "password";
  if (!process.env.FAKE_SERVICES) process.env.FAKE_SERVICES = "1";
  log.info('Local trial mode: password is "password" and all services are stand-ins.');
}
// Older versions made a password nobody could see (it was only in the log); the set-up page replaces it.
if (removeLegacyPasswordFile(dataDir)) log.info("The made-up dashboard password of the earlier version was removed; the dashboard asks for a new password on first visit.");

const keySource = ensureSecretKey(dataDir);
if (keySource === "created")
  log.info(`A new key that unlocks saved credentials was made and kept in ${keyFilePath(dataDir)}. Keep a copy: run "bun run export-secret-key".`);

startFileLogs(resolve(dataDir, "logs"), () => [process.env.DASHBOARD_PASSWORD ?? "", process.env.SECRET_KEY ?? "", process.env.SPACES_SECRET ?? "", process.env.CF_API_TOKEN ?? ""]);
useStorage(serverStorage(dataDir));
useMailer(nodemailerMailer);
// A restart in the middle of an episode leaves that episode's lease behind (up to 3 hours while
// composing); let go of it now, so the episode carries on at once instead of when the lease runs out.
const leftBehind = await store.releaseAll();
if (leftBehind) log.info(`Let go of ${leftBehind} ${leftBehind === 1 ? "lease" : "leases"} left by the program that ran before; unfinished episodes carry on now.`);
await loadSavedAddress();
const pwSource = await passwordSource();
log.info(
  pwSource === "environment"
    ? "Dashboard password: the one in DASHBOARD_PASSWORD."
    : pwSource === "saved"
      ? "Dashboard password: the one set on the dashboard (change it in Settings)."
      : "No dashboard password yet: open the dashboard address in a browser to set one. Whoever opens it first sets it, so do it now.",
);

const app = createApp();
const port = Number(process.env.PORT || 3000);
const hostname = process.env.HOST || "0.0.0.0";
Bun.serve({ port, hostname, fetch: app.fetch, idleTimeout: 120, maxRequestBodySize: 32 * 1024 * 1024 });
log.info(`Listening on http://${hostname}:${port} (health check: /health) after ${Date.now() - started} ms; data in ${dataDir}.`);
// HTTPS on its own port (443) once the app holds a real Let's Encrypt certificate for the domain.
setHttpsHandler(app.fetch);
await serveHttps().catch((e) => log.info(`WARNING: HTTPS could not be started: ${(e as Error).message}`));

// Slower work and optional parts, after the server already answers.
try {
  await seedTrial();
  if (config.production) {
    if (!config.publicUrl) log.info("Note: no DOMAIN or PUBLIC_URL set, so the dashboard is served over plain HTTP and YouTube sign-in uses this server's own address.");
    if (!(await mailSetup())) log.info("Note: no email server is set (Settings, Email server), so warning emails are not sent; they still show on the dashboard.");
    if (!process.env.SPACES_BUCKET) log.info("Note: no storage space set up (SPACES_BUCKET ...), so nightly backups are off.");
  }
  // ffmpeg puts the videos together; without it, episodes fall back to HeyGen's own background. When it
  // is missing, the app downloads its own copy into the data folder (the Server page shows the progress).
  await autoInstallVideoTools();
  const live = await isLive();
  log.info(`Dashboard ready on port ${port}${config.fake ? " (stand-in services)" : ""}; data in ${dataDir}; schedule ${live ? "live" : "off (go-live not turned on)"}.`);
  void store.settings();
  startLoops();
} catch (e) {
  log.info(`WARNING: a start-up step failed, but the dashboard still answers: ${(e as Error)?.stack ?? e}`);
}
