// What the episode page shows while an episode is being made, so a slow step can be told from a
// stuck one: it keeps loading itself while composing, says which clip is being composed and how far,
// about how long is left, how long each step took, and when the episode last showed a sign of work.
import { describe, expect, test } from "bun:test";
import { clock, fresh, runNowAndWait, store } from "./helpers";
import { COMPOSE_RATE_GUESS, composeProgress, JOIN_RATE_SHARE } from "../src/pipeline/composite";
import { spanText } from "../src/web/pages";
import type { Clip, Run } from "../src/types";

const clip = (key: string, rawSeconds: number, over: Partial<Clip> = {}): Clip => ({ key, kind: key.startsWith("story") ? "story" : key === "sign-on" ? "sign_on" : "sign_off", text: "x", preset: "wide", picture: "room", raw: `/r/${key}`, rawSeconds, ...over });
const T0 = Date.parse("2026-11-29T11:00:00Z");
const ago = (sec: number) => new Date(T0 - sec * 1000).toISOString();

describe("progress while an episode is composed", () => {
  test("lengths of time are said in words", () => {
    expect(spanText(0)).toBe("0 seconds");
    expect(spanText(1)).toBe("1 second");
    expect(spanText(45)).toBe("45 seconds");
    expect(spanText(200)).toBe("3 minutes 20 seconds");
    expect(spanText(660)).toBe("11 minutes");
    expect(spanText(3900)).toBe("1 hour 5 minutes");
  });

  test("the clip being composed, how far it is, and the time left from this episode's own speed", () => {
    // As on the server: a 4-second sign-on took 19 s and a 35-second story 170 s (about 4.9 s a second of video).
    const clips = [
      clip("sign-on", 4, { composed: "/c/1", composeSeconds: 19 }),
      clip("story-1", 35, { composed: "/c/2", composeSeconds: 170 }),
      clip("story-2", 37, { composeStartedAt: ago(90), composePercent: 50 }),
      clip("story-3", 28),
      clip("sign-off", 13),
    ];
    const p = composeProgress({ clips } as Run, T0)!;
    expect(p.now).toBe("Composing clip 3 of 5 (story 2, 37 seconds long), 50% done");
    expect(p.elapsedSec).toBe(90);
    const rate = 189 / 39;
    expect(p.rate).toBeCloseTo(rate, 5);
    // Half of story 2, all of story 3 and the sign-off, then the join of all 117 seconds.
    expect(p.leftSec).toBe(Math.round((18.5 + 28 + 13) * rate + 117 * rate * JOIN_RATE_SHARE));

    // Before any clip is done a typical speed is used, and no measured rate is claimed.
    const first = composeProgress({ clips: [clip("sign-on", 4, { composeStartedAt: ago(5), composePercent: 10 }), clip("story-1", 36)] } as Run, T0)!;
    expect(first.rate).toBeUndefined();
    expect(first.leftSec).toBe(Math.round((3.6 + 36) * COMPOSE_RATE_GUESS + 40 * COMPOSE_RATE_GUESS * JOIN_RATE_SHARE));
  });

  test("while joining, the time left follows the join's own progress; nothing is shown once the video exists", () => {
    const clips = [clip("sign-on", 4, { composed: "/c/1", composeSeconds: 19 }), clip("story-1", 35, { composed: "/c/2", composeSeconds: 170 })];
    const joining = composeProgress({ clips, join: { startedAt: ago(120), percent: 40 } } as Run, T0)!;
    expect(joining.now).toBe("Joining the 2 clips and adding the ticker, 40% done");
    expect(joining.elapsedSec).toBe(120);
    expect(joining.leftSec).toBe(180);
    expect(composeProgress({ clips } as Run, T0)!.now).toBe("All clips are composed; joining them is next");
    expect(composeProgress({ clips, video: { url: "/v", durationSec: 39 } } as Run, T0)).toBeUndefined();
    expect(composeProgress({} as Run, T0)).toBeUndefined();
  });

  test("the episode page keeps loading itself while composing and says what is happening, how long is left and when work was last seen", async () => {
    const { call } = await fresh({}, { mode: "transparent" });
    const ep = (await runNowAndWait(call)).episode as Run;
    expect(ep.status).toBe("posted");
    // A finished episode's page does not reload itself and has no "Now" panel; each step says how long it took.
    const done = (await call("GET", `/episodes/${ep.id}`)).text;
    expect(done).not.toContain('http-equiv="refresh"');
    // A finished episode's page no longer asks to be kept up to date.
    expect(done).not.toContain("data-live=");
    expect(done).not.toContain('data-testid="now"');
    expect(ep.join!.percent).toBe(100);

    // The same episode as it was half-way through composing its third clip, on a slow server.
    const now = clock.now().getTime();
    const at = (sec: number) => new Date(now - sec * 1000).toISOString();
    const run = (await store.getRun(ep.id))!;
    run.status = "composing";
    run.video = undefined;
    run.youtube = undefined;
    run.join = undefined;
    run.attemptStartedAt = at(600);
    run.history = [
      { status: "waiting", at: at(600) },
      { status: "rendering", at: at(560) },
      { status: "composing", at: at(380) },
    ];
    run.clips!.forEach((c, i) => {
      c.rawSeconds = 30;
      if (i < 2) c.composeSeconds = 150;
      else Object.assign(c, { composed: undefined, composeSeconds: undefined });
    });
    Object.assign(run.clips![2]!, { composeStartedAt: at(75), composePercent: 50 });
    run.activityAt = at(4);
    run.activity = "Composing video: clip 3 of 6, 50%";
    await store.saveRun(run);

    const page = (await call("GET", `/episodes/${ep.id}`)).text;
    // The page keeps itself up to date by changing only what differs; loading itself again is only the fallback without scripts.
    expect(page).toContain('<main id="main" data-live="5">');
    expect(page).toContain('<noscript><meta http-equiv="refresh" content="5"/></noscript>');
    expect(page).toContain("window.patchPage = patch");
    expect(page).toContain('data-testid="now"');
    expect(page).toContain("Now: Composing video, for 6 minutes 20 seconds so far");
    expect(page).toContain("the episode was started 10 minutes ago");
    expect(page).toContain(`Composing clip 3 of ${run.clips!.length} (story 2, 30 seconds long), 50% done (1 minute 15 seconds on this so far).`);
    expect(page).toMatch(/About \d+ minutes left until the video is composed: this server takes about 5\.0 seconds for each second of video\./);
    expect(page).toContain("Last sign of work: 4 seconds ago.");
    expect(page).toContain("Composing now, 50%");
    expect(page).toContain("Composed in 2 minutes 30 seconds");
    expect(page).toContain("Rendered, waiting to compose");
    // Each earlier step says how long it took; the current one, how long so far.
    expect(page).toContain("took 40 seconds");
    expect(page).toContain("took 3 minutes");
    expect(page).toContain("so far 6 minutes 20 seconds");
    // The list of episodes keeps loading itself too.
    expect((await call("GET", "/")).text).toContain('<main id="main" data-live="10">');

    // No sign of work for a long time: said plainly.
    run.activityAt = at(1200);
    await store.saveRun(run);
    const stuck = (await call("GET", `/episodes/${ep.id}`)).text;
    expect(stuck).toContain("Last sign of work: 20 minutes ago.");
    expect(stuck).toContain('data-testid="stalled"');
    // Put back, so nothing tries to carry on with the made-up state.
    await store.saveRun({ ...ep });
  });
});
