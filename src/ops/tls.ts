// The app's own HTTPS listener (port 443 by default, HTTPS_PORT to change it), serving the same app as
// the plain-HTTP port with the Let's Encrypt certificate. A renewed certificate is loaded by starting
// the listener again in place (no restart of the app). Whether this program may open the port at all
// is found out by trying, and said plainly with the reason when it cannot.
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";

type Handler = (req: Request, server: any) => Response | Promise<Response>;
let handler: Handler | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;

export const httpsPort = () => Number(process.env.HTTPS_PORT || 443);
export const appPort = () => Number(process.env.PORT || 3000);

export type ListenStatus = { listening: boolean; port: number; code?: string; problem?: string; since?: string };
let status: ListenStatus = { listening: false, port: httpsPort() };

/** The app's request handler, given once by the server at start (tests give their own). */
export function setHttpsHandler(h: Handler) {
  handler = h;
}

export const tlsControl = {
  serve: (opts: Parameters<typeof Bun.serve>[0]) => Bun.serve(opts as any),
};

/** Starts (or starts again with a new certificate) the HTTPS listener. */
export function startHttps(certPem: string, keyPem: string): ListenStatus {
  const port = httpsPort();
  stopHttps();
  if (!handler) return (status = { listening: false, port, code: "NOHANDLER", problem: "The app has not started its web server yet." });
  try {
    server = tlsControl.serve({ port, hostname: process.env.HOST || "0.0.0.0", fetch: handler, tls: { cert: certPem, key: keyPem }, idleTimeout: 120, maxRequestBodySize: 32 * 1024 * 1024 } as any);
    status = { listening: true, port: server.port ?? port, since: new Date().toISOString() };
  } catch (e) {
    const code = String((e as any)?.code ?? "");
    status = { listening: false, port, code, problem: listenProblem(code, port, (e as Error).message) };
  }
  return status;
}

export function stopHttps() {
  try {
    server?.stop(true);
  } catch {}
  server = undefined;
  status = { ...status, listening: false };
}

export const httpsStatus = (): ListenStatus => status;

/** Tries to open a port and closes it again: "ok", or the error code. */
export function probePort(port: number): { ok: boolean; code?: string; problem?: string } {
  if (status.listening && status.port === port) return { ok: true };
  try {
    const s = tlsControl.serve({ port, hostname: process.env.HOST || "0.0.0.0", fetch: () => new Response("") } as any);
    s.stop(true);
    return { ok: true };
  } catch (e) {
    const code = String((e as any)?.code ?? "");
    return { ok: false, code, problem: listenProblem(code, port, (e as Error).message) };
  }
}

/** Who this program runs as and what lets it open ports below 1024. */
export function processFacts() {
  let user = "";
  try {
    user = userInfo().username;
  } catch {}
  const uid = process.getuid?.() ?? -1;
  let unprivilegedFrom = 1024;
  try {
    unprivilegedFrom = Number(readFileSync("/proc/sys/net/ipv4/ip_unprivileged_port_start", "utf8").trim());
  } catch {}
  let bindCapability = false;
  try {
    const eff = /CapEff:\s*([0-9a-f]+)/i.exec(readFileSync("/proc/self/status", "utf8"))?.[1];
    if (eff) bindCapability = (BigInt(`0x${eff}`) & (1n << 10n)) !== 0n;
  } catch {}
  return { user: user || (uid === 0 ? "root" : `user ${uid}`), uid, unprivilegedFrom, bindCapability, mayOpenLowPorts: uid === 0 || bindCapability || unprivilegedFrom <= 443 };
}

export function listenProblem(code: string, port: number, raw = ""): string {
  const who = processFacts().user;
  if (code === "EACCES" || /permission denied/i.test(raw))
    return `The app runs as "${who}", which may not open port ${port}: on Linux only the root user, or a program given the permission to open low ports, may use ports below 1024.`;
  if (code === "EADDRINUSE" || /in use/i.test(raw)) return `Another program on this server already uses port ${port} (for example a web server or proxy set up in front of the app), so the app cannot take it.`;
  return `Port ${port} could not be opened: ${raw || code || "unknown reason"}.`;
}
