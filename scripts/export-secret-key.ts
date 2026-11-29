// Prints the key that unlocks the saved credentials, so the owner can keep one copy in a password
// manager (backups never include it). Run on the server: `bun run export-secret-key`, or inside
// Docker: `docker compose -f deploy/compose.yaml exec app bun run export-secret-key`.
import { resolve } from "node:path";
import { ensureSecretKey, keyFilePath } from "../src/secret-key";

const dataDir = resolve(process.env.DATA_DIR || "./data");
const source = ensureSecretKey(dataDir, false);
if (source === "missing") {
  console.error(`No key found: SECRET_KEY is not set and ${keyFilePath(dataDir)} does not exist. Start the app once first.`);
  process.exit(1);
}
console.log("The key that unlocks your saved credentials (keep it in a password manager; never share it):");
console.log("");
console.log(process.env.SECRET_KEY);
console.log("");
console.log(`(from ${source === "environment" ? "the SECRET_KEY setting" : keyFilePath(dataDir)})`);
