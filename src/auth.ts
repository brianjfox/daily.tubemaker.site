import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { clock, config, saved } from "./config";
import { passwordSource, passwordVersion, verifyPassword } from "./dashboard-password";

const COOKIE = "session";
const DAYS = 30;

function sign(value: string) {
  return createHmac("sha256", config.secretKey).update(value).digest("base64url");
}

export const checkPassword = (given: string) => verifyPassword(given);

export async function issueSession(c: Context) {
  const expires = clock.now().getTime() + DAYS * 86400_000;
  const value = `${expires}.${sign(`${expires}|${await passwordVersion()}`)}`;
  // Secure whenever the page came over HTTPS (straight to the app's HTTPS port, or a proxy in front says so in X-Forwarded-Proto).
  setCookie(c, COOKIE, value, { httpOnly: true, sameSite: "Lax", secure: isSecure(c), path: "/", maxAge: DAYS * 86400 });
}

export function endSession(c: Context) {
  deleteCookie(c, COOKIE, { path: "/" });
}

async function valid(cookie: string | undefined) {
  if (!cookie) return false;
  const [exp, sig] = cookie.split(".");
  if (!exp || !sig) return false;
  const expected = sign(`${exp}|${await passwordVersion()}`);
  if (expected.length !== sig.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return false;
  return Number(exp) > clock.now().getTime();
}

/** The visitor's address: the connection's, or the one Caddy passes on when the connection is from this machine. */
export function clientIp(c: Context): string {
  let direct = "";
  try {
    direct = (c.env as any)?.requestIP?.(c.req.raw)?.address ?? "";
  } catch {}
  const local = !direct || direct === "127.0.0.1" || direct === "::1" || direct === "::ffff:127.0.0.1";
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  return (local && forwarded) || direct || "local";
}

/** Counts tries per visitor in a time window. */
export function rateLimiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return {
    /** Records a try; false when the visitor has used up its tries for now. */
    hit(key: string): boolean {
      const now = Date.now();
      const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      if (list.length >= max) {
        hits.set(key, list);
        return false;
      }
      list.push(now);
      hits.set(key, list);
      if (hits.size > 5000) hits.delete(hits.keys().next().value!);
      return true;
    },
    reset() {
      hits.clear();
    },
  };
}
/** The set-up page: 10 tries per visitor and 40 in all per 15 minutes. Sign-in: 20 wrong passwords per visitor per 15 minutes. */
export const limits = {
  setup: rateLimiter(10, 15 * 60_000),
  setupAll: rateLimiter(40, 15 * 60_000),
  login: rateLimiter(20, 15 * 60_000),
  reset() {
    this.setup.reset();
    this.setupAll.reset();
    this.login.reset();
  },
};

const OPEN = new Set(["/health", "/api/health", "/api/tick"]);

/** Whether the request came over HTTPS: straight to the app's HTTPS port, or through a proxy that says so. */
export function isSecure(c: Context): boolean {
  const proto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (proto) return proto === "https";
  return new URL(c.req.url).protocol === "https:";
}

/** The names whose plain-http visits are sent to https: the domain the app serves HTTPS for, and an https PUBLIC_URL's name behind a proxy that says the visit was plain http. */
function httpsHosts(c: Context): string[] {
  const out: string[] = [];
  if (saved.httpsDomain) out.push(saved.httpsDomain);
  if (config.production && config.publicUrl.startsWith("https://") && c.req.header("x-forwarded-proto") === "http") out.push(new URL(config.publicUrl).hostname);
  return out;
}

/**
 * Plain-http visits to the HTTPS domain go on to https; the set-up page until a password exists; then
 * a password for everything except sign-in.
 */
export const guard: MiddlewareHandler = async (c, next) => {
  const url = new URL(c.req.url);
  // Plain-http visits to the HTTPS domain go on to https. A front proxy's X-Forwarded-Proto is trusted
  // when present. The Let's Encrypt check path, /health and the bare IP address stay on plain http.
  const host = (c.req.header("x-forwarded-host") ?? c.req.header("host") ?? url.host).split(",")[0]!.trim().split(":")[0]!.toLowerCase();
  if (!isSecure(c) && !c.req.path.startsWith("/.well-known/acme-challenge/") && c.req.path !== "/health" && httpsHosts(c).includes(host))
    return c.redirect(`https://${host}${url.pathname}${url.search}`, 301);
  const path = c.req.path;
  if (OPEN.has(path) || path.startsWith("/static/")) return next();
  if ((await passwordSource()) === "none") {
    if (path === "/setup") return next();
    if (path.startsWith("/api/")) return c.json({ error: "Set the dashboard password first: open the dashboard address in a browser." }, 403);
    return c.redirect("/setup");
  }
  if (path === "/setup") return c.redirect("/login");
  if (path === "/login" || path === "/api/login") return next();
  if (await valid(getCookie(c, COOKIE))) return next();
  if (path.startsWith("/api/")) return c.json({ error: "Please sign in." }, 401);
  return c.redirect("/login");
};
