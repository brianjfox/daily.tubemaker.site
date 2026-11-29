// The move from the old Cloudflare app (FR-62, FR-63, IR-14). It reads the old D1 database through
// Cloudflare's web interface with a read-only token, so the old app is never changed or switched
// off. Old ids are kept, so running it again updates instead of making copies. Saved keys are
// unlocked with the old app's SECRET_KEY (entered once, never shown or kept) and locked again with
// this server's key. Pictures are read in small slices and written as files.
import { Buffer } from "node:buffer";
import { createDecipheriv, createHash } from "node:crypto";
import { clock, config, log } from "../config";
import { PlainError } from "../retry";
import { storage, store } from "../store";
import type { Run, RunSummary } from "../types";
import { summarize } from "../types";

export type ImportSource = { accountId: string; databaseId: string; token: string };
export type ImportItem = "shows" | "episodes" | "settings and other records" | "pictures" | "saved keys";
export type ImportRow = { item: ImportItem; old: number; here: number; copied: number; updated: number; skipped: number };
export type ImportReport = { at: string; kind: "preview" | "run"; rows: ImportRow[]; unmatched: string[]; notes: string[] };

/** Where the import reads from (the old app's settings from the environment fill the form). */
export const importDefaults = () => ({
  accountId: process.env.CF_ACCOUNT_ID || "",
  databaseId: process.env.CF_D1_DATABASE_ID || "",
  tokenFromEnv: Boolean(process.env.CF_API_TOKEN),
});

/** One read-only query against the old database through Cloudflare's D1 web interface. */
export async function d1Query<T = Record<string, unknown>>(src: ImportSource, sql: string, params: unknown[] = []): Promise<T[]> {
  if (!/^\s*select\b/i.test(sql)) throw new Error("only reading is allowed");
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(src.accountId)}/d1/database/${encodeURIComponent(src.databaseId)}/query`;
  let res: Response | undefined;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      res = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${src.token}`, "content-type": "application/json" }, body: JSON.stringify({ sql, params }), signal: AbortSignal.timeout(60_000) });
      if (res.status < 500 && res.status !== 429) break;
    } catch {
      res = undefined;
    }
    await new Promise((r) => setTimeout(r, 300 * attempt));
  }
  if (!res) throw new PlainError("Cloudflare did not answer. Check the server's internet connection and try again.");
  const body = (await res.json().catch(() => ({}))) as any;
  if (res.status === 401 || res.status === 403)
    throw new PlainError("Cloudflare refused the token. Make a token with the \"D1 Read\" permission for this account, and check the account id.", "auth");
  if (!res.ok || body?.success === false) {
    const why = (body?.errors ?? []).map((e: any) => e?.message).filter(Boolean).join("; ");
    throw new PlainError(`Cloudflare could not read the old database (${res.status}${why ? `: ${why}` : ""}). Check the account id and database id.`);
  }
  const first = Array.isArray(body?.result) ? body.result[0] : body?.result;
  return (first?.results ?? []) as T[];
}

const count = async (src: ImportSource, table: string) => Number((await d1Query<{ n: number }>(src, `SELECT COUNT(*) AS n FROM ${table}`))[0]?.n ?? 0);
const keyOf = (secret: string) => createHash("sha256").update(secret).digest();

type Box = { iv: string; tag: string; data: string };
function unlock(box: Box, secret: string): Record<string, string> | undefined {
  try {
    const d = createDecipheriv("aes-256-gcm", keyOf(secret), Buffer.from(box.iv, "base64"));
    d.setAuthTag(Buffer.from(box.tag, "base64"));
    const parsed = JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, "base64")), d.final()]).toString("utf8"));
    return parsed && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Docs that belong to this server alone and are never copied over. */
const LOCAL_DOCS = new Set(["secrets", "state", "presenterCache", "priceCache", "importLog"]);
/** Parts of the old app's state worth keeping. */
const STATE_KEYS = ["deletedEpisodes", "lastRunShow"] as const;

/** Counts old against here, or the import itself. Nothing in the old app is changed either way. */
export async function importFromOldApp(src: ImportSource, opts: { write: boolean; oldSecretKey?: string }): Promise<ImportReport> {
  if (!src.accountId || !src.databaseId || !src.token) throw new PlainError("Enter the Cloudflare account id, the old app's database id and a read-only token.");
  const db = storage();
  const notes: string[] = [];
  const rows: ImportRow[] = [];
  const row = (item: ImportItem, old: number, here: number): ImportRow => {
    const r = { item, old, here, copied: 0, updated: 0, skipped: 0 };
    rows.push(r);
    return r;
  };

  // Shows.
  const oldShows = await d1Query<{ id: string; name: string; data: string; created_at: string; deleted_at: string | null; template?: string | null }>(src, "SELECT * FROM shows ORDER BY created_at, id");
  const hereShows = await db.listShows();
  const rs = row("shows", oldShows.length, hereShows.length);
  for (const s of oldShows) {
    const exists = hereShows.some((h) => h.id === s.id);
    if (opts.write) await db.putShow({ ...JSON.parse(s.data), id: s.id, name: s.name, createdAt: s.created_at, ...(s.deleted_at ? { deletedAt: s.deleted_at } : {}), template: s.template ?? JSON.parse(s.data).template ?? "" });
    exists ? rs.updated++ : rs.copied++;
  }

  // Episodes, a page at a time. An episode made by this server is never replaced.
  const totalRuns = await count(src, "runs");
  const hereRuns = await db.listRuns();
  const re = row("episodes", totalRuns, hereRuns.length);
  const oldIds: string[] = [];
  for (let offset = 0; offset < totalRuns; offset += 50) {
    const page = await d1Query<{ id: string; data: string }>(src, "SELECT id, data FROM runs ORDER BY id LIMIT 50 OFFSET ?", [offset]);
    for (const r of page) {
      oldIds.push(r.id);
      const local = await db.getRun(r.id);
      if (local && !local.importedAt) {
        re.skipped++;
        continue;
      }
      const run: Run = { ...(JSON.parse(r.data) as Run), importedAt: clock.now().toISOString() };
      if (opts.write) await db.putRun(run, summarize(run));
      local ? re.updated++ : re.copied++;
    }
  }

  // Settings, prompt versions, previews and the useful part of the old state.
  const docs = await d1Query<{ name: string; value: string }>(src, "SELECT name, value FROM docs ORDER BY name");
  const rd = row("settings and other records", docs.filter((d) => !LOCAL_DOCS.has(d.name)).length, 0);
  for (const d of docs) {
    if (d.name === "state") {
      const old = JSON.parse(d.value) ?? {};
      const keep = Object.fromEntries(STATE_KEYS.filter((k) => old[k] !== undefined).map((k) => [k, old[k]]));
      if (opts.write && Object.keys(keep).length) await store.saveState(keep);
      continue;
    }
    if (LOCAL_DOCS.has(d.name)) continue;
    const exists = (await db.getDoc(d.name)) !== undefined;
    if (opts.write) await db.putDoc(d.name, JSON.parse(d.value));
    exists ? rd.updated++ : rd.copied++;
  }
  rd.here = (await Promise.all(docs.filter((d) => !LOCAL_DOCS.has(d.name)).map((d) => db.getDoc(d.name)))).filter((v) => v !== undefined).length;

  // Saved keys.
  const box = docs.find((d) => d.name === "secrets");
  const rk = row("saved keys", box ? 1 : 0, 0);
  if (box) {
    const sealed = JSON.parse(box.value) as Box;
    const keys = (opts.oldSecretKey && unlock(sealed, opts.oldSecretKey.trim())) || (config.secretKey ? unlock(sealed, config.secretKey) : undefined);
    if (!keys) {
      rk.skipped = 1;
      notes.push(
        opts.oldSecretKey
          ? "The saved keys could not be unlocked with the old app's secret key you entered. Check it and import again, or re-enter your keys once in Settings."
          : "Saved keys were not moved: enter the old app's secret key (its SECRET_KEY) and import again, or re-enter your keys once in Settings.",
      );
    } else if (opts.write) {
      await store.saveSecrets(Object.fromEntries(Object.entries(keys).filter(([, v]) => typeof v === "string" && v)));
      rk.copied = 1;
      rk.here = 1;
    } else rk.copied = 1;
  }

  // Pictures: rows first, then each picture's pieces, one slice per request.
  const images = await d1Query<{ id: string; kind: string; mime: string; size: number; pieces: number; created_at: string }>(src, "SELECT id, kind, mime, size, pieces, created_at FROM images ORDER BY created_at");
  const ri = row("pictures", images.length, 0);
  for (const img of images) {
    const have = await db.getImage(img.id);
    if (have && have.bytes.byteLength === img.size) {
      ri.skipped++;
      continue;
    }
    if (!opts.write) {
      ri.copied++;
      continue;
    }
    const bytes = new Uint8Array(img.size);
    let at = 0;
    for (let i = 0; i < img.pieces; i++) {
      const piece = await d1Query<{ data: string }>(src, "SELECT data FROM image_chunks WHERE image_id = ? AND idx = ?", [img.id, i]);
      if (!piece[0]) break;
      const part = Buffer.from(piece[0].data, "base64");
      bytes.set(part.subarray(0, Math.max(0, img.size - at)), at);
      at += part.byteLength;
    }
    if (at < img.size) {
      notes.push(`Picture ${img.id} was incomplete in the old app and was not copied.`);
      ri.skipped++;
      continue;
    }
    await db.putImage({ id: img.id, kind: img.kind as any, mime: img.mime, bytes, createdAt: img.created_at });
    have ? ri.updated++ : ri.copied++;
  }
  let picsHere = 0;
  for (const img of images) if (await db.getImage(img.id)) picsHere++;
  ri.here = picsHere;

  // After the copy, counts here, and anything from the old app that is still not here.
  const after = await db.listRuns();
  re.here = after.length;
  rs.here = (await db.listShows()).length;
  const unmatched = opts.write ? oldIds.filter((id) => !after.some((r: RunSummary) => r.id === id)) : [];
  const posted = after.filter((r) => r.youtube).length;
  if (opts.write) notes.push(`${posted} posted episode${posted === 1 ? "" : "s"} here, so the days the old app already posted are not posted again.`);
  const report: ImportReport = { at: clock.now().toISOString(), kind: opts.write ? "run" : "preview", rows, unmatched, notes };
  if (opts.write) {
    const logList = ((await db.getDoc("importLog")) as ImportReport[] | undefined) ?? [];
    await db.putDoc("importLog", [report, ...logList].slice(0, 20));
    log.info(`import from the old app: ${rows.map((r) => `${r.item} ${r.copied} new, ${r.updated} updated`).join("; ")}`);
  }
  return report;
}

export async function importLog(): Promise<ImportReport[]> {
  return ((await storage().getDoc("importLog")) as ImportReport[] | undefined) ?? [];
}
