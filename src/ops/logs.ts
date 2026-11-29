// Daily log files under DATA_DIR/logs (NFR-25): one file a day, files older than 21 days removed,
// and anything that looks like a key or token scrubbed before it is written.
import { appendFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setLogSink } from "../config";

export const KEEP_LOG_DAYS = 21;

/** Takes out bearer tokens, API keys and long secret-looking strings. */
export function scrub(line: string, known: string[] = []): string {
  let out = line;
  for (const k of known) if (k && k.length >= 6) out = out.split(k).join("[hidden]");
  return out
    .replace(/(bearer\s+)[\w.~+/=-]{8,}/gi, "$1[hidden]")
    .replace(/((?:api[_-]?key|token|secret|password)["']?\s*[:=]\s*["']?)[^\s"'&,]{6,}/gi, "$1[hidden]")
    .replace(/\b(sk-[\w-]{8,}|ya29\.[\w.-]{10,})/g, "[hidden]");
}

export function startFileLogs(dir: string, knownSecrets: () => string[] = () => []) {
  mkdirSync(dir, { recursive: true });
  const prune = () => {
    const cutoff = new Date(Date.now() - KEEP_LOG_DAYS * 86400_000).toISOString().slice(0, 10);
    for (const f of readdirSync(dir)) {
      const m = /^app-(\d{4}-\d{2}-\d{2})\.log$/.exec(f);
      if (m && m[1]! < cutoff) rmSync(join(dir, f), { force: true });
    }
  };
  prune();
  let lastDay = "";
  setLogSink((line) => {
    const day = new Date().toISOString().slice(0, 10);
    if (day !== lastDay) {
      lastDay = day;
      prune();
    }
    try {
      appendFileSync(join(dir, `app-${day}.log`), `${scrub(line, knownSecrets())}\n`);
    } catch {}
  });
}
