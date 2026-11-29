// Running commands and outside requests for the Server page (video tools download, HTTPS certificates).
// Everything outside the app goes through `system`, so tests swap in stand-ins for the commands,
// files, name lookups and web requests. Long work runs as a job whose output the page shows as it comes.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { promises as dns } from "node:dns";
import { clock, log } from "../config";

export type RunResult = { code: number | null; output: string; timedOut: boolean };
export type RunOptions = { timeoutMs?: number; onOutput?: (text: string) => void; env?: Record<string, string> };
export type Runner = (cmd: string[], opts?: RunOptions) => Promise<RunResult>;

/** Runs a command, passing its output on as it comes, and stops it at the time limit. */
export const realRunner: Runner = async (cmd, opts = {}) => {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { ...process.env, ...opts.env } });
  } catch (e) {
    const output = `${cmd[0]} could not be started: ${(e as Error).message}\n`;
    opts.onOutput?.(output);
    return { code: 127, output, timedOut: false };
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, opts.timeoutMs ?? 10 * 60_000);
  let output = "";
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    const reader = stream.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const text = dec.decode(value, { stream: true });
      output += text;
      if (output.length > 400_000) output = output.slice(-200_000);
      opts.onOutput?.(text);
    }
  };
  await Promise.all([pump(proc.stdout as ReadableStream<Uint8Array>), pump(proc.stderr as ReadableStream<Uint8Array>)]).catch(() => {});
  const code = await proc.exited;
  clearTimeout(timer);
  return { code: timedOut ? null : code, output, timedOut };
};

export type Privilege = "root" | "sudo" | "none";

async function realPrivilege(): Promise<Privilege> {
  if (process.getuid?.() === 0) return "root";
  const r = await realRunner(["sudo", "-n", "true"], { timeoutMs: 5000 }).catch(() => undefined);
  return r?.code === 0 ? "sudo" : "none";
}

/** This server's public address: DigitalOcean's own record of the droplet first, then an outside service. */
async function realPublicIp(): Promise<string> {
  const tries: [string, number][] = [
    ["http://169.254.169.254/metadata/v1/interfaces/public/0/ipv4/address", 1500],
    ["https://api.ipify.org", 4000],
    ["https://ifconfig.me/ip", 4000],
  ];
  for (const [url, ms] of tries) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
      const text = (await res.text()).trim();
      if (res.ok && /^\d{1,3}(\.\d{1,3}){3}$/.test(text)) return text;
    } catch {}
  }
  return "";
}

/** The addresses a name points at, asked of public name servers so a fresh change shows as soon as possible. */
async function realResolve4(name: string): Promise<string[]> {
  try {
    const r = new dns.Resolver({ timeout: 4000, tries: 2 } as any);
    r.setServers(["1.1.1.1", "8.8.8.8"]);
    return await r.resolve4(name);
  } catch (e) {
    const code = (e as any)?.code;
    if (code === "ENOTFOUND" || code === "ENODATA") return [];
    return dns.resolve4(name).catch(() =>
      dns
        .lookup(name, { all: true, family: 4 })
        .then((list) => list.map((a) => a.address))
        .catch(() => []),
    );
  }
}

/** The TXT values of a name, asked of public name servers (DNS-01 checks). */
async function realResolveTxt(name: string): Promise<string[]> {
  try {
    const r = new dns.Resolver({ timeout: 4000, tries: 2 } as any);
    r.setServers(["1.1.1.1", "8.8.8.8"]);
    return (await r.resolveTxt(name)).map((parts) => parts.join(""));
  } catch {
    return [];
  }
}

export const system = {
  run: realRunner as Runner,
  privilege: realPrivilege as () => Promise<Privilege>,
  /** True inside a container without its own service manager (such as the Docker set-up), where the server's web ports are not the app's to change. */
  inContainer: () => existsSync("/.dockerenv") && !existsSync("/run/systemd/system"),
  exists: (path: string) => existsSync(path),
  readFile: (path: string): string | undefined => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  },
  /** Writes a system file: directly as root, through sudo otherwise. */
  writeFile: async (path: string, content: string): Promise<void> => {
    if ((await system.privilege()) === "root") {
      writeFileSync(path, content);
      return;
    }
    const proc = Bun.spawn(["sudo", "-n", "tee", path], { stdin: new Blob([content]), stdout: "ignore", stderr: "pipe" });
    if ((await proc.exited) !== 0) throw new Error((await new Response(proc.stderr).text()).trim() || `could not write ${path}`);
  },
  publicIp: realPublicIp,
  resolve4: realResolve4,
  resolveTxt: realResolveTxt as (name: string) => Promise<string[]>,
  fetch: (url: string, init?: RequestInit) => fetch(url, init),
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  pid: () => process.pid,
};
const original = { ...system };
/** Puts the real commands back (tests). */
export function resetSystem() {
  Object.assign(system, original);
  jobs.clear();
  cachedIp = "";
  lookingUp = undefined;
}

let cachedIp = "";
let lookingUp: Promise<string> | undefined;
/** This server's public address; waits at most 2.5 seconds (the page then says it is still being found). */
export async function publicIp(): Promise<string> {
  if (cachedIp) return cachedIp;
  lookingUp ??= system
    .publicIp()
    .catch(() => "")
    .then((ip) => {
      cachedIp = ip;
      lookingUp = undefined;
      return ip;
    });
  return Promise.race([lookingUp, new Promise<string>((r) => setTimeout(() => r(""), 2500))]);
}

/** The command as run with the rights it needs: as is for root, through sudo otherwise. */
export async function asAdmin(cmd: string[]): Promise<string[]> {
  return (await system.privilege()) === "sudo" ? ["sudo", "-n", ...cmd] : cmd;
}

// ---------- jobs ----------

export type JobKind = "video-tools" | "https";
export type Job = { kind: JobKind; status: "running" | "ok" | "failed"; output: string; message: string; startedAt: string; endedAt?: string; result?: Record<string, string>; done?: Promise<void> };
const jobs = new Map<JobKind, Job>();

export const getJob = (kind: JobKind) => jobs.get(kind);

/** Starts work in the background unless the same kind is already running; the job collects its output. */
export function startJob(kind: JobKind, work: (job: Job, say: (text: string) => void) => Promise<{ ok: boolean; message: string; result?: Record<string, string> }>): Job {
  const running = jobs.get(kind);
  if (running?.status === "running") return running;
  const job: Job = { kind, status: "running", output: "", message: "", startedAt: clock.now().toISOString() };
  jobs.set(kind, job);
  const say = (text: string) => {
    job.output += text;
    if (job.output.length > 200_000) job.output = `…\n${job.output.slice(-150_000)}`;
  };
  job.done = (async () => {
    try {
      const r = await work(job, say);
      job.status = r.ok ? "ok" : "failed";
      job.message = r.message;
      job.result = r.result;
    } catch (e) {
      job.status = "failed";
      job.message = `Something went wrong: ${(e as Error).message}`;
    }
    job.endedAt = clock.now().toISOString();
    say(`\n${job.message}\n`);
    log.info(`${kind === "https" ? "HTTPS certificate" : "Video tools download"}: ${job.message}`);
  })();
  return job;
}

/** Runs one step of a job, showing the command and its output; returns the result. */
export async function step(say: (t: string) => void, cmd: string[], opts: RunOptions = {}): Promise<RunResult> {
  say(`$ ${cmd.join(" ")}\n`);
  const r = await system.run(cmd, { ...opts, onOutput: say });
  if (r.timedOut) say(`(stopped: it ran past its time limit of ${Math.round((opts.timeoutMs ?? 600_000) / 60_000)} minutes)\n`);
  return r;
}
