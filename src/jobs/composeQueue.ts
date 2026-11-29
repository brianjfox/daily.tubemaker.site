// Composing is heavy, so only COMPOSE_CONCURRENCY videos (default one) are composed at a time
// (NFR-21). A run that finds every place taken waits its turn, so two shows due together are
// composed one after the other.
import { config } from "../config";

const holders = new Set<string>();

/** Take a place for this run; undefined when every place is taken by other runs. */
export function tryStartComposing(runId: string): (() => void) | undefined {
  if (!holders.has(runId) && holders.size >= config.composeConcurrency) return undefined;
  holders.add(runId);
  return () => holders.delete(runId);
}

export const composingNow = () => [...holders];
