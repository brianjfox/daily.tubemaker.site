// A show's pronunciations and voice settings: how words are respelled for the voice, what HeyGen is
// sent, how the script's length follows the voice's speed, when saved clips are made again, and the
// Presenter section's form.
import { describe, expect, test } from "bun:test";
import { deliveryKey, heygenVoiceSettings, paceOf, sayAs, voiceText } from "../src/heygen/voice";
import { clipHash } from "../src/heygen/presenter";
import { clipRequest, studioRequest } from "../src/services/real";
import { ShowFieldsSchema, type Show } from "../src/show-types";
import { fakeControl, fresh, runNowAndWait } from "./helpers";

type App = Awaited<ReturnType<typeof fresh>>["app"];
const post = async (app: App, cookie: string, path: string, fields: Record<string, string>) => {
  const res = await app.request(path, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
  return { status: res.status, location: decodeURIComponent(res.headers.get("location") ?? ""), text: await res.text() };
};
const baseForm = (show: Show) => ({
  name: show.name,
  prompt: show.prompt,
  privacy: show.privacy,
  runTime: "",
  enabled: "1",
  charts: "1",
  ...Object.fromEntries(show.sources.flatMap((x, i) => [[`src_name_${i}`, x.name], [`src_url_${i}`, x.url], [`src_on_${i}`, "1"]])),
});
const voice = (over: Record<string, unknown> = {}) => ShowFieldsSchema.parse({ name: "X", prompt: "Y", voice: over }).voice;

describe("pronunciations", () => {
  const list = [
    { term: "Nvidia", say: "en-VID-ee-uh" },
    { term: "AI", say: "A.I." },
    { term: "OpenAI", say: "open A.I." },
    { term: "C++", say: "C plus plus" },
  ];
  test("each word is replaced by how it is said: whatever its capitals, whole words only, longer words first, once", () => {
    expect(sayAs("Nvidia and NVIDIA's chips. nvidia!", list)).toBe("en-VID-ee-uh and en-VID-ee-uh's chips. en-VID-ee-uh!");
    expect(sayAs("OpenAI maintains AI tools; AI-first, said Kai.", list)).toBe("open A.I. maintains A.I. tools; A.I.-first, said Kai.");
    expect(sayAs("Written in C++ and C.", list)).toBe("Written in C plus plus and C.");
    // A respelling is not respelled again, and nothing else changes.
    expect(sayAs("AI", [{ term: "AI", say: "the AI thing" }])).toBe("the AI thing");
    expect(sayAs("No such words here.", list)).toBe("No such words here.");
    expect(sayAs("Nvidia", [])).toBe("Nvidia");
    expect(sayAs("Nvidia", undefined)).toBe("Nvidia");
    expect(sayAs("Zoë met José", [{ term: "José", say: "ho-ZAY" }])).toBe("Zoë met ho-ZAY");
  });
  test("a show starts with none, a word can be listed once, and each line needs both halves", () => {
    const f = ShowFieldsSchema.parse({ name: "X", prompt: "Y" });
    expect(f.pronunciations).toEqual([]);
    expect(f.heygenGlossary).toBe(false);
    expect(ShowFieldsSchema.safeParse({ name: "X", prompt: "Y", pronunciations: [{ term: "Nvidia", say: "" }] }).success).toBe(false);
  });
});

describe("voice settings", () => {
  test("left as they come, nothing is sent; changed, only what changed is, with each engine's own controls", () => {
    expect(voice()).toEqual({ speed: 1, volume: 1, locale: "", engine: "", model: "", expressiveness: null, stability: null });
    expect(heygenVoiceSettings(voice())).toBeUndefined();
    expect(heygenVoiceSettings(undefined)).toBeUndefined();
    expect(heygenVoiceSettings(voice({ speed: "1.1" }))).toEqual({ speed: 1.1 });
    expect(heygenVoiceSettings(voice({ volume: 0.8, locale: "en-GB" }))).toEqual({ volume: 0.8, locale: "en-GB" });
    expect(heygenVoiceSettings(voice({ engine: "heygen_voice", model: "heygen-voice-1", expressiveness: "0.7", stability: 0.4 }))).toEqual({
      engine_settings: { engine_type: "heygen_voice", model: "heygen-voice-1", expressiveness: 0.7 },
    });
    expect(heygenVoiceSettings(voice({ engine: "elevenlabs", expressiveness: 0.7, stability: 0.4 }))).toEqual({ engine_settings: { engine_type: "elevenlabs", stability: 0.4 } });
    // Without an engine, the engine's controls are not sent: HeyGen would not know what they belong to.
    expect(heygenVoiceSettings(voice({ expressiveness: 0.7 }))).toBeUndefined();
    expect(voiceText(voice())).toBe("As the voice comes");
    expect(voiceText(voice({ speed: 1.1, engine: "heygen_voice", expressiveness: 0.7 }))).toBe("speed 1.1, HeyGen Voice (expressiveness 0.7)");
    for (const bad of [{ speed: 2 }, { speed: 0.4 }, { volume: 1.5 }, { locale: "english please" }, { engine: "siri" }, { expressiveness: 3 }])
      expect(ShowFieldsSchema.safeParse({ name: "X", prompt: "Y", voice: bad }).success).toBe(false);
  });

  test("HeyGen's requests carry them: at the top of a presenter clip, in each scene of a studio video; unchanged shows send what they always did", () => {
    const base = { avatarId: "a", voiceId: "v", engine: "avatar_iv", script: "Hello.", title: "T", requestKey: "k", mode: "transparent" as const };
    const plain = clipRequest(base);
    expect(plain).not.toHaveProperty("voice_settings");
    expect(plain).not.toHaveProperty("brand_glossary_id");
    const set = clipRequest({ ...base, voiceSettings: { speed: 1.1 }, brandGlossaryId: "bg_1" });
    expect(set).toMatchObject({ voice_id: "v", voice_settings: { speed: 1.1 }, brand_glossary_id: "bg_1" });
    const studio = studioRequest({ voiceId: "v", title: "T", engine: "avatar_iv", requestKey: "k", scenes: [{ avatarId: "a", script: "One.", backgroundAssetId: "p" }, { avatarId: "a", script: "Two.", backgroundAssetId: "p" }], voiceSettings: { speed: 0.9 }, brandGlossaryId: "bg_1" });
    expect(studio.scenes.map((s) => (s.input as any).voice_settings)).toEqual([{ speed: 0.9 }, { speed: 0.9 }]);
    expect(studio).toMatchObject({ brand_glossary_id: "bg_1" });
    expect(studioRequest({ voiceId: "v", title: "T", engine: "avatar_iv", requestKey: "k", scenes: [{ avatarId: "a", script: "One.", backgroundAssetId: "p" }] })).not.toHaveProperty("brand_glossary_id");
  });

  test("the script's length follows the speed, and saved sign-on and sign-off clips are made again only when the delivery changes", () => {
    expect(paceOf(150, undefined)).toBe(150);
    expect(paceOf(150, { voice: voice({ speed: 1.2 }) })).toBe(180);
    expect(paceOf(150, { voice: voice({ speed: 0.8 }) })).toBe(120);
    const clip = { kind: "sign_on", text: "Hello.", avatarId: "a", voiceId: "v", engine: "avatar_iv", mode: "transparent" };
    const before = clipHash(clip);
    // A show that changed nothing keeps the key its saved clips already have.
    expect(deliveryKey({ voice: voice(), pronunciations: [], heygenGlossary: false })).toBe("");
    expect(deliveryKey({})).toBe("");
    expect(clipHash({ ...clip, delivery: deliveryKey({ voice: voice() }) })).toBe(before);
    const faster = clipHash({ ...clip, delivery: deliveryKey({ voice: voice({ speed: 1.1 }) }) });
    const respelled = clipHash({ ...clip, delivery: deliveryKey({ pronunciations: [{ term: "AI", say: "A.I." }] }) });
    const glossary = clipHash({ ...clip, delivery: deliveryKey({ heygenGlossary: true }) });
    expect(new Set([before, faster, respelled, glossary]).size).toBe(4);
  });
});

describe("a show's voice and pronunciations in use", () => {
  test("saved from the Presenter section, copied to the run, respelled in what HeyGen is sent but not in the script kept", async () => {
    const { call, app, cookie } = await fresh({}, { mode: "transparent" });
    const show = (await call("GET", "/api/shows/ai-daily")).json.show as Show;
    const saved = await post(app, cookie, "/shows/ai-daily", {
      ...baseForm(show),
      voice_speed: "1.1",
      voice_volume: "1",
      voice_locale: "",
      voice_engine: "heygen_voice",
      voice_model: "",
      voice_expressiveness: "0.6",
      voice_stability: "",
      pron_present: "1",
      pron_term_0: "Nvidia",
      pron_say_0: "en-VID-ee-uh",
      pron_term_1: "",
      pron_say_1: "",
      pron_term_2: "AI",
      pron_say_2: "A.I.",
      heygenGlossary: "1",
    });
    expect(saved.location).toContain("Show saved");
    const after = (await call("GET", "/api/shows/ai-daily")).json.show as Show;
    expect(after.voice).toEqual({ speed: 1.1, volume: 1, locale: "", engine: "heygen_voice", model: "", expressiveness: 0.6, stability: null });
    expect(after.pronunciations).toEqual([{ term: "Nvidia", say: "en-VID-ee-uh" }, { term: "AI", say: "A.I." }]);
    expect(after.heygenGlossary).toBe(true);

    const page = (await call("GET", "/shows/ai-daily/settings")).text;
    expect(page).toContain('name="voice_speed" type="number" min="0.5" max="1.5" step="0.05" value="1.1"');
    expect(page).toMatch(/<option value="heygen_voice" selected="">HeyGen Voice/);
    expect(page).toContain('name="pron_term_0" value="Nvidia"');
    expect(page).toContain('name="pron_say_1" value="A.I."');
    expect(page).toMatch(/name="heygenGlossary" value="1" checked=""/);
    for (const id of ["voice-delivery", "pronunciations"]) expect(page).toMatch(new RegExp(`<section class="card"[^>]*data-panel="presenter"[^>]*data-testid="${id}"`));

    fakeControl.clipRequests = [];
    const { episode } = await runNowAndWait(call);
    expect(episode.status).toBe("posted");
    const sent = fakeControl.clipRequests;
    expect(sent.length).toBeGreaterThan(2);
    for (const c of sent) expect(c).toMatchObject({ voiceSettings: { speed: 1.1, engine_settings: { engine_type: "heygen_voice", expressiveness: 0.6 } }, brandGlossaryId: "glossary-1" });
    const spoken = sent.map((c) => c.script).join(" ");
    expect(spoken).toContain("en-VID-ee-uh");
    expect(spoken).not.toMatch(/\bNvidia\b/);
    expect(spoken).not.toMatch(/(?<![\w.])AI(?![\w.])/);
    // What the app keeps and shows is the script as written.
    expect(episode.script).toContain("Nvidia");
    expect(episode.script).not.toContain("en-VID-ee-uh");
    expect(episode.show).toMatchObject({ voice: after.voice, pronunciations: after.pronunciations, heygenGlossary: true });
    const epPage = (await call("GET", `/episodes/${episode.id}`)).text;
    expect(epPage).toContain("speed 1.1, HeyGen Voice (expressiveness 0.6); 2 pronunciations");
    expect(epPage).toContain("HeyGen workspace glossary");

    // Refusals: a word listed twice, a line with one half, a speed out of range. Nothing is changed by them.
    const twice = await post(app, cookie, "/shows/ai-daily", { ...baseForm(show), pron_present: "1", pron_term_0: "AI", pron_say_0: "A.I.", pron_term_1: "ai", pron_say_1: "ay eye" });
    expect(twice.status).toBe(400);
    expect(twice.text).toContain("is in the pronunciation list twice");
    const half = await post(app, cookie, "/shows/ai-daily", { ...baseForm(show), pron_present: "1", pron_term_0: "Nvidia", pron_say_0: "" });
    expect(half.text).toContain("A pronunciation needs how the word is said");
    const fast = await post(app, cookie, "/shows/ai-daily", { ...baseForm(show), voice_speed: "3", voice_volume: "1" });
    expect(fast.text).toContain("The voice speed must be a number from 0.5 to 1.5");
    expect((await call("GET", "/api/shows/ai-daily")).json.show.pronunciations).toEqual(after.pronunciations);
    // A form without these parts (the API, an older page) leaves them alone; the list sent empty clears it.
    await post(app, cookie, "/shows/ai-daily", baseForm(show));
    expect((await call("GET", "/api/shows/ai-daily")).json.show).toMatchObject({ voice: after.voice, heygenGlossary: true });
    await post(app, cookie, "/shows/ai-daily", { ...baseForm(show), pron_present: "1" });
    expect((await call("GET", "/api/shows/ai-daily")).json.show).toMatchObject({ pronunciations: [], heygenGlossary: false, voice: after.voice });
  });

  test("a workspace with no glossary, or one HeyGen cannot list: the episode says so and is made without it", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    await call("PUT", "/api/shows/ai-daily", { heygenGlossary: true, pronunciations: [{ term: "Nvidia", say: "en-VID-ee-uh" }] });
    fakeControl.glossaryId = "";
    fakeControl.clipRequests = [];
    const none = await runNowAndWait(call);
    expect(none.episode.status).toBe("posted");
    expect(fakeControl.clipRequests.every((c) => c.brandGlossaryId === undefined)).toBe(true);
    expect(none.episode.warnings.join(" ")).toContain("The HeyGen workspace glossary was not used: the HeyGen workspace has no glossary yet");
    expect(fakeControl.clipRequests.map((c) => c.script).join(" ")).toContain("en-VID-ee-uh");

    fakeControl.glossaryFails = true;
    const failed = await runNowAndWait(call, true);
    expect(failed.episode.status).toBe("posted");
    expect(failed.episode.warnings.join(" ")).toContain("HeyGen could not list it");
  });

  test("a show that sets none of this sends HeyGen exactly what it did before", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    fakeControl.clipRequests = [];
    const { episode } = await runNowAndWait(call);
    expect(episode.status).toBe("posted");
    for (const c of fakeControl.clipRequests) {
      expect(c.voiceSettings).toBeUndefined();
      expect(c.brandGlossaryId).toBeUndefined();
    }
    expect((await call("GET", `/episodes/${episode.id}`)).text).toContain('data-testid="snapshot-voice">As the voice comes<');
  });
});
