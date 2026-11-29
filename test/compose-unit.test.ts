// Logic that is easy to get wrong in the compositing: presenter framing at every camera setting,
// which settings may be used, the ticker's order and labels, text sizes, and ffmpeg's arguments.
import { describe, expect, test } from "bun:test";
import { headInFrame, placementProblem, PRESENTER, SIZES, usablePresets, HEAD_MARGIN_TOP, LOWER_THIRD, TICKER_BAR } from "../src/compose/layout";
import { lowerThirdPng, tickerBar, tickerSpeed, LOWER_THIRD_MIN_SHARE } from "../src/compose/layers";
import { clipArgs, joinArgs } from "../src/compose/media";
import { buildTicker, cleanSymbols, NOT_ADVICE, priceText } from "../src/ticker/build";
import { GRAPHIC_BOX, overlaps } from "../src/video/presets";
import { anglesFollowRule, chooseAngles } from "../src/video/angles";

describe("presenter framing (FR-27, AC-25, AC-26)", () => {
  for (const [name, p] of Object.entries(PRESENTER))
    test(`${name}: whole head inside with at least 5% above it, clear of the graphic, lower third and ticker`, () => {
      expect(placementProblem(p)).toBeUndefined();
      const h = headInFrame(p);
      expect(h.y).toBeGreaterThanOrEqual(HEAD_MARGIN_TOP);
      expect(overlaps(h, GRAPHIC_BOX)).toBe(false);
      expect(overlaps(h, LOWER_THIRD)).toBe(false);
      expect(overlaps(h, TICKER_BAR)).toBe(false);
    });
  test("a head placed too high is refused", () => {
    expect(placementProblem({ scale: 1.2, centerX: 0.6, top: -0.05 })).toContain("5%");
  });
  test("only the widest setting until the framing was checked for the avatar; then all safe ones", () => {
    expect(usablePresets(undefined)).toEqual(["wide"]);
    expect(usablePresets([])).toEqual(["wide"]);
    expect(usablePresets(["wide", "medium", "close"])).toEqual(["wide", "medium", "close"]);
    expect(usablePresets(["close"])).toEqual(["wide", "close"]);
  });
  test("angles keep the rule within the allowed settings, and stay wide when only wide is allowed", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    expect(chooseAngles(ids, "2026-11-27", ["wide"])).toEqual(ids.map(() => "wide"));
    const two = chooseAngles(ids, "2026-11-27", ["wide", "close"]);
    expect(two.every((p) => p === "wide" || p === "close")).toBe(true);
    expect(anglesFollowRule(two)).toBe(true);
  });
});

describe("ticker (FR-56, FR-57)", () => {
  const q = (symbol: string, close: number, previous: number) => ({ symbol, close, previous, asOf: "2026-11-26", basis: "previous close" as const });
  test("headlines in story order with prices spread between them, dated, and Not investment advice after each group", () => {
    const items = buildTicker(["One", "Two", "Three"], [q("NVDA", 110, 100), q("MSFT", 99, 100), q("AAPL", 50, 50)]);
    expect(items.map((i) => i.text)).toEqual([
      "One",
      "NVDA 110.00 +10.0% (Nov 26 close)",
      NOT_ADVICE,
      "Two",
      "MSFT 99.00 -1.0% (Nov 26 close)",
      NOT_ADVICE,
      "Three",
      "AAPL 50.00 0.0% (Nov 26 close)",
      NOT_ADVICE,
    ]);
  });
  test("an empty stock list shows headlines only, with no advice note", () => {
    expect(buildTicker(["One", "Two"], []).map((i) => i.text)).toEqual(["One", "Two"]);
  });
  test("delayed prices say so", () => {
    expect(priceText({ ...q("TSLA", 10, 10), basis: "delayed" }).text).toBe("TSLA 10.00 0.0% (delayed, Nov 26)");
  });
  test("symbols are cleaned and limited to 12", () => {
    expect(cleanSymbols("nvda, msft  NVDA").symbols).toEqual(["NVDA", "MSFT"]);
    expect(cleanSymbols("A B C D E F G H I J K L M").problem).toContain("at most 12");
    expect(cleanSymbols("NV DA$").problem).toContain("not stock symbols");
    expect(cleanSymbols("").symbols).toEqual([]);
  });
  test("speed is an even whole number of pixels per frame; text at least 3% of the height", () => {
    for (const s of Object.values(SIZES)) {
      expect(tickerSpeed(s) % 2).toBe(0);
      expect(tickerBar(s).fontPx / s.height).toBeGreaterThanOrEqual(0.03);
    }
  });
});

describe("lower third (FR-55, NFR-12)", () => {
  test("text at least 4% of the picture height, even for a long headline", async () => {
    for (const s of Object.values(SIZES)) {
      const lt = await lowerThirdPng("A very long headline about a company that announced many things at once today in a long event", s);
      expect(lt.fontPx / s.height).toBeGreaterThanOrEqual(LOWER_THIRD_MIN_SHARE);
      expect(lt.box.x + lt.box.w).toBeLessThanOrEqual(s.width);
    }
  });
});

describe("ffmpeg arguments", () => {
  const base = { key: "story-1", out: "/o.mp4", plate: "/p.png", raw: "/r.webm", size: SIZES["1080p"], place: { w: 1536, h: 864, x: 461, y: 216 }, durationSec: 12.5, hasAudio: true };
  test("see-through clips are read with the alpha-keeping decoder and not keyed; green clips are keyed and despilled", () => {
    const t = clipArgs({ ...base, mode: "transparent", rawCodec: "vp9" });
    expect(t.slice(t.indexOf("-c:v"), t.indexOf("-c:v") + 2)).toEqual(["-c:v", "libvpx-vp9"]);
    expect(t.join(" ")).not.toContain("chromakey");
    const g = clipArgs({ ...base, mode: "green", rawCodec: "h264" });
    expect(g.join(" ")).toContain("chromakey=0x00B140");
    expect(g.join(" ")).toContain("despill=type=green");
    expect(g.join(" ")).toContain("afade=t=out");
  });
  test("the ticker is laid over the joined video once, moving by frame number so it never restarts at a cut", () => {
    const a = joinArgs({ out: "/f.mp4", clips: ["/a.mp4", "/b.mp4"], listFile: "/l.txt", size: SIZES["1080p"], ticker: { strip: "/s.png", loopWidth: 5000, y: 999, speed: 4, from: 5, to: 100 } });
    const graph = a[a.indexOf("-filter_complex") + 1]!;
    expect(graph).toContain("x='-mod(n*4,5000)'");
    expect(graph).toContain("between(t,5.00,100.00)");
    expect(a.filter((x) => x === "-f")).toHaveLength(1); // one join, one encode
  });
});
