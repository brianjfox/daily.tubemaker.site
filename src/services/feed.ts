// A small RSS and Atom reader. It replaces rss-parser, whose browser build of Node's events module
// broke the Cloudflare worker at startup; this one uses nothing but strings, so it runs anywhere.

export type ParsedItem = { title: string; link: string; summary: string; date: string };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decode(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** The text of an element's body: CDATA kept as is, everything else with entities decoded. */
function text(body: string) {
  let out = "";
  let rest = body;
  for (;;) {
    const start = rest.indexOf("<![CDATA[");
    if (start < 0) break;
    const end = rest.indexOf("]]>", start + 9);
    if (end < 0) break;
    out += decode(rest.slice(0, start)) + rest.slice(start + 9, end);
    rest = rest.slice(end + 3);
  }
  return (out + decode(rest)).trim();
}

const esc = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The body of the first element named one of names, by its full tag name (prefix included). */
function child(xml: string, ...names: string[]) {
  for (const name of names) {
    const m = new RegExp(`<${esc(name)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(name)}\\s*>`, "i").exec(xml);
    if (m) return text(m[1]!);
  }
  return "";
}

function attr(tag: string, name: string) {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag);
  return m ? decode(m[2] ?? m[3] ?? "") : undefined;
}

/** Atom's link: the rel="alternate" one (or one with no rel), else the first with an href. */
function atomLink(entry: string) {
  const tags = entry.match(/<link\b[^>]*>/gi) || [];
  let first = "";
  for (const tag of tags) {
    const href = attr(tag, "href");
    if (!href) continue;
    const rel = attr(tag, "rel");
    if (!rel || rel === "alternate") return href;
    first ||= href;
  }
  return first;
}

function blocks(xml: string, name: string) {
  return xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>[\\s\\S]*?</${name}\\s*>`, "gi")) || [];
}

/** The items of an RSS 2.0, RSS 1.0 (RDF) or Atom feed. Throws on text that is no feed. */
export function parseFeed(xml: string): ParsedItem[] {
  const body = xml.replace(/<!--[\s\S]*?-->/g, "");
  const items = blocks(body, "item");
  if (items.length) {
    return items.map((item) => ({
      title: child(item, "title"),
      link: child(item, "link") || attr(/<link\b[^>]*>/i.exec(item)?.[0] || "", "href") || child(item, "guid"),
      summary: child(item, "description", "content:encoded", "summary", "content"),
      date: child(item, "pubDate", "dc:date", "published", "updated"),
    }));
  }
  const entries = blocks(body, "entry");
  if (entries.length || /<feed[\s>]/i.test(body)) {
    return entries.map((entry) => ({
      title: child(entry, "title"),
      link: atomLink(entry),
      summary: child(entry, "summary", "content"),
      date: child(entry, "published", "updated"),
    }));
  }
  if (/<(rss|rdf:RDF|channel)[\s>]/i.test(body)) return [];
  throw new Error("Feed not recognized as RSS or Atom");
}
