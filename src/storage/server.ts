// Where the server version keeps its data: the SQLite database for records and the disk
// for picture bytes.
import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { sqlCalls, databasePath, openDatabase } from "../db/sqlite";
import { files } from "../files/store";
import { sqlStorage } from "./sql";
import type { Storage } from "./types";

export type ServerStorage = Storage & { sqlite: Database };

let current: Database | undefined;
/** The open database, for backups, the import and the price cache. */
export function database(): Database {
  if (!current) throw new Error("the database is not open yet");
  return current;
}

/** Open the database under the data folder (or use the one given, for tests) and store pictures as files. */
export function serverStorage(dataDir: string, given?: Database): ServerStorage {
  const sqlite = given ?? openDatabase(databasePath(dataDir));
  current = sqlite;
  const db = sqlCalls(sqlite);
  const base = sqlStorage(db);
  return {
    ...base,
    sqlite,
    async putImage(img) {
      const path = files.imagePath(img.id);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(`${path}.tmp`, img.bytes);
      // The file is in place before the row that makes it visible.
      renameSync(`${path}.tmp`, path);
      sqlite
        .query("INSERT INTO images (id, kind, mime, size, pieces, created_at) VALUES (?, ?, ?, ?, 0, ?) ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, mime = excluded.mime, size = excluded.size, pieces = 0, created_at = excluded.created_at")
        .run(img.id, img.kind, img.mime, img.bytes.byteLength, img.createdAt);
    },
    async getImage(id) {
      const row = sqlite.query("SELECT kind, mime, created_at FROM images WHERE id = ?").get(id) as { kind: any; mime: string; created_at: string } | null;
      const path = files.imagePath(id);
      if (!row || !existsSync(path)) return undefined;
      return { id, kind: row.kind, mime: row.mime, bytes: new Uint8Array(readFileSync(path)), createdAt: row.created_at };
    },
    async deleteImage(id) {
      sqlite.query("DELETE FROM images WHERE id = ?").run(id);
      sqlite.query("DELETE FROM image_chunks WHERE image_id = ?").run(id);
      rmSync(files.imagePath(id), { force: true });
    },
    async pruneImages(kind, beforeIso) {
      const rows = sqlite.query("SELECT id FROM images WHERE kind = ? AND created_at < ?").all(kind, beforeIso) as { id: string }[];
      for (const r of rows) await this.deleteImage(r.id);
      return rows.length;
    },
  };
}
