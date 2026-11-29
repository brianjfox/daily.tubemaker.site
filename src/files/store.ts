// Files on the server's disk, all under DATA_DIR/files: pictures by id, each episode's working and
// finished video files, and the reused sign-on and sign-off presenter clips.
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { config } from "../config";

const safe = (id: string) => id.replace(/[^\w.-]/g, "_");

export const files = {
  root: () => resolve(config.dataDir, "files"),
  imagePath: (id: string) => join(files.root(), "images", safe(id)),
  episodeDir: (runId: string) => join(files.root(), "episodes", safe(runId)),
  /** HeyGen's presenter clips as downloaded. */
  rawDir: (runId: string) => join(files.episodeDir(runId), "raw"),
  /** Each clip composed over the room, and the layers drawn for it. */
  workDir: (runId: string) => join(files.episodeDir(runId), "work"),
  finalPath: (runId: string) => join(files.episodeDir(runId), "final.mp4"),
  cacheDir: () => join(files.root(), "cache", "presenter"),
  ensure(dir: string) {
    mkdirSync(dir, { recursive: true });
    return dir;
  },
  /** Bytes used by a folder and everything in it (0 when it does not exist). */
  size(path: string): number {
    if (!existsSync(path)) return 0;
    const st = statSync(path);
    if (!st.isDirectory()) return st.size;
    let n = 0;
    for (const f of readdirSync(path)) n += files.size(join(path, f));
    return n;
  },
  remove(path: string) {
    rmSync(path, { recursive: true, force: true });
  },
  /** Remove an episode's files: its working clips, or everything (FR-65, FR-66). */
  removeEpisode(runId: string, what: "work" | "all") {
    if (what === "all") return files.remove(files.episodeDir(runId));
    files.remove(files.rawDir(runId));
    files.remove(files.workDir(runId));
  },
};
