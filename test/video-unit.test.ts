// Unit tests for the parts of the newscast look that are easy to get wrong.
import { describe, expect, test } from "bun:test";
import { anglesFollowRule, chooseAngles } from "../src/video/angles";
import { CARD_SIZES, cardSvg, MIN_FONT, panel, wrap, textWidth } from "../src/video/card";
import { CHART_SIZES, chartFacts, chartSvg } from "../src/video/chart";
import { crop169 } from "../src/video/background";
import { FRAME, GRAPHIC_BOX, graphicIsSafe, HEAD_ZONE, maxZoom, PRESETS, PRESET_NAMES, validatePreset, cropFor } from "../src/video/presets";
import { imageInfo, svgToPng } from "../src/video/render";
import { decodePng } from "../src/video/raster/png";
import { planScenes } from "../src/video/scenes";
import { budget, countWords, parseParts, splitLeadIn } from "../src/pipeline/script";
import { sqlStorage, IMAGE_PIECE } from "../src/storage/sql";
import { memoryDb } from "./sqlite-db";
import type { Story } from "../src/types";

describe("camera changes (AC-23)", () => {
  test("for every story count from 3 to 30 and many dates: two or more settings, one unchanged pair, never four in a row", () => {
    for (let n = 3; n <= 30; n++)
      for (let d = 1; d <= 28; d++) {
        const ids = Array.from({ length: n }, (_, i) => `story-${i}-${d}`);
        const seq = chooseAngles(ids, `2026-02-${String(d).padStart(2, "0")}`);
        expect(seq).toHaveLength(n);
        expect(anglesFollowRule(seq)).toBe(true);
        expect(new Set(seq).size).toBeGreaterThanOrEqual(2);
        expect(seq.every((p) => PRESET_NAMES.includes(p))).toBe(true);
      }
  });
  test("the same day and stories always give the same settings (Retry makes the same video); under three stories there is no rule", () => {
    expect(chooseAngles(["a", "b", "c", "d", "e", "f"], "2026-03-01")).toEqual(chooseAngles(["a", "b", "c", "d", "e", "f"], "2026-03-01"));
    expect(chooseAngles(["a", "b"], "2026-03-01")).toEqual(["wide", "wide"]);
    expect(anglesFollowRule(["wide", "medium", "close", "wide"])).toBe(false); // changes every time
    expect(anglesFollowRule(["wide", "wide", "wide", "wide", "close"])).toBe(false); // four in a row
    expect(anglesFollowRule(["close", "close", "close"])).toBe(false); // one setting only
  });
});

describe("presenter framing and graphic placement (AC-25, AC-26, AC-30)", () => {
  test("the presenter is never enlarged: every preset only frames the room, within the tested zoom limits", () => {
    for (const p of Object.values(PRESETS)) {
      expect(validatePreset(p, 99999, 99999)).toEqual(p);
      expect(p.zoom).toBeGreaterThanOrEqual(1);
      expect(p.zoom).toBeLessThanOrEqual(1.25);
      expect(Object.keys(p).sort()).toEqual(["focusX", "focusY", "label", "name", "zoom"]); // no presenter size or position exists
    }
    expect(() => validatePreset({ ...PRESETS.close, zoom: 2 }, 4000, 2250)).toThrow();
    expect(() => validatePreset({ ...PRESETS.wide, focusX: 0.95 }, 4000, 2250)).toThrow();
    expect(() => validatePreset({ ...PRESETS.wide, name: "extreme" as any }, 4000, 2250)).toThrow();
  });

  test("the zoom limit follows the background's real size, so the closest setting never turns blurry", () => {
    expect(maxZoom(1280, 720)).toBe(1); // a small picture: no zoom at all
    expect(maxZoom(1544, 869)).toBeCloseTo(1.005, 2); // about the size of the owner's screenshot
    expect(maxZoom(1920, 1080)).toBe(1.25);
    expect(maxZoom(4000, 2250)).toBe(1.25);
    expect(validatePreset(PRESETS.close, 1544, 869).zoom).toBeCloseTo(1.005, 2);
    // The shown part always stays inside the picture.
    for (const p of Object.values(PRESETS)) {
      const c = cropFor(p, 1920, 1080);
      expect(c.x).toBeGreaterThanOrEqual(0);
      expect(c.y).toBeGreaterThanOrEqual(0);
      expect(c.x + c.w).toBeLessThanOrEqual(1920.001);
      expect(c.y + c.h).toBeLessThanOrEqual(1080.001);
    }
  });

  test("the graphic sits in the upper-left quarter, clear of where the presenter's head is, with text at least 4% of the height", () => {
    expect(graphicIsSafe()).toBe(true);
    expect(graphicIsSafe({ ...GRAPHIC_BOX, w: 0.48 })).toBe(false); // would reach the head
    expect(graphicIsSafe({ ...GRAPHIC_BOX, y: 0.2, h: 0.4 })).toBe(false); // would leave the quarter
    expect(HEAD_ZONE.x + HEAD_ZONE.w / 2).toBeCloseTo(0.5, 5); // centred, as HeyGen places a presenter
    expect(MIN_FONT).toBeGreaterThanOrEqual(0.04 * FRAME.height);
    for (const size of [...Object.values(CARD_SIZES), ...Object.values(CHART_SIZES)]) expect(size).toBeGreaterThanOrEqual(MIN_FONT);
    for (const svg of [cardSvg("A very long headline that goes on and on about an AI company and its brand new model release today", "The Verge"), chartSvg({ ticker: "NVDA", closes: [{ date: "2026-01-02", close: 1 }, { date: "2026-03-02", close: 2 }] })]) {
      for (const m of svg.matchAll(/font-size="(\d+)"/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(MIN_FONT);
      for (const m of svg.matchAll(/<text x="(\d+)" y="(\d+)"/g)) {
        const p = panel();
        expect(Number(m[1])).toBeGreaterThan(p.x);
        expect(Number(m[2])).toBeLessThan(p.y + p.h);
      }
    }
  });

  test("headlines wrap inside the panel and are cut with ... when too long", () => {
    const lines = wrap("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen", 54, 300, 3);
    expect(lines).toHaveLength(3);
    expect(lines[2]!.endsWith("...")).toBe(true);
    for (const l of lines) expect(textWidth(l, 54)).toBeLessThanOrEqual(300);
  });

  test("the chart says the ticker's latest price, the change over the range and the range", () => {
    const f = chartFacts({ ticker: "NVDA", closes: [{ date: "2026-11-24", close: 150 }, { date: "2026-08-25", close: 120 }] });
    expect(f).toMatchObject({ latest: "$150.00", change: "+25.0%", up: true, range: "Aug 25 - Nov 24, 2026" });
    const svg = chartSvg({ ticker: "NVDA", closes: [{ date: "2026-08-25", close: 120 }, { date: "2026-11-24", close: 150 }] });
    expect(svg).toContain("NVDA  $150.00");
    expect(svg).toContain("Not investment advice");
  });

  test("an uploaded picture keeps its middle 16:9 part", () => {
    expect(crop169(1600, 1200)).toEqual({ x: 0, y: 150, w: 1600, h: 900 });
    expect(crop169(3000, 1000)).toEqual({ x: 611, y: 0, w: 1778, h: 1000 });
    expect(crop169(1920, 1080)).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
  });
});

describe("pictures", () => {
  test("the bundled font draws text, and different headlines give different pictures", async () => {
    const base = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="100"><rect width="400" height="100" fill="#000"/>`;
    const none = await svgToPng(`${base}</svg>`, 400);
    const text = await svgToPng(`${base}<text x="10" y="60" font-family="Roboto" font-size="40" fill="#fff">Hello</text></svg>`, 400);
    expect(Buffer.compare(Buffer.from(none), Buffer.from(text))).not.toBe(0);
    const a = await svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080">${cardSvg("First story", "A")}</svg>`, 1920);
    const b = await svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080">${cardSvg("Second story", "A")}</svg>`, 1920);
    expect(imageInfo(a)).toEqual({ type: "png", width: 1920, height: 1080 });
    expect(Buffer.compare(Buffer.from(a), Buffer.from(b))).not.toBe(0);
  });

  test("the renderer puts shapes, gradients, strokes and pictures where the SVG says", async () => {
    const inner = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="20" height="20" fill="#ff0000"/><rect x="20" width="20" height="20" fill="#0000ff"/></svg>`;
    const png = await svgToPng(
      `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000000"/><stop offset="1" stop-color="#ffffff"/></linearGradient></defs>` +
        `<rect width="400" height="100" fill="url(#g)"/><rect x="0" y="100" width="400" height="100" fill="#204060"/>` +
        `<circle cx="300" cy="150" r="30" fill="#00ff00" fill-opacity="0.5"/><line x1="10" y1="110" x2="190" y2="110" stroke="#ffffff" stroke-width="6"/>` +
        `<image href="data:image/svg+xml;base64,${Buffer.from(inner).toString("base64")}" x="20" y="130" width="80" height="40" preserveAspectRatio="none"/></svg>`,
      800,
    );
    const px = await decodePng(png);
    expect([px.width, px.height]).toEqual([800, 400]);
    const at = (x: number, y: number) => [...px.data.slice((y * 800 + x) * 4, (y * 800 + x) * 4 + 4)];
    const near = (got: number[], want: number[]) => want.forEach((w, k) => expect(Math.abs(got[k]! - w)).toBeLessThan(6));
    near(at(400, 50), [128, 128, 128, 255]); // gradient halfway
    near(at(20, 50), [6, 6, 6, 255]);
    near(at(600, 300), [16, 160, 48, 255]); // half-transparent green over the blue-grey
    near(at(400, 300), [32, 64, 96, 255]);
    near(at(200, 220), [255, 255, 255, 255]); // the stroke, 12 pixels wide at this scale
    near(at(200, 236), [32, 64, 96, 255]);
    near(at(60, 300), [255, 0, 0, 255]); // the picture, scaled into place
    near(at(180, 300), [0, 0, 255, 255]);
    near(at(30, 300), [32, 64, 96, 255]);
  });

  test("images are saved in the database in pieces and read back byte for byte", async () => {
    const db = sqlStorage(memoryDb());
    const bytes = new Uint8Array(IMAGE_PIECE * 2 + 12345).map((_, i) => (i * 31 + 7) % 256);
    await db.putImage({ id: "img-1", kind: "scene", mime: "image/png", bytes, createdAt: "2026-01-01T00:00:00Z" });
    const back = await db.getImage("img-1");
    expect(back!.bytes.byteLength).toBe(bytes.byteLength);
    expect(Buffer.compare(Buffer.from(back!.bytes), Buffer.from(bytes))).toBe(0);
    await db.putImage({ id: "img-2", kind: "scene", mime: "image/png", bytes: new Uint8Array([1, 2, 3]), createdAt: "2026-03-01T00:00:00Z" });
    expect(await db.pruneImages("scene", "2026-02-01T00:00:00Z")).toBe(1);
    expect(await db.getImage("img-1")).toBeUndefined();
    expect((await db.getImage("img-2"))!.bytes).toEqual(new Uint8Array([1, 2, 3]));
  });
});

describe("script blocks and scenes (AC-3, AC-21, AC-24)", () => {
  const story = (id: string, title: string): Story => ({ id, title, summary: "", publishedAt: "", sources: [] });

  test("the two fixed messages count toward the 1 to 5 minute length", () => {
    const fixed = countWords("Hello, and welcome to AI Daily.  I'm your host, Brian Fox.") + countWords("Thanks for watching AI Daily, and I look forward to seeing you tomorrow");
    const plain = budget(150, 4);
    const withMessages = budget(150, 4, fixed);
    expect(withMessages.maxWords + fixed).toBe(plain.maxWords);
    expect(withMessages.minWords + fixed).toBe(plain.minWords);
  });

  test("the writer's blocks give a headline, a confirmed-looking ticker or none, and the words; a wrong block count is sent back", () => {
    const stories = [story("a", "Nvidia earnings"), story("b", "Startup raises money")];
    const parts = parseParts("HEADLINE: Nvidia beats forecasts\nTICKER: NASDAQ: nvda\nNvidia reported results. Shares rose.\n---\nHEADLINE: Robot startup funded\nTICKER: NONE\nA startup raised money.", stories);
    expect(parts).toEqual([
      { storyId: "a", headline: "Nvidia beats forecasts", ticker: "NVDA", text: "Nvidia reported results. Shares rose." },
      { storyId: "b", headline: "Robot startup funded", text: "A startup raised money." },
    ]);
    expect(parseParts("only one block", stories)).toContain("exactly 2");
  });

  test("scene order: sign-on, then a lead-in and the story for each story, then sign-off, with the messages unchanged", () => {
    const p = planScenes({
      date: "2026-01-01",
      parts: [
        { storyId: "a", headline: "A", text: "First sentence. Second sentence." },
        { storyId: "b", headline: "B", text: "Only one sentence here, with a comma in the middle of it all." },
      ],
      signOn: "Hi  there.",
      signOff: "Bye",
      avatarId: "front",
      angledAvatarId: "side",
    });
    expect(p.scenes.map((s) => `${s.kind}:${s.look}`)).toEqual(["sign_on:straight", "lead_in:straight", "story:angled", "lead_in:straight", "story:angled", "sign_off:straight"]);
    expect(p.scenes[0]!.text).toBe("Hi  there.");
    expect(p.scenes.at(-1)!.text).toBe("Bye");
    expect(p.scenes[1]!.text).toBe("First sentence.");
    expect(p.pictures.map((x) => x.key)).toEqual(["room", "story-1", "story-2"]);
    expect(splitLeadIn("Short.")).toEqual({ leadIn: "Short.", rest: "" });
  });
});
