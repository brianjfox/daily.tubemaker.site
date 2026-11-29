// Shared bits for the phase 1 proof scripts. They use your own HeyGen key and the server's ffmpeg,
// and write everything under ./proof-output. See docs/platform-findings.md, "Phase 1 proof".
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

export const OUT = resolve(process.env.PROOF_OUT || "proof-output");
mkdirSync(OUT, { recursive: true });
export const out = (name: string) => join(OUT, name);

export function heygenKey() {
  const k = process.env.HEYGEN_API_KEY || "";
  if (!k) {
    console.error("Set HEYGEN_API_KEY to your HeyGen API key first, for example:\n  HEYGEN_API_KEY=... bun run proof:avatars");
    process.exit(1);
  }
  return k;
}

export async function heygen(path: string, init: RequestInit = {}) {
  const res = await fetch(`https://api.heygen.com${path}`, {
    ...init,
    headers: { "X-Api-Key": heygenKey(), "Content-Type": "application/json", Accept: "application/json", ...((init.headers as Record<string, string>) || {}) },
  });
  const body = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new Error(`HeyGen answered ${res.status}: ${JSON.stringify(body?.error ?? body).slice(0, 400)}`);
  return body;
}

/** Peak memory (MB) of a command and its wall time (s), read from /proc while it runs. */
export async function measure(cmd: string[]): Promise<{ seconds: number; peakMb: number; code: number }> {
  const t0 = Date.now();
  const p = Bun.spawn(cmd, { stdout: "ignore", stderr: "inherit" });
  let peak = 0;
  const timer = setInterval(async () => {
    try {
      const status = await Bun.file(`/proc/${p.pid}/status`).text();
      const kb = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0);
      peak = Math.max(peak, kb / 1024);
    } catch {}
  }, 250);
  const code = await p.exited;
  clearInterval(timer);
  return { seconds: (Date.now() - t0) / 1000, peakMb: Math.round(peak), code };
}

export const table = (rows: Record<string, unknown>[]) => console.table(rows);
