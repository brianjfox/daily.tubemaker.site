// Routes for a story's video clip options and for approving a step-by-step episode's stops.
// All sit behind the password.
import type { Context, Hono } from "hono";
import { ActionError } from "../errors";
import { chooseClip, clipOptions, type ClipChoice, type ClipKind } from "../pipeline/clip-options";
import { continueRun } from "../pipeline/run";
import { store } from "../store";
import { ClipOptionsPage } from "./clip-pages";

const kindOf = (v: unknown): ClipKind => (v === "photo" ? "photo" : "video");

function back(c: Context, to: string, msg: string, kind: "ok" | "err" = "ok") {
  const [path, hash] = to.split("#");
  return c.redirect(`${path}?msg=${encodeURIComponent(msg)}&kind=${kind}${hash ? `#${hash}` : ""}`, 303);
}

export function clipRoutes(app: Hono) {
  // ---------- JSON API ----------
  app.get("/api/episodes/:id/clips/:n", async (c) => {
    const run = await store.getRun(c.req.param("id"));
    if (!run) return c.json({ error: "Episode not found." }, 404);
    return c.json({ options: await clipOptions(run, Number(c.req.param("n")), { term: c.req.query("q"), kind: kindOf(c.req.query("kind")) }) });
  });
  app.put("/api/episodes/:id/clips/:n", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const choice: ClipChoice = body.none === true ? { none: true } : { provider: String(body.provider ?? ""), id: String(body.id ?? ""), kind: kindOf(body.kind), term: String(body.term ?? "") };
    const done = await chooseClip(c.req.param("id"), Number(c.req.param("n")), choice);
    return c.json({ episode: done.run, message: done.message });
  });
  app.post("/api/episodes/:id/continue", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { finish?: boolean };
    return c.json({ episode: await continueRun(c.req.param("id"), body.finish === true) });
  });

  // ---------- pages ----------
  app.get("/episodes/:id/clips/:n", async (c) => {
    const run = await store.getRun(c.req.param("id"));
    if (!run) return c.notFound();
    const flash = { msg: c.req.query("msg"), kind: c.req.query("kind") };
    try {
      const o = await clipOptions(run, Number(c.req.param("n")), { term: c.req.query("q"), kind: kindOf(c.req.query("kind")) });
      return c.html(<ClipOptionsPage run={run} o={o} {...flash} />);
    } catch (e) {
      if (e instanceof ActionError) return c.html(<ClipOptionsPage run={run} error={e.message} {...flash} />, e.status);
      throw e;
    }
  });
  app.post("/episodes/:id/clips/:n", async (c) => {
    const id = c.req.param("id");
    const n = c.req.param("n");
    const b = await c.req.parseBody();
    const choice: ClipChoice = b.none === "1" ? { none: true } : { provider: String(b.provider ?? ""), id: String(b.clip ?? ""), kind: kindOf(b.kind), term: String(b.term ?? "") };
    try {
      const done = await chooseClip(id, Number(n), choice);
      return back(c, `/episodes/${encodeURIComponent(id)}#video-clips`, done.message);
    } catch (e) {
      if (e instanceof ActionError) return back(c, e.status === 404 ? `/episodes/${encodeURIComponent(id)}` : `/episodes/${encodeURIComponent(id)}/clips/${encodeURIComponent(n)}`, e.message, "err");
      throw e;
    }
  });
  app.post("/episodes/:id/continue", async (c) => {
    const id = c.req.param("id");
    const b = await c.req.parseBody();
    try {
      await continueRun(id, b.finish === "1");
      return back(c, `/episodes/${encodeURIComponent(id)}`, b.finish === "1" ? "Approved. The rest of the episode is made without stopping." : "Approved. Going on to the next step.");
    } catch (e) {
      if (e instanceof ActionError) return back(c, `/episodes/${encodeURIComponent(id)}`, e.message, "err");
      throw e;
    }
  });
}
