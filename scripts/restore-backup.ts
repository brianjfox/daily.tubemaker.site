// Brings back a backup from the storage space (docs/RESTORE.md). Stop the app first.
//   bun run restore-backup            lists the backups, newest first
//   bun run restore-backup latest     restores the newest
//   bun run restore-backup <name>     restores that one
// Inside Docker: docker compose --env-file /etc/dailynews/app.env -f deploy/compose.yaml run --rm app bun run restore-backup latest
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { listBackups, space, spaceConfigured } from "../src/ops/backup";

if (!spaceConfigured()) {
  console.error("Set SPACES_BUCKET, SPACES_ENDPOINT, SPACES_KEY and SPACES_SECRET first (the same values the server uses).");
  process.exit(1);
}
const dataDir = resolve(process.env.DATA_DIR || "./data");
const sp = space();
const all = await listBackups(sp);
const want = process.argv[2];
if (!want) {
  console.log(all.length ? all.map((k) => k.split("/").pop()).join("\n") : "No backups found in the space.");
  process.exit(0);
}
const key = want === "latest" ? all[0] : all.find((k) => k.endsWith(want) || k.split("/").pop() === want);
if (!key) {
  console.error(`No backup called "${want}". Run without a name to list them.`);
  process.exit(1);
}
const dbDir = join(dataDir, "db");
mkdirSync(dbDir, { recursive: true });
const target = join(dbDir, "app.sqlite");
if (existsSync(target)) {
  const keep = `${target}.before-restore-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  renameSync(target, keep);
  console.log(`The current database was kept as ${keep}`);
}
for (const extra of ["-wal", "-shm"]) rmSync(`${target}${extra}`, { force: true });
writeFileSync(target, Bun.gunzipSync((await sp.read(key)) as Uint8Array<ArrayBuffer>));
console.log(`Database restored from ${key.split("/").pop()}`);
const images = (await sp.list("daily-news-backups/images/")).filter((k) => !k.endsWith("/"));
const imgDir = join(dataDir, "files", "images");
mkdirSync(imgDir, { recursive: true });
let n = 0;
for (const k of images) {
  const path = join(imgDir, k.split("/").pop()!);
  if (existsSync(path)) continue;
  writeFileSync(path, await sp.read(k));
  n++;
}
console.log(`${n} pictures restored. Start the app again; if the saved keys cannot be read, set SECRET_KEY to your kept copy or re-enter the keys in Settings.`);
