import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { config } from "./config";
import { PlainError } from "./retry";
import type { ImageKind, Storage, StoredImage } from "./storage/types";
import { byNewest, SettingsSchema, summarize, type Run, type RunSummary, type Settings } from "./types";

let storage: Storage | undefined;

/** Each entry chooses where data lives before the app answers: files on Bun, D1 on Cloudflare. */
export function useStorage(chosen: Storage) {
  storage = chosen;
}
const db = () => {
  if (!storage) throw new Error("no storage chosen: the entry calls useStorage");
  return storage;
};
/** The chosen storage, for the show store (src/shows/store.ts). */
export { db as storage };

type State = {
  youtubeNeedsReconnect?: boolean;
  oauthState?: string;
  /** Stock-price requests made per day, so the free limit is never passed. */
  priceUse?: { date: string; count: number };
  /** Set when making a picture was cut off by the host's processing-time limit (the Workers free plan); cleared once a picture is made. */
  cpuLimit?: { at: string; runId: string } | null;
  /** The show last picked for Run now, offered first next time (FR-42). */
  lastRunShow?: string;
  /** The go-live switch (src/golive.ts): off until the owner turns it on. */
  scheduleLive?: boolean;
  liveChangedAt?: string;
  /** Per HeyGen avatar look: how its presenter is placed over the room and which camera settings were checked (src/heygen/presenter.ts). */
  avatarModes?: Record<string, AvatarCapability>;
  /** The last backup to the Space and the last disk warning sent (src/ops). */
  lastBackup?: { at: string; ok: boolean; message: string; key?: string };
  diskWarnedAt?: string;
  lastCleanupDate?: string;
  lastBackupDate?: string;
  /**
   * What is kept of each deleted episode: its summary, so the daily schedule still counts its show's
   * day as done (no new episode starts by itself for that day), the monthly video limit and cost
   * still count a video that was paid for, and a new run never takes its id.
   */
  deletedEpisodes?: DeletedEpisode[];
  /** The dashboard password chosen on the set-up page, hashed (src/dashboard-password.ts). */
  dashboardPassword?: { hash: string; setAt: string };
  /** The address the app is reached at, set by the Domain and HTTPS panel (src/ops/https.ts); wins over PUBLIC_URL. */
  publicUrl?: string;
  /** The owner's domain and when HTTPS for it was last set up and answered. */
  domain?: string;
  httpsReadyAt?: string | null;
  /** The app's last try at installing the video tools by itself at start, and whether it worked. */
  videoToolsAuto?: { at: string; ok: boolean };
  /** The last one-second self-test of the video tools. */
  videoToolsTest?: { at: string; ok: boolean; message: string };
  /** Let's Encrypt, built into the app (src/ops/https.ts). */
  acme?: AcmeState;
};

export type AcmeMode = "staging" | "production";
export type AcmeState = {
  /** Which Let's Encrypt service the next certificate comes from: staging (test) first, then production. */
  mode?: AcmeMode;
  /** How the domain is proven: a file the app serves on port 80 (http-01), or a DNS TXT record through a provider's API (dns-01). */
  method?: "http-01" | "dns-01";
  dnsProvider?: "cloudflare" | "digitalocean";
  /** The certificate kept on disk for each service. */
  certs?: Partial<Record<AcmeMode, { domain: string; notAfter: string; issuedAt: string; method: string }>>;
  lastAttempt?: { at: string; ok: boolean; message: string; renewal?: boolean };
  lastRenewal?: { at: string; ok: boolean; message: string };
  failNotifiedAt?: string;
  /** Plain-http visits to the domain are sent on to https (on unless the owner turns it off). */
  redirect?: boolean;
};

/**
 * What is known about placing an avatar look over the room: "transparent" (HeyGen's see-through
 * video), "green" (a green backdrop the app removes) or "fallback" (HeyGen's own background picture,
 * no camera moves). validatedPresets: camera settings the owner checked with Check framing.
 */
export type AvatarCapability = { mode: "transparent" | "green" | "fallback"; reason?: string; at: string; validatedPresets?: string[] };

export type DeletedEpisode = RunSummary & { deletedAt: string };

/** Deleted episodes are remembered this long (long enough for the month's limit and costs). */
const KEEP_DELETED_DAYS = 400;

class Store {
  async allRuns(): Promise<RunSummary[]> {
    return (await db().listRuns()).sort(byNewest);
  }
  getRun(id: string) {
    return db().getRun(id);
  }
  async runsForDate(date: string) {
    return (await this.allRuns()).filter((r) => r.date === date);
  }
  saveRun(run: Run) {
    return db().putRun(run, summarize(run));
  }
  /** Episodes the owner deleted, newest last. */
  async deletedEpisodes(): Promise<DeletedEpisode[]> {
    return (await this.state()).deletedEpisodes ?? [];
  }
  /** Deleted episodes of a day, for the scheduler: their show's day counts as done. */
  async deletedForDate(date: string) {
    return (await this.deletedEpisodes()).filter((r) => r.date === date);
  }
  /** Every episode that counts toward the monthly limit and costs: the listed ones and deleted ones that made a video. */
  async spendRuns(): Promise<RunSummary[]> {
    return [...(await this.allRuns()), ...(await this.deletedEpisodes()).filter((r) => r.madeVideo)];
  }
  /** Remember a deleted episode's summary (dropping ones older than KEEP_DELETED_DAYS), then remove its record. */
  async forgetRun(summary: RunSummary, deletedAt: string) {
    const cutoff = new Date(new Date(deletedAt).getTime() - KEEP_DELETED_DAYS * 86400_000).toISOString().slice(0, 10);
    const kept = (await this.deletedEpisodes()).filter((r) => r.date >= cutoff && r.id !== summary.id);
    await this.saveState({ deletedEpisodes: [...kept, { ...summary, deletedAt }] });
    await db().deleteRun(summary.id);
  }
  claim(id: string, holder: string, nowMs: number, untilMs: number) {
    return db().claim(id, holder, nowMs, untilMs);
  }
  release(id: string, holder: string) {
    return db().release(id, holder);
  }
  /**
   * For the server's start-up only: one program works on the runs there, so a lease found at start
   * was left by the program that ran before (a restart or a new release) and nothing holds it any more.
   */
  releaseAll() {
    return db().releaseAll();
  }

  async settings(): Promise<Settings> {
    return SettingsSchema.parse((await db().getDoc("settings")) ?? {});
  }
  async saveSettings(next: Settings) {
    await db().putDoc("settings", SettingsSchema.parse(next));
  }

  async state(): Promise<State> {
    return ((await db().getDoc("state")) as State | undefined) ?? {};
  }
  async saveState(patch: State) {
    await db().putDoc("state", { ...(await this.state()), ...patch });
  }

  // Pictures (backgrounds and scene pictures).
  async saveImage(kind: ImageKind, mime: string, bytes: Uint8Array, createdAt: string): Promise<string> {
    const id = `${kind}-${createdAt.replace(/[^0-9]/g, "").slice(0, 14)}-${crypto.randomUUID().slice(0, 8)}`;
    await db().putImage({ id, kind, mime, bytes, createdAt });
    return id;
  }
  image(id: string): Promise<StoredImage | undefined> {
    return db().getImage(id);
  }
  deleteImage(id: string) {
    return db().deleteImage(id);
  }
  pruneImages(kind: ImageKind, beforeIso: string) {
    return db().pruneImages(kind, beforeIso);
  }

  // Credentials, encrypted with a key derived from SECRET_KEY.
  private key() {
    if (!config.secretKey) throw new SecretsUnreadable();
    return createHash("sha256").update(config.secretKey).digest();
  }
  /** The saved keys. Throws SecretsUnreadable when they cannot be decrypted; never returns garbage. */
  async secrets(): Promise<Record<string, string>> {
    const box = (await db().getDoc("secrets")) as { iv: string; tag: string; data: string } | undefined;
    if (!box) return {};
    try {
      const d = createDecipheriv("aes-256-gcm", this.key(), Buffer.from(box.iv, "base64"));
      d.setAuthTag(Buffer.from(box.tag, "base64"));
      const text = Buffer.concat([d.update(Buffer.from(box.data, "base64")), d.final()]).toString("utf8");
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== "object") throw new Error("not a record");
      return parsed;
    } catch {
      throw new SecretsUnreadable();
    }
  }
  async secret(name: SecretName): Promise<string> {
    return (await this.secrets())[name] || "";
  }
  /** Which keys are saved, each shown only by its last four characters, or why they cannot be read. */
  async secretStatus(): Promise<SecretStatus> {
    try {
      const all = await this.secrets();
      const endings: Partial<Record<SecretName, string>> = {};
      // No part of a password is shown, not even its last characters.
      for (const n of SECRET_NAMES) if (all[n]) endings[n] = n === "smtpPassword" ? "" : keyEnding(all[n]!);
      return { endings };
    } catch (e) {
      return { endings: {}, problem: (e as Error).message };
    }
  }
  /**
   * Save keys. A blank value, a masked placeholder or the dashboard password (which browsers fill
   * into password fields by themselves) never replaces a saved key; null removes one. Pasted keys
   * are cleaned of spaces, line breaks, quotes and a "Bearer" or "X-Api-Key:" prefix. When the
   * saved keys cannot be read (SECRET_KEY changed), the new keys replace them: the old ones are lost.
   */
  async saveSecrets(patch: Partial<Record<SecretName, string | null>>): Promise<SaveSecretsResult> {
    const result: SaveSecretsResult = { saved: [], ignored: [] };
    const changes: [string, string | null][] = [];
    for (const [k, raw] of Object.entries(patch)) {
      if (raw === undefined) continue;
      if (raw === null) {
        changes.push([k, null]);
        continue;
      }
      // A password is kept exactly as typed (it may hold spaces or quotes); pasted keys are cleaned.
      const v = k === "smtpPassword" ? String(raw).trim() : cleanKey(String(raw));
      if (!v || isMasked(v)) continue;
      if (config.password && v === config.password) {
        result.ignored.push(k as SecretName);
        continue;
      }
      changes.push([k, v]);
      result.saved.push(k as SecretName);
    }
    if (!changes.length) return result;
    let next: Record<string, string>;
    try {
      next = { ...(await this.secrets()) };
    } catch {
      next = {};
    }
    for (const [k, v] of changes) {
      if (v === null) delete next[k];
      else next[k] = v;
    }
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key(), iv);
    const data = Buffer.concat([c.update(JSON.stringify(next), "utf8"), c.final()]);
    await db().putDoc("secrets", {
      iv: iv.toString("base64"),
      tag: c.getAuthTag().toString("base64"),
      data: data.toString("base64"),
    });
    return result;
  }
}

export const SECRETS_UNREADABLE = "Saved keys can't be read: the app's SECRET_KEY changed or is missing. Re-enter your keys in Settings.";

/** The saved keys cannot be decrypted with the current SECRET_KEY. */
export class SecretsUnreadable extends PlainError {
  constructor() {
    super(SECRETS_UNREADABLE, "secrets-unreadable");
  }
}

export type SecretStatus = { endings: Partial<Record<SecretName, string>>; problem?: string };
export type SaveSecretsResult = { saved: SecretName[]; ignored: SecretName[] };

/** A pasted key as the service expects it: no spaces, line breaks, quotes or header-style prefix. */
export function cleanKey(raw: string): string {
  const unquote = (x: string) => x.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
  let v = unquote(raw.replace(/[\u200B-\u200D\u2060\uFEFF]/g, ""));
  v = v.replace(/^(authorization\s*:\s*)?bearer\s+/i, "").replace(/^(x-api-key|api[-_ ]?key)\s*[:=]\s*/i, "");
  v = unquote(v);
  return v.replace(/\s+/g, "");
}

/** Only the dots or stars a page shows in place of a key, possibly followed by its last four. */
const isMasked = (v: string) => /[•●]/.test(v) || /^[*·.…]+[^*·.…]{0,4}$/.test(v);

/** The last four characters, shown so the owner can see which key is saved; nothing for short values. */
const keyEnding = (v: string) => (v.length >= 12 ? v.slice(-4) : "");

export const SECRET_NAMES = [
  "heygenKey",
  "anthropicKey",
  "newsApiKey",
  "googleClientId",
  "googleClientSecret",
  "youtubeRefreshToken",
  "priceApiKey",
  "pexelsKey",
  "pixabayKey",
  "smtpPassword",
] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

export const store = new Store();
