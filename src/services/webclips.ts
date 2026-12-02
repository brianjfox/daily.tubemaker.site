// Video clips found by searching the web, for shows that switch this on (a show's Settings tab,
// Look). Venice's search service (its key is saved in Settings) finds pages for a story's search
// phrase; yt-dlp, a free program the app downloads into its data folder, reads what video each page
// holds (length, preview picture, maker, licence) and later downloads the chosen one.
//
// A show chooses which sites video may be taken from: "reuse" keeps only video that says it may be
// reused (public domain, CC0 or Creative Commons Attribution, or a site that publishes only such
// video); "any" takes video from any site, which leaves the question of rights to the owner.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { config, log } from "../config";
import { PlainError, TransientError, withRetry } from "../retry";
import { store } from "../store";
import { PROVIDERS } from "./ai-providers";
import { FOOTAGE_RESULTS, MAX_VIDEO_BYTES, MIN_CLIP_SECONDS } from "./footage";
import type { FootageCandidate, WebClipMode } from "./types";

/** Web videos longer than this are not considered (the whole file is downloaded to find its best part). */
export const MAX_WEB_SECONDS = 600;
/** How many found pages are looked into per search, and how many at once. */
export const WEB_PAGES = 10;
const POOL = 4;

/** Sites that publish only video free to reuse (public domain or a free licence of their own). */
export const REUSE_SITES = ["commons.wikimedia.org", "nasa.gov", "dvidshub.net", "noaa.gov", "usgs.gov", "pexels.com", "pixabay.com", "coverr.co", "mixkit.co"];

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};
const onSite = (host: string, sites: string[]) => sites.some((s) => host === s || host.endsWith(`.${s}`));

/**
 * Whether a video may be reused, going by what its page says: a site that publishes only such video,
 * or a licence of public domain, CC0 or Creative Commons Attribution (with or without ShareAlike).
 * Licences that forbid commercial use or changes (NC, ND) do not count: the clip is cut and shown
 * in a video that may earn money.
 */
export function reuseAllowed(host: string, license?: string): boolean {
  if (onSite(host, REUSE_SITES)) return true;
  const l = (license ?? "").toLowerCase();
  if (!l || /non-?commercial|no-?deriv|\bnc\b|\bnd\b|by-nc|by-nd|-nc-|-nd\b/.test(l)) return false;
  return /public domain|publicdomain|cc0|creative commons attribution|creativecommons\.org\/licenses\/by(-sa)?\/|\bcc[- ]by\b/.test(l);
}

/** The searches made for a phrase: for "reuse", aimed at sites and licences that allow reuse. */
export function webQueries(term: string, mode: WebClipMode): string[] {
  const t = term.trim().slice(0, 100);
  if (mode === "reuse")
    return [`${t} video (site:commons.wikimedia.org OR site:nasa.gov OR site:dvidshub.net OR site:archive.org)`, `${t} creative commons video site:youtube.com`];
  // A general search finds few pages that are one video, so the video sites are asked for by name.
  return [`${t} video`, `${t} site:dailymotion.com`, `${t} site:youtube.com`];
}

/** Sites whose pages are search results or shops for stock video, never one video that can be read. */
const NOT_VIDEO_SITES = ["gettyimages.com", "istockphoto.com", "shutterstock.com", "stock.adobe.com", "vecteezy.com", "freepik.com", "magnific.com", "storyblocks.com", "pond5.com", "envato.com", "depositphotos.com", "dreamstime.com", "alamy.com"];

const SITE_NAMES: Record<string, string> = { "youtube.com": "YouTube", "youtu.be": "YouTube", "vimeo.com": "Vimeo", "tiktok.com": "TikTok", "instagram.com": "Instagram", "facebook.com": "Facebook", "x.com": "X", "twitter.com": "X" };
/** The site's main name, for messages: "YouTube" for www.youtube.com, else its host. */
export const siteName = (host: string) => Object.entries(SITE_NAMES).find(([h]) => host === h || host.endsWith(`.${h}`))?.[1] ?? host;

/** Whether yt-dlp's complaint means the site turns this server away (it wants a sign-in or takes it for a robot). */
export const refusedServer = (err: string) => /sign in to confirm|not a bot|only works when logged-in|log ?in required|login required|use --cookies/i.test(err);

/**
 * Sites that turned this server away, and until when they are left alone: asking again only costs
 * time, and the answer changes only when the server gets a way in (see the README).
 */
const refused = new Map<string, number>();
const REFUSED_MS = 6 * 3600_000;
export const isRefused = (host: string) => {
  const name = siteName(host);
  const until = refused.get(name);
  if (until && until < Date.now()) refused.delete(name);
  return refused.has(name);
};
/** Sites that turned the proxy away too. */
const proxyRefused = new Map<string, number>();
const isProxyRefused = (host: string) => {
  const name = siteName(host);
  const until = proxyRefused.get(name);
  if (until && until < Date.now()) proxyRefused.delete(name);
  return proxyRefused.has(name);
};
export const forgetRefusals = () => (refused.clear(), proxyRefused.clear());
/** The proxy from Settings, for sites that turn this server away; "" when none is set. */
const proxyAddress = async () => (await store.settings()).videoProxy ?? "";
/** A proxy address without its name and password, for messages and the log. */
export const proxyName = (proxy: string) => proxy.replace(/\/\/[^@/]*@/, "//");
/** Whether yt-dlp's complaint means the proxy itself could not be reached or would not serve. */
export const proxyFailed = (err: string) => /proxy|socks|connection refused|\[Errno 111\]/i.test(err);
/** The site that refused: YouTube when the page only embeds a YouTube video, else the page's own site. */
export const refuser = (err: string, pageUrl: string) => (/\[youtube(:\w+)?\]/i.test(err) ? "youtube.com" : hostOf(pageUrl));
/** Why a site's videos were left out, for the owner. YouTube's sign-in is a viewer's, which the publishing connection is not. */
export function refusalNote(site: string, n: number, viaProxy = false): string {
  const what = `so the ${n === 1 ? "video" : `${n} videos`} found there could not be used`;
  if (viaProxy) return `${site} turns away both this server and the video proxy set in Settings, ${what}`;
  if (site === "YouTube")
    return `YouTube will not let this server watch its videos: it takes the server for a robot and asks for a viewer's sign-in. The app's YouTube connection does not count for this, because it only allows publishing to your channel, ${what}`;
  return `${site} turns this server away (it asks for a sign-in), ${what}`;
}

/** Pages that cannot be one video: search pages, channels, playlists and the like. */
export function maybeVideoPage(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  const host = hostOf(url);
  if (!host || onSite(host, NOT_VIDEO_SITES)) return false;
  let path = "";
  try {
    path = new URL(url).pathname;
  } catch {
    return false;
  }
  if (onSite(host, ["youtube.com"])) return /^\/(watch|shorts\/|embed\/)/.test(path);
  if (onSite(host, ["dailymotion.com"])) return path.startsWith("/video/");
  if (onSite(host, ["vimeo.com"])) return /^\/\d+/.test(path);
  if (onSite(host, ["pexels.com", "pixabay.com"])) return /^\/(video|videos)\/[^/]+-\d+\/?$/.test(path);
  if (onSite(host, ["commons.wikimedia.org"])) return /\/wiki\/File:.+\.(webm|ogv|mp4|mov)$/i.test(decodeURIComponent(path));
  if (onSite(host, ["archive.org"])) return path.startsWith("/details/");
  return !/\/(search|results|playlist|channel|user|tag|tags|category|login)(\/|$)/i.test(path) && path !== "/";
}

const idOf = (url: string) => createHash("sha256").update(url).digest("hex").slice(0, 16);
const clean = (v: unknown, max = 120) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** yt-dlp's description of a page's video as a candidate, or undefined when it is no use (a list, a live stream, too short or long). */
export function candidateFrom(meta: any, pageUrl: string): FootageCandidate | undefined {
  if (!meta || typeof meta !== "object" || meta._type === "playlist" || meta.is_live || meta.live_status === "is_live" || meta.live_status === "is_upcoming") return undefined;
  const seconds = Number(meta.duration);
  if (!(seconds >= MIN_CLIP_SECONDS && seconds <= MAX_WEB_SECONDS)) return undefined;
  if (Number(meta.age_limit) >= 18) return undefined;
  const url = clean(meta.webpage_url, 500) || pageUrl;
  if (!/^https?:\/\//i.test(url)) return undefined;
  const site = hostOf(url);
  const preview = clean(meta.thumbnail, 1000);
  const width = Number(meta.width) || undefined;
  const height = Number(meta.height) || undefined;
  const license = clean(meta.license, 200);
  return {
    provider: "web",
    id: idOf(url),
    kind: "video",
    url,
    pageUrl: url,
    ...(/^https?:\/\//i.test(preview) ? { preview } : {}),
    credit: clean(meta.uploader) || clean(meta.channel) || clean(meta.creator) || site,
    title: clean(meta.title, 160),
    site,
    ...(license ? { license } : {}),
    seconds,
    ...(width && height ? { width, height } : {}),
  };
}

// ---------- yt-dlp ----------

const YTDLP_RELEASE = "https://github.com/yt-dlp/yt-dlp/releases/latest/download";
/** Sites change often and yt-dlp follows them, so the app's own copy is fetched again when it is this old. */
const YTDLP_MAX_AGE_MS = 14 * 86400_000;
const ownCopy = () => resolve(config.dataDir, "tools", "yt-dlp", "yt-dlp");
const assetName = () => (process.platform !== "linux" ? undefined : process.arch === "x64" ? "yt-dlp_linux" : process.arch === "arm64" ? "yt-dlp_linux_aarch64" : undefined);

async function fetchOwnCopy(asset: string): Promise<void> {
  const path = ownCopy();
  mkdirSync(dirname(path), { recursive: true });
  const sums = await fetch(`${YTDLP_RELEASE}/SHA2-256SUMS`, { signal: AbortSignal.timeout(30_000), redirect: "follow" });
  if (!sums.ok) throw new Error(`the list of checksums answered ${sums.status}`);
  const want = (await sums.text()).split("\n").map((l) => l.trim().split(/\s+/)).find((p) => p[1] === asset)?.[0];
  if (!want) throw new Error("the list of checksums does not name the program");
  const res = await fetch(`${YTDLP_RELEASE}/${asset}`, { signal: AbortSignal.timeout(120_000), redirect: "follow" });
  if (!res.ok) throw new Error(`the download answered ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const got = createHash("sha256").update(bytes).digest("hex");
  if (got !== want.toLowerCase()) throw new Error("the download does not match its checksum");
  const part = `${path}.part`;
  await Bun.write(part, bytes);
  chmodSync(part, 0o755);
  renameSync(part, path);
  log.info(`yt-dlp downloaded into ${dirname(path)} (${Math.round(bytes.byteLength / 1048576)} MB, checksum checked)`);
}

let fetching: Promise<void> | undefined;

/**
 * The yt-dlp to run: YTDLP_PATH when set, then the app's own copy (downloaded on first use on a
 * Linux server and again every two weeks, checked against the release's checksums), then one
 * installed on the system. Throws a plain message when there is none.
 */
export async function ytdlpPath(): Promise<string> {
  if (process.env.YTDLP_PATH) return process.env.YTDLP_PATH;
  const own = ownCopy();
  const asset = assetName();
  const has = existsSync(own);
  if (asset && process.env.YTDLP_AUTO_INSTALL !== "0" && (!has || Date.now() - statSync(own).mtimeMs > YTDLP_MAX_AGE_MS)) {
    fetching ??= fetchOwnCopy(asset).finally(() => (fetching = undefined));
    try {
      await fetching;
    } catch (e) {
      log.info(`yt-dlp could not be downloaded (${(e as Error).message})${has ? "; the older copy is used" : ""}`);
    }
  }
  if (existsSync(own)) return own;
  const system = Bun.which("yt-dlp");
  if (system) return system;
  throw new PlainError(
    asset
      ? "The program that downloads web video (yt-dlp) could not be downloaded from GitHub. It is tried again with the next search."
      : "Web video needs the program yt-dlp, which the app downloads by itself only on a Linux server. Install yt-dlp on this machine, or set YTDLP_PATH.",
    "setup",
  );
}

async function run(args: string[], timeoutMs: number): Promise<{ code: number | null; out: string; err: string }> {
  const bin = await ytdlpPath();
  const proc = Bun.spawn([bin, ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  try {
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code: proc.signalCode ? null : code, out, err };
  } finally {
    clearTimeout(timer);
  }
}

/** yt-dlp's last line of complaint, in plain words. */
function why(err: string): string {
  const line = err.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("ERROR")).pop() ?? err.trim().split("\n").pop() ?? "";
  if (refusedServer(line) || /429|rate.?limit/i.test(line)) return "the site refused the download from this server (it asks for a sign-in or limits requests)";
  if (/private|members-only|login required|age/i.test(line)) return "the video is not open to everyone";
  if (/unsupported url|no video|unable to extract/i.test(line)) return "no video could be read from the page";
  return line.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?(\S+:\s*)?/, "").replace(/\.$/, "").slice(0, 160) || "no reason given";
}

type Reached = { r: { code: number | null; out: string; err: string }; refused?: string; proxyDown?: boolean };

/**
 * Run yt-dlp for a page: straight from this server, and when the site turns the server away and
 * Settings has a video proxy, again through the proxy. A site known to turn the server away is
 * asked through the proxy at once. "refused" names the site when no way in worked.
 */
async function reach(args: string[], pageUrl: string, timeoutMs: number): Promise<Reached> {
  const proxy = await proxyAddress();
  if (!(proxy && isRefused(hostOf(pageUrl)))) {
    const r = await run(args, timeoutMs);
    if (r.code === 0 || !refusedServer(r.err)) return { r };
    const site = refuser(r.err, pageUrl);
    refused.set(siteName(site), Date.now() + REFUSED_MS);
    log.info(`web video: ${siteName(site)} turned this server away (it asks for a viewer's sign-in)${proxy ? "; asking through the video proxy" : ""}`);
    if (!proxy || isProxyRefused(site)) return { r, refused: site };
  } else if (isProxyRefused(hostOf(pageUrl))) return { r: { code: 1, out: "", err: "" }, refused: hostOf(pageUrl) };
  const r = await run(["--proxy", proxy, ...args], timeoutMs);
  if (r.code === 0) return { r };
  if (refusedServer(r.err)) {
    const site = refuser(r.err, pageUrl);
    proxyRefused.set(siteName(site), Date.now() + REFUSED_MS);
    log.info(`web video: ${siteName(site)} turned the video proxy away too`);
    return { r, refused: site };
  }
  if (proxyFailed(r.err)) {
    log.info(`web video: the video proxy ${proxyName(proxy)} did not work: ${r.err.trim().split("\n").pop()?.slice(0, 200) ?? ""}`);
    return { r, proxyDown: true };
  }
  return { r };
}

/** What video a page holds; nothing when yt-dlp finds none it can read, and "refused" when the site turns this server away. */
async function describe(pageUrl: string): Promise<{ c?: FootageCandidate; refused?: string; proxyDown?: boolean }> {
  try {
    const { r, refused, proxyDown } = await reach(["--dump-single-json", "--no-playlist", "--skip-download", "--no-warnings", "--socket-timeout", "15", "--", pageUrl], pageUrl, 30_000);
    if (refused || proxyDown) return { refused, proxyDown };
    if (r.code !== 0) return {};
    const c = candidateFrom(JSON.parse(r.out), pageUrl);
    return c ? { c } : {};
  } catch (e) {
    if (e instanceof PlainError) throw e;
    return {};
  }
}

// ---------- Venice's search ----------

async function veniceSearch(query: string): Promise<string[]> {
  const info = PROVIDERS.venice;
  const key = await store.secret(info.secret);
  if (!key) throw new PlainError("No Venice key is saved, so the web cannot be searched for video. Add it in Settings.", "auth");
  let res: Response;
  try {
    res = await fetch(`${info.baseUrl()}/augment/search`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ query: query.slice(0, 400), limit: 10 }),
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    throw new TransientError("Venice's web search did not answer");
  }
  if (res.status === 429) throw new PlainError("Venice is limiting web searches for now (429).", "limit");
  if (res.status >= 500) throw new TransientError(`Venice's web search answered ${res.status}`);
  if (res.status === 401 || res.status === 403) throw new PlainError("Venice refused the key for its web search. Check it in Settings.", "auth");
  if (res.status === 402) throw new PlainError("Venice says the account has no credit left for web searches (402).", "auth");
  if (!res.ok) throw new PlainError(`Venice's web search rejected the request (${res.status}).`);
  let body: any;
  try {
    body = await res.json();
  } catch {
    throw new PlainError("Venice's web search answered with something unreadable.");
  }
  return (Array.isArray(body?.results) ? body.results : []).map((r: any) => String(r?.url ?? "")).filter(Boolean);
}

const CACHE_MS = 20 * 60_000;
type Found = { list: FootageCandidate[]; notes: string[] };
const found = new Map<string, { at: number } & Found>();

/** Whether web video can be searched now: "" when it can, or why not. */
export async function webReady(): Promise<string> {
  if (!(await store.secret(PROVIDERS.venice.secret))) return "The web is not searched for video: no Venice key is saved. Add it in Settings.";
  return "";
}

/**
 * Videos on the web for a search phrase. A search is kept for 20 minutes, so looking at a story's
 * options and then choosing one costs one search, not two.
 */
export async function webSearch(term: string, mode: WebClipMode): Promise<Found> {
  const proxy = await proxyAddress();
  /** A site no way leads into now: it turned the server away, and there is no proxy or it turned that away too. */
  const shut = (host: string) => isRefused(host) && (!proxy || isProxyRefused(host));
  const k = `${mode}|${proxy ? "proxy" : ""}|${term.trim().toLowerCase()}`;
  const kept = found.get(k);
  if (kept && Date.now() - kept.at < CACHE_MS) return { list: kept.list, notes: kept.notes };
  await ytdlpPath();
  const pages: string[] = [];
  let problem: unknown;
  for (const q of webQueries(term, mode)) {
    // A search aimed at a site that turns this server away would only cost money.
    const aimed = /site:(youtube\.com|vimeo\.com)\s*$/.exec(q)?.[1];
    if (aimed && shut(aimed)) continue;
    try {
      for (const u of await withRetry("Venice's web search", () => veniceSearch(q), 2)) if (maybeVideoPage(u) && !pages.includes(u)) pages.push(u);
    } catch (e) {
      problem = e;
    }
  }
  if (!pages.length && problem) throw problem;
  const out: FootageCandidate[] = [];
  /** How many found videos were on each site that turned this server away. */
  const turnedAway = new Map<string, number>();
  const count = (host: string) => turnedAway.set(siteName(host), (turnedAway.get(siteName(host)) ?? 0) + 1);
  const look: string[] = [];
  let proxyDown = false;
  for (const u of pages) {
    if (shut(hostOf(u))) count(hostOf(u));
    else if (look.length < WEB_PAGES) look.push(u);
  }
  for (let i = 0; i < look.length && out.length < FOOTAGE_RESULTS; i += POOL) {
    const batch = look.slice(i, i + POOL).filter((u) => (shut(hostOf(u)) ? (count(hostOf(u)), false) : true));
    const got = await Promise.all(batch.map(describe));
    got.forEach((g, j) => {
      const host = g.refused ?? hostOf(batch[j]!);
      if (g.refused) count(host);
      if (g.proxyDown) proxyDown = true;
      const c = g.c;
      if (c && !out.some((x) => x.id === c.id) && (mode === "any" || reuseAllowed(c.site ?? "", c.license))) out.push(c);
    });
  }
  const notes = [...turnedAway].map(([site, n]) => refusalNote(site, n, Boolean(proxy)));
  if (proxyDown) notes.push(`The video proxy set in Settings (${proxyName(proxy)}) did not answer or did not work, so videos on sites that turn this server away could not be used`);
  const list = out.slice(0, FOOTAGE_RESULTS);
  if (found.size > 60) found.clear();
  found.set(k, { at: Date.now(), list, notes });
  return { list, notes };
}

/** Download a page's video to a file: an MP4 no larger than full HD when the site offers one. */
export async function webDownload(pageUrl: string, path: string): Promise<void> {
  if (!/^https?:\/\//i.test(pageUrl)) throw new PlainError("The video's address is not a web address.");
  rmSync(path, { force: true });
  const ffmpegDir = config.ffmpeg.includes("/") ? ["--ffmpeg-location", dirname(config.ffmpeg)] : [];
  const { r, proxyDown } = await reach(
    ["--no-playlist", "--no-warnings", "--no-progress", "--no-part", "--force-overwrites", "--socket-timeout", "20", "--max-filesize", `${Math.round(MAX_VIDEO_BYTES / 1048576)}M`, "-f", "bv*[height<=1080][ext=mp4]/bv*[height<=1080]/b[height<=1080]/b", ...ffmpegDir, "-o", path, "--", pageUrl],
    pageUrl,
    240_000,
  );
  if (r.code === null) throw new PlainError("The web video took too long to download.");
  if (proxyDown) throw new PlainError("The web video could not be downloaded: the video proxy set in Settings did not answer or did not work.");
  if (r.code !== 0) throw new PlainError(`The web video could not be downloaded: ${why(r.err)}.`);
  if (!existsSync(path)) throw new PlainError(`The web video is more than the ${Math.round(MAX_VIDEO_BYTES / 1048576)} MB allowed.`);
  if (statSync(path).size < 1000) {
    rmSync(path, { force: true });
    throw new PlainError("The web video came back empty.");
  }
}
