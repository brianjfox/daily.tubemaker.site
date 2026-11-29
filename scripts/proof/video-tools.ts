// Proof on a real machine: downloads the video tools into a scratch data folder (checksum checked),
// then runs the one-second self-test with them. Run: bun run proof:video-tools
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "video-tools-proof-"));
process.env.MEDIA = "real";
process.env.QUIET_LOGS = "1";
const { useStorage } = await import("../../src/store");
const { serverStorage } = await import("../../src/storage/server");
useStorage(serverStorage(process.env.DATA_DIR));
const { downloadVideoTools } = await import("../../src/ops/video-tools");
const r = downloadVideoTools();
if (r.problem) {
  console.log(r.problem);
  process.exit(1);
}
await r.job!.done;
console.log(r.job!.output);
process.exit(r.job!.status === "ok" ? 0 : 1);
