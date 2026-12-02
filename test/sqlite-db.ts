// The server's SQLite database in memory, with the app's migrations applied,
// so the tests run the app's real SQL.
import { Database } from "bun:sqlite";
import { sqlCalls, migrate } from "../src/db/sqlite";
export { applyMigration, migrationFiles, MIGRATIONS_DIR } from "../src/db/sqlite";

export function memoryDb(given?: Database) {
  const db = given ?? new Database(":memory:");
  if (!given) migrate(db);
  return sqlCalls(db);
}
