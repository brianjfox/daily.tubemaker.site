import { existsSync } from "node:fs";
import process from "node:process";
import { resolve } from "node:path";

/** Where the app keeps the ffmpeg and ffprobe it downloads itself (src/ops/video-tools.ts), inside the data folder. */
export const BUNDLED_TOOLS = "tools/ffmpeg-6.0";
/** The path of a downloaded tool when it is there, else "". */
export function bundledTool(name: "ffmpeg" | "ffprobe"): string {
  const p = resolve(process.env.DATA_DIR || "./data", BUNDLED_TOOLS, name);
  return existsSync(p) ? p : "";
}

/** Settings kept in the database that plain (non-waiting) code needs; loaded at start and on each change (src/ops/https.ts). */
export const saved: { publicUrl: string; httpsDomain: string } = { publicUrl: "", httpsDomain: "" };
// Values read from the environment. Read lazily so tests can change them.
export const config = {
  get dataDir() {
    return process.env.DATA_DIR || "./data";
  },
  get password() {
    return process.env.DASHBOARD_PASSWORD || "";
  },
  get secretKey() {
    return process.env.SECRET_KEY || "";
  },
  /** The address the app is reached at: the one saved in the app (Domain and HTTPS panel) first, then PUBLIC_URL, then DOMAIN. */
  get publicUrl() {
    if (saved.publicUrl) return saved.publicUrl.replace(/\/$/, "");
    return (process.env.PUBLIC_URL || (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : "")).replace(/\/$/, "");
  },
  get fake() {
    return process.env.FAKE_SERVICES === "1";
  },
  get production() {
    return process.env.NODE_ENV === "production";
  },
  get pollMs() {
    return Number(process.env.POLL_MS || (process.env.FAKE_SERVICES === "1" ? 3_000 : 30_000));
  },
  get retryBaseMs() {
    return Number(process.env.RETRY_BASE_MS || 5_000);
  },
  get tickMs() {
    return Number(process.env.TICK_MS || 30_000);
  },
  get smtpUrl() {
    return process.env.SMTP_URL || "";
  },
  /** How many videos are composed at once (NFR-21). */
  get composeConcurrency() {
    return Math.max(1, Number(process.env.COMPOSE_CONCURRENCY || 1));
  },
  /** The ffmpeg and ffprobe commands: FFMPEG_PATH / FFPROBE_PATH when set, then the copies the app downloaded, then the system's. */
  get ffmpeg() {
    return process.env.FFMPEG_PATH || bundledTool("ffmpeg") || "ffmpeg";
  },
  get ffprobe() {
    return process.env.FFPROBE_PATH || bundledTool("ffprobe") || "ffprobe";
  },
  /** "fake" uses the stand-in for ffmpeg (tests and the local trial without ffmpeg); otherwise real ffmpeg. */
  get media() {
    return process.env.MEDIA || (process.env.FAKE_SERVICES === "1" ? "fake" : "real");
  },
  get mailFrom() {
    return process.env.MAIL_FROM || "Daily AI News <no-reply@localhost>";
  },
};

// A clock the tests can move forward.
let offsetMs = 0;
export const clock = {
  now: () => new Date(Date.now() + offsetMs),
  advance: (ms: number) => {
    offsetMs += ms;
  },
  reset: () => {
    offsetMs = 0;
  },
  /** Jump to a given moment (the clock then keeps running from there). */
  set: (d: Date) => {
    offsetMs = d.getTime() - Date.now();
  },
};

const lines: string[] = [];
let sink: ((line: string) => void) | undefined;
/** Where log lines also go: the daily log files on the server (src/ops/logs.ts). */
export const setLogSink = (f: ((line: string) => void) | undefined) => {
  sink = f;
};
export const log = {
  info(msg: string) {
    const line = `${new Date().toISOString()} ${msg}`;
    lines.push(line);
    if (lines.length > 500) lines.shift();
    if (process.env.QUIET_LOGS !== "1") console.log(line);
    sink?.(line);
  },
  recent: () => lines.slice(),
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** How long one request to the AI writing service may take before it is given up (WRITE_TIMEOUT_MS). */
export const writeTimeoutMs = () => Number(process.env.WRITE_TIMEOUT_MS || 75_000);
