// The app's database on the server: one SQLite file (Bun's built-in bun:sqlite) under DATA_DIR/db.
// A thin adapter gives the rest of the app the same prepare / bind / first / all / run calls it
// used on Cloudflare D1, so the storage code and its SQL stay the same.
import { Database } from "bun:sqlite";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { D1Database, D1Statement } from "../storage/d1";

export const MIGRATIONS_DIR = join(import.meta.dir, "..", "..", "migrations");
export const migrationFiles = () => readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
export const applyMigration = (db: Database, file: string) => db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));

/**
 * Apply each numbered migration once, in order, recording it in _migrations. A database that
 * already has the tables of the first migrations but no record of them (made before this table
 * existed) is recognised and its record filled in.
 */
export function migrate(db: Database) {
  db.exec("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  const done = new Set((db.query("SELECT name FROM _migrations").all() as { name: string }[]).map((r) => r.name));
  for (const f of migrationFiles()) {
    if (done.has(f)) continue;
    db.transaction(() => {
      applyMigration(db, f);
      db.query("INSERT INTO _migrations (name, applied_at) VALUES (?, ?)").run(f, new Date().toISOString());
    })();
  }
}

/** Open (or create) the database file in WAL mode with every migration applied. ":memory:" for tests. */
export function openDatabase(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA synchronous = NORMAL");
  migrate(db);
  return db;
}

/** The D1-style calls over a SQLite database. */
export function d1Compat(db: Database): D1Database & { queries: number; sqlite: Database } {
  const binding = {
    queries: 0,
    sqlite: db,
    prepare(sql: string): D1Statement {
      const make = (values: unknown[]): D1Statement => ({
        bind: (...v: unknown[]) => make(v),
        first: async <Row,>() => {
          binding.queries++;
          return (db.query(sql).get(...(values as any[])) as Row) ?? null;
        },
        all: async <Row,>() => {
          binding.queries++;
          return { results: db.query(sql).all(...(values as any[])) as Row[] };
        },
        run: async () => {
          binding.queries++;
          const r = db.query(sql).run(...(values as any[]));
          return { meta: { changes: r.changes } };
        },
      });
      return make([]);
    },
  };
  return binding;
}

/** The path of the database file under a data folder. */
export const databasePath = (dataDir: string) => join(dataDir, "db", "app.sqlite");
