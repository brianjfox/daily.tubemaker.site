// Disk space on the server (NFR-22): a warning above 80% used, and no new renders at 95%.
import { existsSync, mkdirSync, statfsSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "../config";

export const DISK_WARN = 0.8;
export const DISK_STOP = 0.95;

export type Disk = { total: number; free: number; used: number; usedShare: number; level: "ok" | "warn" | "stop" };

/** Test switch: a stand-in disk with this share used (undefined: the real disk). */
export const diskControl = { usedShare: undefined as number | undefined };

export function diskUsage(): Disk {
  let total = 80e9;
  let free = 40e9;
  if (diskControl.usedShare === undefined) {
    const dir = resolve(config.dataDir);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const s = statfsSync(dir);
    total = s.blocks * s.bsize;
    free = s.bavail * s.bsize;
  } else free = total * (1 - diskControl.usedShare);
  const used = total - free;
  const usedShare = total ? used / total : 0;
  return { total, free, used, usedShare, level: usedShare >= DISK_STOP ? "stop" : usedShare >= DISK_WARN ? "warn" : "ok" };
}

export const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;

/** Why a new render may not start now, or undefined. */
export function diskStopReason(): string | undefined {
  const d = diskUsage();
  if (d.level !== "stop") return undefined;
  return `The server's disk is ${Math.round(d.usedShare * 100)}% full (${gb(d.free)} free), so no new video is put together until space is freed. Lower the clean-up periods in Settings or delete old episodes, then press Retry.`;
}
