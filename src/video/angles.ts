import { PRESET_NAMES, type PresetName } from "./presets";

/** A small fixed pseudo-random sequence, so the same day and stories always give the same angles. */
function seeded(seedText: string) {
  let h = 2166136261;
  for (const ch of seedText) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

/** The camera-change rule (FR-25), checked separately so tests and the chooser agree. */
export function anglesFollowRule(seq: PresetName[]): boolean {
  if (seq.length < 3) return true;
  if (new Set(seq).size < 2) return false;
  let unchangedPair = false;
  let run = 1;
  for (let i = 1; i < seq.length; i++) {
    if (seq[i] === seq[i - 1]) {
      unchangedPair = true;
      run++;
      if (run > 3) return false;
    } else run = 1;
  }
  return unchangedPair;
}

/**
 * One camera setting per story: from three stories on, at least two settings are used, the camera
 * stays put between at least one pair of neighbouring stories, and no setting is used more than three
 * times in a row. Under three stories there is no rule and every story is wide. Deterministic from
 * the date and story order, so Retry gives the same result.
 */
export function chooseAngles(storyIds: string[], date: string, allowed: PresetName[] = PRESET_NAMES): PresetName[] {
  const n = storyIds.length;
  if (n < 3 || allowed.length < 2) return storyIds.map(() => (allowed.includes("wide") || !allowed.length ? "wide" : allowed[0]!));
  const rnd = seeded(`${date}|${storyIds.join("|")}`);
  const pick = (not?: PresetName) => {
    const options = allowed.filter((p) => p !== not);
    return options[Math.floor(rnd() * options.length)]!;
  };
  for (let attempt = 0; attempt < 100; attempt++) {
    const seq: PresetName[] = [pick()];
    let run = 1;
    for (let i = 1; i < n; i++) {
      const prev = seq[i - 1]!;
      const next = run >= 3 || rnd() < 0.55 ? pick(prev) : prev;
      run = next === prev ? run + 1 : 1;
      seq.push(next);
    }
    if (anglesFollowRule(seq)) return seq;
  }
  // Practically never reached: a fixed pattern that follows the rule.
  const pattern = (["wide", "wide", "medium", "close", "close", "wide", "medium", "medium"] as PresetName[]).map((p) => (allowed.includes(p) ? p : "wide"));
  return storyIds.map((_, i) => pattern[i % pattern.length]!);
}
