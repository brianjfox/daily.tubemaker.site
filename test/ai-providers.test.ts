// The AI service and model each job of a show uses: the choices kept on the show, saved from its
// Settings tab, copied to each run and sent with the job; the request each service gets; and the
// sections the show's Settings tab is split into.
import { afterEach, describe, expect, test } from "bun:test";
import { choiceText, PROVIDERS, resolveChoice } from "../src/services/ai-providers";
import { askWriterOnce } from "../src/services/real";
import { WriterError } from "../src/retry";
import { ShowFieldsSchema, type Show } from "../src/show-types";
import { SETTINGS_SECTIONS } from "../src/web/show-pages";
import { fakeControl, fresh, runNowAndWait, store } from "./helpers";

type App = Awaited<ReturnType<typeof fresh>>["app"];
const post = async (app: App, cookie: string, path: string, fields: Record<string, string>) => {
  const res = await app.request(path, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
  return { status: res.status, location: decodeURIComponent(res.headers.get("location") ?? ""), text: await res.text() };
};
/** The show form's fields that a save needs, from the saved show. */
const baseForm = (show: Show) => ({
  name: show.name,
  prompt: show.prompt,
  privacy: show.privacy,
  runTime: "",
  enabled: "1",
  charts: "1",
  ...Object.fromEntries(show.sources.flatMap((x, i) => [[`src_name_${i}`, x.name], [`src_url_${i}`, x.url], [`src_on_${i}`, "1"]])),
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
/** A stand-in for the web: records each request and answers with the next reply. */
function standIn(replies: Response[]) {
  const sent: { url: string; headers: Record<string, string>; body: any }[] = [];
  globalThis.fetch = (async (input: any, init: any = {}) => {
    sent.push({ url: String(input), headers: init.headers, body: JSON.parse(init.body) });
    return replies.shift() ?? new Response("no reply left", { status: 500 });
  }) as typeof fetch;
  return sent;
}
const claude = (text: string, stop = "end_turn") => Response.json({ content: [{ type: "text", text }], stop_reason: stop });
const chat = (text: string, finish = "stop") => Response.json({ choices: [{ message: { content: text }, finish_reason: finish }] });

describe("a show's AI choices", () => {
  test("every job starts on Anthropic with its default model, so a show that never chose keeps writing as before", () => {
    const f = ShowFieldsSchema.parse({ name: "X", prompt: "Y" });
    expect(f.ai).toEqual({ write: { provider: "anthropic", model: "" }, sources: { provider: "anthropic", model: "" }, footage: { provider: "anthropic", model: "" } });
    expect(resolveChoice(undefined)).toMatchObject({ provider: "anthropic", model: "claude-sonnet-4-5" });
    expect(resolveChoice({ provider: "openai", model: "" })).toMatchObject({ provider: "openai", model: PROVIDERS.openai.defaultModel() });
    expect(choiceText({ provider: "venice", model: "kimi-k2-6" })).toBe("Venice · kimi-k2-6");
    expect(ShowFieldsSchema.safeParse({ name: "X", prompt: "Y", ai: { write: { provider: "nobody" } } }).success).toBe(false);
    expect(ShowFieldsSchema.safeParse({ name: "X", prompt: "Y", ai: { write: { provider: "openai", model: "bad model!" } } }).success).toBe(false);
  });

  test("saved per job from the Settings tab, kept apart, copied to the run and sent with the writing request", async () => {
    const { call, app, cookie } = await fresh();
    const show = (await call("GET", "/api/shows/ai-daily")).json.show as Show;
    const saved = await post(app, cookie, "/shows/ai-daily", {
      ...baseForm(show),
      ai_write_provider: "openai",
      ai_write_model: "gpt-5",
      ai_sources_provider: "venice",
      ai_sources_model: "",
      ai_footage_provider: "anthropic",
      ai_footage_model: "claude-haiku-5-5",
    });
    expect(saved.location).toContain("Show saved");
    const after = (await call("GET", "/api/shows/ai-daily")).json.show as Show;
    expect(after.ai).toEqual({ write: { provider: "openai", model: "gpt-5" }, sources: { provider: "venice", model: "" }, footage: { provider: "anthropic", model: "claude-haiku-5-5" } });

    // A form without the pickers (the API, an older page) leaves the choices alone; one picker changes only its job.
    await post(app, cookie, "/shows/ai-daily", baseForm(show));
    expect((await call("GET", "/api/shows/ai-daily")).json.show.ai).toEqual(after.ai);
    await post(app, cookie, "/shows/ai-daily", { ...baseForm(show), ai_write_provider: "anthropic", ai_write_model: "claude-opus-5-5" });
    expect((await call("GET", "/api/shows/ai-daily")).json.show.ai).toEqual({ ...after.ai, write: { provider: "anthropic", model: "claude-opus-5-5" } });
    const bad = await post(app, cookie, "/shows/ai-daily", { ...baseForm(show), ai_write_provider: "nobody", ai_write_model: "" });
    expect(bad.status).toBe(400);
    expect(bad.text).toContain("Choose Anthropic, OpenAI or Venice");

    const page = (await call("GET", "/shows/ai-daily/settings")).text;
    expect(page).toMatch(/<select id="ai_write_provider"[^>]*>[\s\S]*?<option value="anthropic" selected=""/);
    expect(page).toContain('name="ai_write_model" value="claude-opus-5-5"');
    expect(page).toMatch(/<option value="venice" selected="">Venice/);
    for (const job of ["write", "sources", "footage"]) expect(page).toContain(`data-testid="ai-${job}"`);

    fakeControl.writeRequests = [];
    const { episode } = await runNowAndWait(call);
    expect(episode.status).toBe("posted");
    expect(fakeControl.writeRequests[0]!.ai).toEqual({ provider: "anthropic", model: "claude-opus-5-5" });
    expect(episode.show.ai.sources).toEqual({ provider: "venice", model: "" });
    expect((await call("GET", `/episodes/${episode.id}`)).text).toContain('data-testid="snapshot-ai">Anthropic (Claude) · claude-opus-5-5<');
  });

  test("the model lists and the keys: a list per service, an unknown service refused, and the two new keys in the global Settings", async () => {
    const { call } = await fresh();
    const openai = (await call("GET", "/api/ai/models?provider=openai")).json;
    expect(openai).toMatchObject({ provider: "openai", label: "OpenAI (GPT)", defaultModel: "gpt-4.1", live: false });
    expect(openai.models).toContain("gpt-4.1");
    expect((await call("GET", "/api/ai/models?provider=venice")).json.models.length).toBeGreaterThan(0);
    expect((await call("GET", "/api/ai/models?provider=nobody")).status).toBe(400);
    const settings = (await call("GET", "/settings")).text;
    for (const id of ["saved-openaiKey", "saved-veniceKey", "test-openai", "test-venice"]) expect(settings).toContain(`data-testid="${id}"`);
    await store.saveSecrets({ openaiKey: "sk-openai-SECRET-abcdef123456" });
    const again = (await call("GET", "/settings")).text;
    expect(again).toContain("Saved, ends in …3456");
    expect(again).not.toContain("sk-openai-SECRET");
  });
});

describe("the request each AI service gets", () => {
  test("Anthropic: the default model's request is what it always was; a model that thinks first gets room for it", async () => {
    await fresh();
    await store.saveSecrets({ anthropicKey: "sk-ant-test-key-000000" });
    const sent = standIn([claude("A script."), claude("Another."), claude("", "refusal")]);
    expect(await askWriterOnce("Write it.", 900)).toBe("A script.");
    expect(sent[0]).toEqual({
      url: "https://api.anthropic.com/v1/messages",
      headers: { "x-api-key": "sk-ant-test-key-000000", "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: { model: "claude-sonnet-4-5", max_tokens: 900, messages: [{ role: "user", content: "Write it." }] },
    });
    await askWriterOnce("Write it.", 900, undefined, { provider: "anthropic", model: "claude-opus-5-5" });
    expect(sent[1]!.body).toMatchObject({ model: "claude-opus-5-5", max_tokens: 12_900 });
    const refused = await askWriterOnce("Write it.", 900, undefined, { provider: "anthropic", model: "claude-opus-5-5" }).catch((e) => e);
    expect(refused).toBeInstanceOf(WriterError);
    expect(refused.retryable).toBe(false);
    expect(refused.message).toContain("declined to answer");
  });

  test("OpenAI and Venice: a chat request with the show's model, the key as a bearer token, pictures as image_url parts", async () => {
    await fresh();
    await store.saveSecrets({ openaiKey: "sk-openai-test-000000", veniceKey: "venice-test-key-000000" });
    const sent = standIn([chat("From GPT."), chat("From Venice."), chat("2")]);
    expect(await askWriterOnce("Write it.", 900, undefined, { provider: "openai", model: "gpt-5" })).toBe("From GPT.");
    expect(sent[0]).toEqual({
      url: "https://api.openai.com/v1/chat/completions",
      headers: { authorization: "Bearer sk-openai-test-000000", "content-type": "application/json" },
      body: { model: "gpt-5", messages: [{ role: "user", content: "Write it." }], max_completion_tokens: 12_900 },
    });
    expect(await askWriterOnce("Write it.", 900, undefined, { provider: "venice", model: "" })).toBe("From Venice.");
    expect(sent[1]!.url).toBe("https://api.venice.ai/api/v1/chat/completions");
    expect(sent[1]!.headers.authorization).toBe("Bearer venice-test-key-000000");
    expect(sent[1]!.body).toMatchObject({ model: PROVIDERS.venice.defaultModel(), venice_parameters: { include_venice_system_prompt: false, strip_thinking_response: true } });
    // The clip picker's pictures, written for Anthropic, are turned into the chat shape.
    const parts = [{ type: "text", text: "Picture 1:" }, { type: "image", source: { type: "url", url: "https://img.example/1.jpg" } }, { type: "text", text: "Which fits?" }];
    expect(await askWriterOnce(parts, 200, undefined, { provider: "openai", model: "gpt-4.1" })).toBe("2");
    expect(sent[2]!.body.messages[0].content).toEqual([{ type: "text", text: "Picture 1:" }, { type: "image_url", image_url: { url: "https://img.example/1.jpg" } }, { type: "text", text: "Which fits?" }]);
  });

  test("problems are said plainly and name the service: no key, a refused key, an unknown model, an answer cut short", async () => {
    await fresh();
    const noKey = await askWriterOnce("x", 100, undefined, { provider: "openai", model: "" }).catch((e) => e);
    expect(noKey.message).toContain("No key is saved for OpenAI (GPT)");
    await store.saveSecrets({ openaiKey: "sk-openai-test-000000" });
    standIn([
      Response.json({ error: { message: "Incorrect API key provided" } }, { status: 401 }),
      Response.json({ error: { message: "The model `gpt-9` does not exist" } }, { status: 404 }),
      Response.json({ error: { message: "slow down" } }, { status: 429, headers: { "retry-after": "7" } }),
      chat("", "length"),
    ]);
    const ask = () => askWriterOnce("x", 100, undefined, { provider: "openai", model: "gpt-9" }).catch((e) => e);
    const refused = await ask();
    expect(refused).toMatchObject({ retryable: false, status: 401 });
    expect(refused.message).toContain("The AI writing service (OpenAI (GPT)) refused the key (401): Incorrect API key provided");
    expect((await ask()).message).toContain('does not know the model "gpt-9" (404)');
    expect(await ask()).toMatchObject({ retryable: true, status: 429, retryAfterMs: 7000 });
    const short = await ask();
    expect(short.retryable).toBe(true);
    expect(short.message).toContain("ran out of room");
  });
});

describe("the sections of a show's Settings tab", () => {
  test("six sections, every card in one of them, all inside the one form or beside it, with one Save for the lot", async () => {
    const { call } = await fresh();
    const page = (await call("GET", "/shows/ai-daily/settings")).text;
    const nav = page.match(/<nav class="subtabs"[\s\S]*?<\/nav>/)![0];
    expect([...nav.matchAll(/<a href="#tab-([a-z]+)" data-tab="\1">([^<]+)<\/a>/g)].map((m) => `${m[1]}:${m[2]}`)).toEqual(SETTINGS_SECTIONS.map(([k, l]) => `${k}:${l}`));
    expect(SETTINGS_SECTIONS.map(([k]) => k)).toEqual(["subject", "sources", "writing", "presenter", "look", "publish"]);
    // Every card belongs to a section, and each section has the place its tab leads to.
    const cards = [...page.matchAll(/<section class="card"[^>]*>/g)].map((m) => m[0]);
    expect(cards.length).toBeGreaterThanOrEqual(10);
    for (const c of cards) expect(c).toMatch(/data-panel="(subject|sources|writing|presenter|look|publish)"/);
    for (const [key] of SETTINGS_SECTIONS) expect(page).toContain(`id="tab-${key}"`);
    const panelOf = (marker: string) => /data-panel="([a-z]+)"/.exec(page.slice(page.lastIndexOf("<section", page.indexOf(marker)), page.indexOf(marker)))?.[1];
    expect(panelOf('id="prompt"')).toBe("subject");
    expect(panelOf('data-testid="prompt-versions"') ?? panelOf('id="h-history"')).toBe("subject");
    expect(panelOf('data-testid="sources-panel"')).toBe("sources");
    expect(panelOf('data-testid="ai-sources"')).toBe("sources");
    expect(panelOf('data-testid="ai-write"')).toBe("writing");
    expect(panelOf('id="minStories"')).toBe("writing");
    expect(panelOf('id="template"')).toBe("writing");
    expect(panelOf('id="engine"')).toBe("presenter");
    expect(panelOf('id="tickerSymbols"')).toBe("look");
    expect(panelOf('id="footagePercent"')).toBe("look");
    expect(panelOf('data-testid="ai-footage"')).toBe("look");
    expect(panelOf('id="bgfile"')).toBe("look");
    expect(panelOf('id="privacy"')).toBe("publish");
    expect(panelOf('data-testid="enabled"')).toBe("publish");
    expect(panelOf('data-testid="delete-show"')).toBe("publish");
    // One Save button, outside the sections, that sends the whole form.
    expect(page.match(/data-testid="save-show"/g)).toHaveLength(1);
    expect(page).toMatch(/<button class="btn primary" type="submit" form="show-form" data-testid="save-show">/);
    // A new show has no sections and no pickers: it is one short page.
    const fresh2 = (await call("GET", "/shows/new")).text;
    expect(fresh2).not.toContain('class="subtabs"');
    expect(fresh2).not.toContain("data-ai-job");
    expect(fresh2).toContain('form="show-form" data-testid="save-show"');
  });
});
