// Writing the script in turns stepped by hand (the schedule's tick, then each unfinished run's next
// turn), with the real writing-service client in front of a stand-in of the web: a service that never answers is given up after the time limit, rate limits (429) and overload
// (529) are tried again on a later tick after a short pause, an unreadable answer counts as a failed
// attempt, a request the host stopped is found and tried again once its short lease runs out, and
// after three failures the episode fails with a plain message. Every attempt, its status, error and
// time taken are kept on the episode and shown on its page.
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { clock, fakeControl, store, waitIdle } from "./helpers";
import { memoryDb } from "./sqlite-db";
import type { Run } from "../src/types";
import { realWriter } from "../src/services/real";

const { advanceActive, driveInBackground, writeLeaseMs, MAX_WRITE_FAILURES } = await import("../src/pipeline/run");
const { tick } = await import("../src/scheduler");
const { createApp } = await import("../src/app");
const { useStorage } = await import("../src/store");
const { sqlStorage } = await import("../src/storage/sql");
const { setLive } = await import("../src/golive");
const { saveCapability } = await import("../src/heygen/presenter");
afterAll(() => driveInBackground(true));
const app = createApp();
/** Requests go to the app; runs move on only when the test steps them, nothing in the background. */
const stepped = {
  fetch: async (req: Request, env: { DB: ReturnType<typeof memoryDb> }, _ctx: unknown) => {
    useStorage(sqlStorage(env.DB));
    driveInBackground(false);
    return app.fetch(req);
  },
};

process.env.WRITE_TIMEOUT_MS = "150";
afterAll(() => {
  delete process.env.WRITE_TIMEOUT_MS;
});
const realFetch = globalThis.fetch;
const pending: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
let env: { DB: ReturnType<typeof memoryDb> };
let cookie = "";

async function call(method: string, path: string, body?: unknown, auth = true) {
  const res = await stepped.fetch(
    new Request(`https://news.example.com${path}`, {
      method,
      headers: { ...(auth ? { cookie } : {}), "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    env,
    ctx,
  );
  const text = await res.text();
  await Promise.all(pending.splice(0));
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text };
}
/** A minute passes and everything due gets its turn. */
const minute = async () => {
  clock.advance(60_000);
  await cron();
};
const cron = async () => {
  useStorage(sqlStorage(env.DB));
  driveInBackground(false);
  await tick();
  await advanceActive();
  await Promise.all(pending.splice(0));
};
const episode = async (id: string) => (await call("GET", `/api/episodes/${id}`)).json.episode as Run;
const page = async (id: string) => (await call("GET", `/episodes/${id}`)).text.replace(/&#39;/g, "'").replace(/&quot;/g, '"');

/** A stand-in for the writing service's web address: each request gets the next answer in the list. */
type Answer = "hang" | Response | (() => Response);
let answers: Answer[] = [];
let sent: any[] = [];
function standIn(list: Answer[]) {
  answers = list;
  sent = [];
  globalThis.fetch = (async (input: any, init: any = {}) => {
    expect(String(input)).toBe("https://api.anthropic.com/v1/messages");
    sent.push(JSON.parse(init.body));
    const next = answers.shift() ?? "hang";
    if (next === "hang")
      // Never answers; only the client's own time limit ends the wait.
      return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal.reason)));
    return typeof next === "function" ? next() : next;
  }) as typeof fetch;
}
const ok = (text: string) => Response.json({ content: [{ type: "text", text }], stop_reason: "end_turn" });
const apiError = (status: number, type: string, message: string, headers: Record<string, string> = {}) =>
  Response.json({ type: "error", error: { type, message } }, { status, headers });
/** A good script, written by the stand-in writer from the request the real client was given. */
let goodScript = "";

beforeEach(async () => {
  await waitIdle();
  fakeControl.reset();
  clock.reset();
  sent = [];
  env = { DB: memoryDb() };
  useStorage(sqlStorage(env.DB));
  await setLive(true);
  await (await import("../src/setup")).seedTrial();
  await saveCapability("avatar-anna", { mode: "fallback" });
  cookie = (await stepped.fetch(new Request("https://news.example.com/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "test-password" }) }), env, ctx)).headers
    .get("set-cookie")!
    .split(";")[0]!;
  await call("PUT", "/api/settings", { timeZone: "UTC", runTime: "23:59" });
  await store.saveSecrets({ anthropicKey: "sk-ant-test" });
  // The real client sends every writing request; a good answer is what the stand-in writer would write.
  const fakeWrite = (await import("../src/services/fake")).fakeServices.writer.write;
  fakeControl.writeVia = async (req) => {
    fakeControl.writeVia = undefined;
    goodScript = await fakeWrite(req);
    fakeControl.writeVia = realWriter.write;
    return realWriter.write(req);
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("writing the script through ticks", () => {
  test("a service that never answers is given up after the time limit, three times, then the episode fails plainly", async () => {
    standIn(["hang", "hang", "hang"]);
    const id = (await call("POST", "/api/runs", {})).json.episode.id;
    const t0 = Date.now();
    await cron();
    expect(Date.now() - t0).toBeLessThan(5_000);
    let ep = await episode(id);
    expect(ep.status).toBe("writing");
    expect(ep.writing!.attempts).toHaveLength(1);
    const a = ep.writing!.attempts[0]!;
    expect(a).toMatchObject({ n: 1, outcome: "failed" });
    expect(a.message).toContain("did not answer within");
    expect(a.ms).toBeGreaterThanOrEqual(100);
    // The request was sized for a script, not left at a large default.
    expect(sent[0].max_tokens).toBeLessThanOrEqual(4096);
    expect(sent[0].model).toBeTruthy();
    let html = await page(id);
    expect(html).toContain('data-testid="writing-attempts"');
    expect(html).toContain("did not answer within");
    expect(html).toContain("Attempt 1, started");

    for (let i = 0; i < 5 && (await episode(id)).status === "writing"; i++) await minute();
    ep = await episode(id);
    expect(ep.status).toBe("failed");
    expect(ep.error!.step).toBe("write");
    expect(ep.writing!.attempts).toHaveLength(MAX_WRITE_FAILURES);
    expect(ep.error!.message).toContain(`failed ${MAX_WRITE_FAILURES} times in a row`);
    expect(ep.error!.message).toContain("did not answer within");
    html = await page(id);
    expect(html).toContain('data-testid="btn-retry"');

    // Retry gives writing its full tries again, and a working service finishes the script.
    standIn([() => ok(goodScript)]);
    fakeControl.writeVia = realWriter.write;
    expect((await call("POST", `/api/episodes/${id}/retry`)).status).toBe(200);
    await cron();
    ep = await episode(id);
    expect(ep.script).toBeTruthy();
    expect(ep.writing!.attempts.map((x) => x.outcome)).toEqual(["written"]);
  });

  test("429 and 529 are recorded with their status and message, tried again after a short pause, then the script is written", async () => {
    standIn([apiError(429, "rate_limit_error", "Number of request tokens has exceeded your per-minute rate limit", { "retry-after": "20" }), apiError(529, "overloaded_error", "Overloaded"), () => ok(goodScript)]);
    const id = (await call("POST", "/api/runs", {})).json.episode.id;
    await cron();
    let ep = await episode(id);
    expect(ep.status).toBe("writing");
    expect(ep.writing!.attempts[0]).toMatchObject({ outcome: "failed", status: 429 });
    expect(ep.writing!.attempts[0]!.message).toContain("rate limit");
    // The pause the service asked for is kept: a tick before it ends sends nothing.
    await cron();
    expect(sent).toHaveLength(1);
    let html = await page(id);
    expect(html).toContain('data-testid="writing-error"');
    expect(html).toContain("(429)");
    expect(html).toContain("Writing: trying again at");

    clock.advance(21_000);
    await cron();
    ep = await episode(id);
    expect(ep.writing!.attempts[1]).toMatchObject({ outcome: "failed", status: 529 });
    expect(ep.writing!.attempts[1]!.message).toContain("overloaded");
    expect((await page(id))).toContain("(529)");

    for (let i = 0; i < 3 && !(await episode(id)).script; i++) await minute();
    ep = await episode(id);
    expect(ep.script).toBeTruthy();
    expect(ep.parts!.length).toBe(ep.chosen!.length);
    expect(ep.writing!.attempts.map((a) => a.outcome)).toEqual(["failed", "failed", "written"]);
    expect(ep.writing!.attempts.every((a) => typeof a.ms === "number")).toBe(true);
    // The run carries on to the video by itself.
    for (let i = 0; i < 30 && (await episode(id)).status !== "posted"; i++) await minute();
    expect((await episode(id)).status).toBe("posted");
  });

  test("an unreadable answer counts as a failed attempt; three of them fail the episode with a plain message", async () => {
    standIn([new Response("<html>Bad gateway</html>", { status: 200 }), Response.json({ content: [] }), Response.json({ id: "msg_1" })]);
    const id = (await call("POST", "/api/runs", {})).json.episode.id;
    for (let i = 0; i < 6 && ["waiting", "gathering", "writing"].includes((await episode(id)).status); i++) await minute();
    const ep = await episode(id);
    expect(ep.status).toBe("failed");
    expect(ep.writing!.attempts.map((a) => a.outcome)).toEqual(["failed", "failed", "failed"]);
    expect(ep.error!.message).toContain("not a script");
  });

  test("a refused key fails at once, without more attempts", async () => {
    standIn([apiError(401, "authentication_error", "invalid x-api-key")]);
    const id = (await call("POST", "/api/runs", {})).json.episode.id;
    await cron();
    const ep = await episode(id);
    expect(ep.status).toBe("failed");
    expect(sent).toHaveLength(1);
    expect(ep.error!.message).toContain("refused the key (401)");
    expect(ep.error!.message).toContain("invalid x-api-key");
  });

  test("a request the host stopped is found once its short lease runs out and tried again", async () => {
    standIn(["hang"]);
    const id = (await call("POST", "/api/runs", {})).json.episode.id;
    await cron();
    // Make it look as if the host stopped the request part-way: the attempt still says it is waiting
    // for an answer and the turn's lease was never released.
    let run = (await store.getRun(id))!;
    const a = run.writing!.attempts[0]!;
    a.outcome = "running";
    delete a.ms;
    delete a.endedAt;
    delete a.message;
    run.writing!.nextAt = undefined;
    await store.saveRun(run);
    const now = clock.now().getTime();
    expect(await store.claim(id, "stopped-request", now, now + writeLeaseMs())).toBe(true);
    let html = await page(id);
    expect(html).toContain('data-testid="writing-now"');
    expect(html).toMatch(/Writing\.\.\. attempt 1, started at/);

    standIn([() => ok(goodScript)]);
    await cron(); // the lease is still held: nothing happens
    expect(sent).toHaveLength(0);
    expect(writeLeaseMs()).toBeLessThan(3 * 60_000);
    clock.advance(writeLeaseMs() + 1_000);
    await cron();
    run = await episode(id);
    expect(run.writing!.attempts.map((x) => x.outcome)).toEqual(["cut off", "written"]);
    expect(run.writing!.attempts[0]!.message).toContain("stopped before the writing service answered");
    expect(run.script).toBeTruthy();
  });
});
