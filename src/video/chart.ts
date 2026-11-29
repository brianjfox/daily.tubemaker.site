import type { PriceSeries } from "../services/types";
import { ACCENT, esc, MIN_FONT, PAD, panel, panelRect, textEl } from "./card";

export const CHART_SIZES = { title: 54, change: MIN_FONT, range: MIN_FONT, note: MIN_FONT };

const money = (n: number) => `$${n >= 1000 ? n.toLocaleString("en-US", { maximumFractionDigits: 0 }) : n.toFixed(2)}`;
const shortDate = (d: string, year = false) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });

/** What the chart says, worked out apart from the drawing so a test can check it. */
export function chartFacts(series: PriceSeries) {
  const pts = [...series.closes].sort((a, b) => a.date.localeCompare(b.date));
  if (pts.length < 2) throw new Error("not enough prices for a chart");
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const change = ((last.close - first.close) / first.close) * 100;
  return {
    points: pts,
    latest: money(last.close),
    change: `${change >= 0 ? "+" : ""}${change.toFixed(1)}%`,
    up: change >= 0,
    range: `${shortDate(first.date)} - ${shortDate(last.date, true)}`,
  };
}

/** A stock chart: ticker and latest price, change over the range, the price line, the range and the note. */
export function chartSvg(series: PriceSeries): string {
  const f = chartFacts(series);
  const p = panel();
  const left = p.x + PAD + 10;
  const width = p.w - PAD * 2 - 10;
  const color = f.up ? "#4cd07d" : "#ff6b6b";
  let y = p.y + PAD + CHART_SIZES.title - 6;
  let out = panelRect();
  out += textEl(left, y, CHART_SIZES.title, "#ffffff", `${series.ticker}  ${f.latest}`);
  y += 12 + CHART_SIZES.change;
  out += textEl(left, y, CHART_SIZES.change, color, `${f.change} over the range`);
  const top = y + 16;
  const height = 124;
  const closes = f.points.map((x) => x.close);
  const lo = Math.min(...closes);
  const hi = Math.max(...closes);
  const span = hi - lo || 1;
  const coords = f.points.map((pt, i) => {
    const px = left + (i / (f.points.length - 1)) * width;
    const py = top + height - ((pt.close - lo) / span) * height;
    return `${px.toFixed(1)},${py.toFixed(1)}`;
  });
  out += `<polygon points="${left},${top + height} ${coords.join(" ")} ${left + width},${top + height}" fill="${color}" fill-opacity="0.18"/>`;
  out += `<polyline points="${coords.join(" ")}" fill="none" stroke="${color}" stroke-width="5" stroke-linejoin="round"/>`;
  y = top + height + 14 + CHART_SIZES.range;
  out += textEl(left, y, CHART_SIZES.range, "#d8dee8", f.range);
  y += 8 + CHART_SIZES.note;
  out += textEl(left, y, CHART_SIZES.note, ACCENT, "Not investment advice");
  return `<g data-ticker="${esc(series.ticker)}">${out}</g>`;
}
