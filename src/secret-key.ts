// The key that unlocks saved credentials (NFR-5). It comes from SECRET_KEY, or from the file named by
// SECRET_KEY_FILE; with neither, the server makes one on first start and keeps it in
// DATA_DIR/keys/secret.key (readable by the app's user only). Backups never include it: keep one
// copy in a password manager with `bun run export-secret-key`.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";

export const keyFilePath = (dataDir: string) => process.env.SECRET_KEY_FILE || resolve(dataDir, "keys", "secret.key");

/** Where the key came from, after making sure process.env.SECRET_KEY holds it. */
export function ensureSecretKey(dataDir: string, create = true): "environment" | "file" | "created" | "missing" {
  if (process.env.SECRET_KEY) return "environment";
  const path = keyFilePath(dataDir);
  if (existsSync(path)) {
    const key = readFileSync(path, "utf8").trim();
    if (key) {
      process.env.SECRET_KEY = key;
      return "file";
    }
  }
  if (!create) return "missing";
  mkdirSync(join(path, ".."), { recursive: true });
  const key = randomBytes(32).toString("base64url");
  writeFileSync(path, `${key}\n`, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {}
  process.env.SECRET_KEY = key;
  return "created";
}
