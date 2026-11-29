// The server's SQLite database with the D1-style calls, in memory, with the app's migrations applied,
// so the tests run the app's real SQL.
import { Database } from "bun:sqlite";
import { d1Compat, migrate } from "../src/db/sqlite";
export { applyMigration, migrationFiles, MIGRATIONS_DIR } from "../src/db/sqlite";

export function sqliteD1(given?: Database) {
  const db = given ?? new Database(":memory:");
  if (!given) migrate(db);
  return d1Compat(db);
}
