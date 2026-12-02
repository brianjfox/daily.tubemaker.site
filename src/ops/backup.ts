// Nightly backup (NFR-9): a consistent copy of the database (SQLite's own VACUUM INTO, safe while the
// app runs), packed small, plus the pictures, sent to a DigitalOcean Space (S3-compatible storage,
// through Bun's built-in client). The last 14 database copies are kept; pictures are sent once each.
// The key that unlocks saved credentials is never in a backup. A failure emails the owner.
import { S3Client } from "bun";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { clock, config, log } from "../config";
import { files } from "../files/store";
import { database } from "../storage/server";
import { store } from "../store";
import { notifyOwner } from "./notify";

export const KEEP_BACKUPS = 14;
const PREFIX = "daily-news-backups";

/** The little the backup needs from a storage space; Bun's S3 client, or a stand-in in tests. */
export type Space = {
  write(key: string, data: Uint8Array): Promise<void>;
  exists(key: string): Promise<boolean>;
  list(prefix: string): Promise<string[]>;
  delete(key: string): Promise<void>;
  read(key: string): Promise<Uint8Array>;
};

export const spaceSettings = () => ({
  bucket: process.env.SPACES_BUCKET || "",
  endpoint: process.env.SPACES_ENDPOINT || "",
  region: process.env.SPACES_REGION || "us-east-1",
  accessKeyId: process.env.SPACES_KEY || "",
  secretAccessKey: process.env.SPACES_SECRET || "",
});

export function spaceConfigured() {
  const s = spaceSettings();
  return Boolean(s.bucket && s.endpoint && s.accessKeyId && s.secretAccessKey);
}

/** Test switch: a stand-in space (undefined: the real one from the SPACES_ settings). */
export const backupControl = { space: undefined as Space | undefined };

export function space(): Space {
  if (backupControl.space) return backupControl.space;
  const c = new S3Client(spaceSettings());
  return {
    async write(key, data) {
      await c.write(key, data);
    },
    exists: (key) => c.exists(key),
    async list(prefix) {
      const keys: string[] = [];
      let token: string | undefined;
      for (;;) {
        const r = await c.list({ prefix, ...(token ? { continuationToken: token } : {}) });
        for (const o of r.contents ?? []) keys.push(o.key);
        if (!r.isTruncated || !r.nextContinuationToken) break;
        token = r.nextContinuationToken;
      }
      return keys;
    },
    delete: (key) => c.delete(key),
    async read(key) {
      return new Uint8Array(await c.file(key).arrayBuffer());
    },
  };
}

/** Backups in the space, newest first, by their time stamp. */
export async function listBackups(sp: Space = space()): Promise<string[]> {
  const keys = await sp.list(`${PREFIX}/db/`);
  return keys.filter((k) => k.endsWith(".sqlite.gz")).sort().reverse();
}

export async function runBackup(): Promise<{ ok: boolean; message: string; key?: string }> {
  const at = clock.now().toISOString();
  try {
    if (!backupControl.space && !spaceConfigured())
      throw new Error("No storage space is set up for backups. Set SPACES_BUCKET, SPACES_ENDPOINT, SPACES_KEY and SPACES_SECRET (see the README).");
    const sp = space();
    const tmp = resolve(config.dataDir, "backups", "tmp");
    mkdirSync(tmp, { recursive: true });
    const stamp = at.replace(/[:.]/g, "-");
    const copy = join(tmp, `app-${stamp}.sqlite`);
    rmSync(copy, { force: true });
    database().exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
    const packed = Bun.gzipSync(new Uint8Array(readFileSync(copy)));
    rmSync(copy, { force: true });
    const key = `${PREFIX}/db/${stamp}.sqlite.gz`;
    await sp.write(key, packed);
    // Pictures: each sent once (they never change once saved).
    const dir = join(files.root(), "images");
    let sent = 0;
    if (existsSync(dir))
      for (const f of readdirSync(dir)) {
        if (f.endsWith(".tmp")) continue;
        const k = `${PREFIX}/images/${f}`;
        if (await sp.exists(k)) continue;
        await sp.write(k, new Uint8Array(readFileSync(join(dir, f))));
        sent++;
      }
    const all = await listBackups(sp);
    for (const old of all.slice(KEEP_BACKUPS)) await sp.delete(old);
    const message = `Backed up the database (${(packed.byteLength / 1e6).toFixed(1)} MB packed) and ${sent} new picture${sent === 1 ? "" : "s"}; ${Math.min(all.length, KEEP_BACKUPS)} backups kept.`;
    await store.saveState({ lastBackup: { at, ok: true, message, key } });
    log.info(`backup: ${message}`);
    return { ok: true, message, key };
  } catch (e) {
    const message = `The backup failed: ${(e as Error)?.message ?? e}`;
    await store.saveState({ lastBackup: { at, ok: false, message } });
    log.info(message);
    await notifyOwner("the nightly backup failed", `${message}\nThe app keeps working; the next backup is tried tomorrow night, or press "Back up now" on the Server tab in Settings.`);
    return { ok: false, message };
  }
}
