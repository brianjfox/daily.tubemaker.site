import type { Run, RunSummary } from "../types";
import { Buffer } from "node:buffer";
import type { Storage } from "./types";
import type { Show } from "../show-types";

/** Raw bytes per stored piece: as base64 text this is 1 MB, inside D1's 2 MB row limit. */
export const IMAGE_PIECE = 768 * 1024;

// The part of Cloudflare's D1 binding this module uses, so the app needs no Cloudflare package.
export type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  first<Row>(): Promise<Row | null>;
  all<Row>(): Promise<{ results: Row[] }>;
  run(): Promise<{ meta: { changes: number } }>;
};
export type D1Database = { prepare(sql: string): D1Statement };

/**
 * Cloudflare D1, for the worker entry. Tables come from migrations/0001_init.sql: runs (one row
 * per run, with a small summary beside the full record and who is working on it) and docs
 * (settings, state and the encrypted keys, one row each).
 */
export function d1Storage(db: D1Database): Storage {
  return {
    async getRun(id) {
      const row = await db.prepare("SELECT data FROM runs WHERE id = ?").bind(id).first<{ data: string }>();
      return row ? (JSON.parse(row.data) as Run) : undefined;
    },
    async putRun(run, summary) {
      await db
        .prepare(
          "INSERT INTO runs (id, date, summary, data) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET date = excluded.date, summary = excluded.summary, data = excluded.data",
        )
        .bind(run.id, run.date, JSON.stringify(summary), JSON.stringify(run))
        .run();
    },
    async listRuns() {
      const { results } = await db.prepare("SELECT summary FROM runs").all<{ summary: string }>();
      return results.map((r) => JSON.parse(r.summary) as RunSummary);
    },
    async deleteRun(id) {
      await db.prepare("DELETE FROM runs WHERE id = ?").bind(id).run();
    },
    async getDoc(name) {
      const row = await db.prepare("SELECT value FROM docs WHERE name = ?").bind(name).first<{ value: string }>();
      return row ? JSON.parse(row.value) : undefined;
    },
    async putDoc(name, value) {
      await db
        .prepare("INSERT INTO docs (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value")
        .bind(name, JSON.stringify(value))
        .run();
    },
    async claim(id, holder, nowMs, untilMs) {
      const r = await db
        .prepare(
          "UPDATE runs SET lease_holder = ?, lease_until = ? WHERE id = ? AND (lease_holder IS NULL OR lease_holder = ? OR lease_until <= ?)",
        )
        .bind(holder, untilMs, id, holder, nowMs)
        .run();
      return r.meta.changes === 1;
    },
    async release(id, holder) {
      await db.prepare("UPDATE runs SET lease_holder = NULL, lease_until = NULL WHERE id = ? AND lease_holder = ?").bind(id, holder).run();
    },
    async releaseAll() {
      const r = await db.prepare("UPDATE runs SET lease_holder = NULL, lease_until = NULL WHERE lease_holder IS NOT NULL").run();
      return r.meta.changes ?? 0;
    },
    async listShows() {
      // The template has its own column (migrations/0004_show_template.sql); it wins over the copy in data.
      const { results } = await db.prepare("SELECT data, template FROM shows ORDER BY created_at, id").all<{ data: string; template: string | null }>();
      return results.map((r) => ({ ...(JSON.parse(r.data) as Show), template: r.template ?? "" }));
    },
    async putShow(show) {
      await db
        .prepare(
          "INSERT INTO shows (id, name, data, created_at, deleted_at, template) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, data = excluded.data, deleted_at = excluded.deleted_at, template = excluded.template",
        )
        .bind(show.id, show.name, JSON.stringify(show), show.createdAt, show.deletedAt ?? null, show.template ?? "")
        .run();
    },
    async putImage(img) {
      await this.deleteImage(img.id);
      const pieces = Math.max(1, Math.ceil(img.bytes.byteLength / IMAGE_PIECE));
      for (let i = 0; i < pieces; i++) {
        const part = img.bytes.subarray(i * IMAGE_PIECE, (i + 1) * IMAGE_PIECE);
        await db.prepare("INSERT INTO image_chunks (image_id, idx, data) VALUES (?, ?, ?)").bind(img.id, i, Buffer.from(part).toString("base64")).run();
      }
      // The row that makes the image visible goes in last, so a half-saved image is never read.
      await db
        .prepare("INSERT INTO images (id, kind, mime, size, pieces, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(img.id, img.kind, img.mime, img.bytes.byteLength, pieces, img.createdAt)
        .run();
    },
    async getImage(id) {
      const row = await db.prepare("SELECT kind, mime, size, pieces, created_at FROM images WHERE id = ?").bind(id).first<{ kind: string; mime: string; size: number; pieces: number; created_at: string }>();
      if (!row) return undefined;
      const { results } = await db.prepare("SELECT idx, data FROM image_chunks WHERE image_id = ? ORDER BY idx").bind(id).all<{ idx: number; data: string }>();
      if (results.length !== row.pieces) return undefined;
      const bytes = new Uint8Array(row.size);
      let at = 0;
      for (const r of results) {
        const part = Buffer.from(r.data, "base64");
        bytes.set(part, at);
        at += part.byteLength;
      }
      return { id, kind: row.kind as any, mime: row.mime, bytes, createdAt: row.created_at };
    },
    async deleteImage(id) {
      await db.prepare("DELETE FROM images WHERE id = ?").bind(id).run();
      await db.prepare("DELETE FROM image_chunks WHERE image_id = ?").bind(id).run();
    },
    async pruneImages(kind, beforeIso) {
      const { results } = await db.prepare("SELECT id FROM images WHERE kind = ? AND created_at < ?").bind(kind, beforeIso).all<{ id: string }>();
      for (const r of results) await this.deleteImage(r.id);
      return results.length;
    },
  };
}
