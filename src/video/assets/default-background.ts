/*
 * The built-in background: a drawn placeholder of a modern wood-and-glass room with floor-to-ceiling
 * windows onto an autumn rock garden. It stands in for the owner's own photo of that room, which is
 * uploaded once in Settings (Video look > Background) and then used for every video.
 *
 * To ship a different built-in room, replace DEFAULT_BACKGROUND_SVG with any 1920 by 1080 SVG; a
 * photo can be wrapped as <image href="data:image/jpeg;base64,..." width="1920" height="1080"/>.
 */
export const DEFAULT_BACKGROUND_SIZE = { width: 1920, height: 1080 };

const maple = (cx: number, cy: number, r: number, colors: string[]) =>
  colors
    .map((c, i) => {
      const a = (i / colors.length) * Math.PI * 2;
      return `<circle cx="${Math.round(cx + Math.cos(a) * r * 0.45)}" cy="${Math.round(cy + Math.sin(a) * r * 0.3)}" r="${Math.round(r * 0.62)}" fill="${c}"/>`;
    })
    .join("") + `<rect x="${cx - 7}" y="${cy + r * 0.3}" width="14" height="${Math.round(r * 1.3)}" fill="#4a3426"/>`;

const rock = (cx: number, cy: number, rx: number, ry: number) =>
  `<ellipse cx="${cx}" cy="${cy + ry * 0.75}" rx="${rx * 1.6}" ry="${ry * 0.55}" fill="none" stroke="#b8b2a6" stroke-width="3"/>` +
  `<ellipse cx="${cx}" cy="${cy + ry * 0.75}" rx="${rx * 2}" ry="${ry * 0.75}" fill="none" stroke="#b8b2a6" stroke-width="3"/>` +
  `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="#5d5a55"/>` +
  `<ellipse cx="${cx - rx * 0.25}" cy="${cy - ry * 0.35}" rx="${rx * 0.55}" ry="${ry * 0.4}" fill="#77736b"/>` +
  `<ellipse cx="${cx}" cy="${cy + ry * 0.7}" rx="${rx * 1.05}" ry="${ry * 0.3}" fill="#5f7340" opacity="0.8"/>`;

const rake = Array.from({ length: 9 }, (_, i) => {
  const y = 655 + i * 24;
  return `<path d="M260 ${y} Q 960 ${y - 14} 1660 ${y}" fill="none" stroke="#c9c3b6" stroke-width="3"/>`;
}).join("");

const mullions = [260, 540, 820, 1100, 1380, 1660]
  .map((x) => `<rect x="${x - 9}" y="90" width="18" height="770" fill="#2b2420"/>`)
  .join("");

const planks = Array.from({ length: 9 }, (_, i) => `<line x1="0" y1="${872 + i * 24}" x2="1920" y2="${872 + i * 24}" stroke="#7c5634" stroke-width="2"/>`).join("");
const wallGrain = (x0: number) =>
  Array.from({ length: 7 }, (_, i) => `<line x1="${x0 + 18 + i * 36}" y1="90" x2="${x0 + 18 + i * 36}" y2="860" stroke="#8a5f3a" stroke-width="3" opacity="0.6"/>`).join("");
const ceiling = Array.from({ length: 48 }, (_, i) => `<rect x="${i * 40 + 6}" y="0" width="28" height="90" fill="#6e4a2e"/>`).join("");

export const DEFAULT_BACKGROUND_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#dfe7ea"/><stop offset="1" stop-color="#f3e6d2"/></linearGradient>
  <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a7764a"/><stop offset="1" stop-color="#6f4a2c"/></linearGradient>
  <linearGradient id="wall" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#9b6a40"/><stop offset="1" stop-color="#b47e4e"/></linearGradient>
  <linearGradient id="glare" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity="0"/><stop offset="0.5" stop-color="#ffffff" stop-opacity="0.18"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></linearGradient>
</defs>
<rect width="1920" height="1080" fill="#3a2a1f"/>
<rect x="260" y="90" width="1400" height="770" fill="url(#sky)"/>
<path d="M260 470 Q 520 400 760 450 T 1240 430 T 1660 455 L 1660 600 L 260 600 Z" fill="#7d8a5a"/>
${maple(380, 430, 120, ["#b8401f", "#d2602a", "#9e2f1c", "#e08a2e"])}
${maple(640, 400, 140, ["#e08a2e", "#c9531f", "#f0b03c", "#b8401f"])}
${maple(1010, 420, 110, ["#9e2f1c", "#c9531f", "#d97a2b"])}
${maple(1290, 395, 150, ["#d2602a", "#f0b03c", "#b8401f", "#e5952f"])}
${maple(1560, 430, 115, ["#c9531f", "#9e2f1c", "#e08a2e"])}
<rect x="260" y="585" width="1400" height="40" fill="#8f877a"/>
<rect x="260" y="625" width="1400" height="235" fill="#ddd7cb"/>
${rake}
${rock(520, 715, 70, 38)}${rock(930, 760, 95, 50)}${rock(1080, 700, 45, 26)}${rock(1440, 740, 80, 42)}
<rect x="260" y="90" width="1400" height="770" fill="url(#glare)"/>
${mullions}
<rect x="251" y="845" width="1418" height="18" fill="#2b2420"/>
<rect x="0" y="90" width="260" height="770" fill="url(#wall)"/>${wallGrain(0)}
<rect x="1660" y="90" width="260" height="770" fill="url(#wall)"/>${wallGrain(1660)}
<rect x="0" y="0" width="1920" height="90" fill="#4f3522"/>${ceiling}
<rect x="0" y="860" width="1920" height="220" fill="url(#floor)"/>${planks}
<rect x="260" y="866" width="1400" height="60" fill="#ffffff" opacity="0.07"/>
<text x="1896" y="1062" text-anchor="end" font-family="Roboto" font-size="22" fill="#ffffff" fill-opacity="0.55">Placeholder room: upload your own in Settings</text>
</svg>`;
