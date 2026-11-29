// The dashboard password. DASHBOARD_PASSWORD in the environment wins and skips set-up. Otherwise the
// owner chooses it on the first-run set-up page; it is kept hashed (argon2id) in the database, under
// the data folder, so it survives a new release. It is never written to the log.
import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { clock, config } from "./config";
import { store } from "./store";

export const MIN_PASSWORD = 10;

/** The file older versions kept a made-up password in; it was only ever printed to the log. */
export const legacyPasswordFile = (dataDir: string) => resolve(dataDir, "keys", "dashboard-password");

/** Removes the made-up password of older versions, which the owner could not see, so set-up shows instead. */
export function removeLegacyPasswordFile(dataDir: string): boolean {
  const path = legacyPasswordFile(dataDir);
  if (!existsSync(path)) return false;
  rmSync(path, { force: true });
  return true;
}

export type PasswordSource = "environment" | "saved" | "none";

export async function passwordSource(): Promise<PasswordSource> {
  if (config.password) return "environment";
  return (await store.state()).dashboardPassword?.hash ? "saved" : "none";
}

/** Changes whenever the password changes, so sessions signed before a change end. */
export async function passwordVersion(): Promise<string> {
  if (config.password) return "env";
  return (await store.state()).dashboardPassword?.setAt ?? "none";
}

export async function verifyPassword(given: string): Promise<boolean> {
  if (!given) return false;
  if (config.password) {
    const a = createHmac("sha256", "pw").update(given).digest();
    const b = createHmac("sha256", "pw").update(config.password).digest();
    return timingSafeEqual(a, b);
  }
  const saved = (await store.state()).dashboardPassword;
  if (!saved?.hash) return false;
  try {
    return await Bun.password.verify(given, saved.hash);
  } catch {
    return false;
  }
}

/** The plain problem with a new password and its repeat, or "" when it is fine. */
export function passwordProblem(pw: string, again: string): string {
  if (pw.length < MIN_PASSWORD) return `The password needs at least ${MIN_PASSWORD} characters.`;
  if (pw !== again) return "The two passwords are not the same. Type the same password twice.";
  return "";
}

let busy: Promise<unknown> = Promise.resolve();
/** One password change at a time, so two people setting up at once cannot both win. */
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = busy.then(work, work);
  busy = next.catch(() => {});
  return next;
}

/** Saves the hashed password. With onlyIfNone, refuses (returns false) when a password exists already. */
export function savePassword(pw: string, opts: { onlyIfNone?: boolean } = {}): Promise<boolean> {
  return serial(async () => {
    if (opts.onlyIfNone && (await passwordSource()) !== "none") return false;
    const hash = await Bun.password.hash(pw, { algorithm: "argon2id" });
    await store.saveState({ dashboardPassword: { hash, setAt: `${clock.now().toISOString()}-${crypto.randomUUID().slice(0, 8)}` } });
    return true;
  });
}
