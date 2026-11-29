import type { Run, RunSummary } from "../types";
import type { Show } from "../show-types";

/**
 * Where the app keeps what it needs between runs: one record per run, and a few named documents
 * (settings, state, the encrypted keys). The entry chooses it: JSON files on Bun, D1 on Cloudflare.
 */
export interface Storage {
  getRun(id: string): Promise<Run | undefined>;
  putRun(run: Run, summary: RunSummary): Promise<void>;
  /** Every run's summary, in no particular order. */
  listRuns(): Promise<RunSummary[]>;
  /** Remove a run's record for good (the owner deleted the episode). */
  deleteRun(id: string): Promise<void>;
  getDoc(name: string): Promise<unknown>;
  putDoc(name: string, value: unknown): Promise<void>;
  /**
   * Take a run for `holder` until `untilMs`, unless someone else holds it past `nowMs`. Several
   * copies of the app can wake at once, and only one may work on a run at a time.
   */
  claim(id: string, holder: string, nowMs: number, untilMs: number): Promise<boolean>;
  release(id: string, holder: string): Promise<void>;
  /** Let go of every run's lease, whoever holds it; returns how many were held. */
  releaseAll(): Promise<number>;

  /** Shows, deleted ones included (they are marked, never erased, so history keeps their names). */
  listShows(): Promise<Show[]>;
  putShow(show: Show): Promise<void>;

  /** Pictures: the owner's background and the scene pictures, as bytes with their type. */
  putImage(image: StoredImage): Promise<void>;
  getImage(id: string): Promise<StoredImage | undefined>;
  deleteImage(id: string): Promise<void>;
  /** Remove every image of this kind made before the given time; returns how many went. */
  pruneImages(kind: ImageKind, beforeIso: string): Promise<number>;
}

export type ImageKind = "background" | "scene" | "footage";
export type StoredImage = { id: string; kind: ImageKind; mime: string; bytes: Uint8Array; createdAt: string };
