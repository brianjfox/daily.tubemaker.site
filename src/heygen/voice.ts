// How a show's presenter speaks: the show's own pronunciations (a word and how to say it) and its
// voice settings for HeyGen (speed, volume, accent and the voice engine's own controls).
//
// HeyGen keeps one pronunciation glossary for a whole workspace, so it cannot differ by show. A show's
// pronunciations are therefore applied here: in the words sent to HeyGen, each term is replaced by
// its respelling. Only what the voice is given changes; the script the app keeps, shows and posts
// with the video keeps the original spelling.
import type { Pronunciation, VoiceSettings } from "../show-types";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The words to send to the voice: every term replaced by how it is said. A term matches whatever its
 * letters' case, only as a whole word (a rule for "AI" leaves "maintain" alone), and longer terms are
 * tried first, so "OpenAI" wins over "AI". One pass, so a respelling is never respelled again.
 */
export function sayAs(text: string, list: Pronunciation[] | undefined): string {
  const rules = (list ?? []).filter((p) => p.term.trim() && p.say.trim());
  if (!rules.length || !text) return text;
  const by = new Map(rules.map((p) => [p.term.trim().toLowerCase(), p.say.trim()]));
  const terms = [...by.keys()].sort((a, b) => b.length - a.length).map(esc);
  // A word edge on each side: not next to a letter or digit (apostrophes and hyphens end a word).
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${terms.join("|")})(?![\\p{L}\\p{N}])`, "giu");
  return text.replace(re, (m) => by.get(m.toLowerCase()) ?? m);
}

export const VOICE_ENGINE_LABEL: Record<Exclude<VoiceSettings["engine"], "">, string> = {
  heygen_voice: "HeyGen Voice",
  elevenlabs: "ElevenLabs",
  fish: "Fish",
  cartesia: "Cartesia",
  mockingbird: "Mockingbird",
  starfish: "Starfish",
};

/** A show's voice settings left as they come: nothing is sent to HeyGen about the voice then, as before. */
export function voiceIsDefault(v: VoiceSettings | undefined): boolean {
  return !v || (v.speed === 1 && v.volume === 1 && !v.locale && !v.engine);
}

/**
 * HeyGen's voice_settings for a show (POST /v3/videos), or undefined when the show changes nothing.
 * The engine's own controls go only with the engine they belong to: expressiveness with HeyGen
 * Voice, stability with ElevenLabs and Fish.
 */
export function heygenVoiceSettings(v: VoiceSettings | undefined): Record<string, unknown> | undefined {
  if (!v || voiceIsDefault(v)) return undefined;
  const out: Record<string, unknown> = {};
  if (v.speed !== 1) out.speed = v.speed;
  if (v.volume !== 1) out.volume = v.volume;
  if (v.locale) out.locale = v.locale;
  if (v.engine) {
    const e: Record<string, unknown> = { engine_type: v.engine };
    if (v.model) e.model = v.model;
    if (v.engine === "heygen_voice" && v.expressiveness !== null) e.expressiveness = v.expressiveness;
    if ((v.engine === "elevenlabs" || v.engine === "fish") && v.stability !== null) e.stability = v.stability;
    out.engine_settings = e;
  }
  return out;
}

/** The voice settings in words, for the episode's record: "speed 1.1, HeyGen Voice (expressiveness 0.7)". */
export function voiceText(v: VoiceSettings | undefined): string {
  if (!v || voiceIsDefault(v)) return "As the voice comes";
  const s = heygenVoiceSettings(v)!;
  const e = s.engine_settings as Record<string, unknown> | undefined;
  const extra = e ? Object.entries(e).filter(([k]) => k !== "engine_type").map(([k, x]) => `${k} ${x}`) : [];
  return [
    s.speed !== undefined ? `speed ${s.speed}` : "",
    s.volume !== undefined ? `volume ${s.volume}` : "",
    s.locale ? `accent ${s.locale}` : "",
    v.engine ? `${VOICE_ENGINE_LABEL[v.engine]}${extra.length ? ` (${extra.join(", ")})` : ""}` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * What of the delivery belongs in a saved clip's reuse key: "" while a show changes nothing (so clips
 * saved before these settings existed are still reused), otherwise the settings, the pronunciations
 * and whether the workspace glossary is used, so a change makes the sign-on and sign-off again.
 */
export function deliveryKey(sh: { voice?: VoiceSettings; pronunciations?: Pronunciation[]; heygenGlossary?: boolean }): string {
  const v = heygenVoiceSettings(sh.voice);
  const p = (sh.pronunciations ?? []).map((x) => [x.term.toLowerCase(), x.say]);
  if (!v && !p.length && !sh.heygenGlossary) return "";
  return JSON.stringify([v ?? null, p, Boolean(sh.heygenGlossary)]);
}

/** Words a minute at the show's voice speed: a faster voice fits more words into the same minutes. */
export const paceOf = (wordsPerMinute: number, sh: { voice?: VoiceSettings } | undefined) => Math.round(wordsPerMinute * (sh?.voice?.speed ?? 1));
