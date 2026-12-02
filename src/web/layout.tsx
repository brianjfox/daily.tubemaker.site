import type { Child } from "hono/jsx";
import { STATUS_LABEL, type Status } from "../types";
import { liveNow } from "../golive";

export const CSS = `
:root{--bg:#f6f7f9;--card:#fff;--text:#17202a;--muted:#55606e;--line:#dde2e8;--brand:#1f4fd1;--brand-ink:#fff;--ok:#11703b;--okbg:#e3f5ea;--warn:#8a5300;--warnbg:#fff2d9;--bad:#b42318;--badbg:#fde8e6;--info:#1f4fd1;--infobg:#e7eefc;--radius:10px}
*{box-sizing:border-box}[hidden]{display:none!important}html{-webkit-text-size-adjust:100%}
body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--text)}
a{color:var(--brand)}a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:3px solid #f0b400;outline-offset:2px}
header.top{background:#101828;color:#fff}header.top .in{max-width:1040px;margin:0 auto;padding:12px 16px;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
header.top .brand{font-weight:700;color:#fff;text-decoration:none;margin-right:auto}
header.top nav{display:flex;gap:4px;align-items:center;flex-wrap:wrap}header.top nav a,header.top nav button{display:block;line-height:1.5;color:#d0d5dd;text-decoration:none;padding:6px 10px;border-radius:6px;background:none;border:0;font:inherit;cursor:pointer}
header.top nav a[aria-current=page]{background:#344054;color:#fff}header.top nav a:hover,header.top nav button:hover{color:#fff}
main{max-width:1040px;margin:0 auto;padding:20px 16px 48px}
h1{font-size:1.6rem;margin:0}h2{font-size:1.15rem;margin:0 0 12px}
.head{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:16px}
.sub{color:var(--muted);margin:4px 0 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:16px;margin-bottom:16px}
.btn{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);background:#fff;color:var(--text);padding:8px 14px;border-radius:8px;font:inherit;font-weight:600;cursor:pointer;text-decoration:none;min-height:40px}
.btn.primary{background:var(--brand);border-color:var(--brand);color:var(--brand-ink)}.btn.danger{color:var(--bad);border-color:#f3b8b2}
.btn:hover{filter:brightness(.96)}.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.badge{display:inline-block;padding:2px 10px;border-radius:999px;font-size:.85rem;font-weight:600;white-space:nowrap}
.b-ok{background:var(--okbg);color:var(--ok)}.b-bad{background:var(--badbg);color:var(--bad)}.b-warn{background:var(--warnbg);color:var(--warn)}.b-info{background:var(--infobg);color:var(--info)}.b-muted{background:#eef0f3;color:var(--muted)}
.notice{border-radius:var(--radius);padding:12px 14px;margin-bottom:16px;border:1px solid}
.notice.ok{background:var(--okbg);color:var(--ok);border-color:#b6e2c6}.notice.err{background:var(--badbg);color:var(--bad);border-color:#f3b8b2}.notice.warn{background:var(--warnbg);color:var(--warn);border-color:#f2d39a}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:10px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:.85rem;color:var(--muted);font-weight:600}
td.num{white-space:nowrap}
@media (max-width:640px){table.list thead{display:none}table.list tr{display:block;border-bottom:1px solid var(--line);padding:8px 0}table.list td{display:flex;justify-content:space-between;gap:12px;border:0;padding:4px 0}table.list td::before{content:attr(data-label);color:var(--muted);font-size:.85rem}}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px}
label{display:block;font-weight:600;margin:12px 0 4px}.hint{color:var(--muted);font-size:.9rem;font-weight:400;margin:2px 0 0}
input[type=text],input[type=password],input[type=time],input[type=number],input[type=email],select,textarea{width:100%;padding:9px 10px;border:1px solid #b8c0cc;border-radius:8px;font:inherit;background:#fff;color:var(--text)}
textarea{min-height:120px}.check{display:flex;gap:8px;align-items:center;font-weight:600;margin-top:12px}.check input{width:20px;height:20px}
.script{white-space:pre-wrap;line-height:1.7;max-height:480px;overflow:auto}
ol.steps{list-style:none;padding:0;margin:0}ol.steps li{display:flex;gap:12px;padding:6px 0;border-bottom:1px dashed var(--line)}ol.steps time{color:var(--muted);min-width:150px;font-size:.9rem}
.muted{color:var(--muted)}.small{font-size:.9rem}video{width:100%;border-radius:8px;background:#000}
dl.kv{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:0}dl.kv dt{color:var(--muted)}dl.kv dd{margin:0}
.skip{position:absolute;left:-999px}.skip:focus{left:8px;top:8px;background:#fff;padding:8px;z-index:9}
pre.desc{white-space:pre-wrap;font:inherit;margin:0}
img.still{display:block;width:100%;height:auto;border-radius:8px;border:1px solid var(--line);background:#222}
.frame{position:relative}.frame img.overlay{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.45;border-radius:8px}
.stills{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}
.avatars{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px;max-height:420px;overflow:auto}
label.avatar{display:flex;flex-direction:column;align-items:center;gap:4px;font-weight:400;margin:0;padding:8px;border:1px solid var(--line);border-radius:8px;text-align:center;cursor:pointer}
label.avatar img{border-radius:50%;object-fit:cover}label.avatar:has(input:checked){border-color:var(--brand);background:var(--infobg)}
h3{font-size:1rem;margin:16px 0 6px}
.ctx{position:fixed;z-index:20;min-width:180px;background:#fff;border:1px solid var(--line);border-radius:8px;box-shadow:0 6px 24px rgba(16,24,40,.18);padding:4px}.ctx a{display:block;padding:8px 12px;border-radius:6px;color:var(--bad);text-decoration:none;font-weight:600}.ctx a:hover,.ctx a:focus{background:var(--badbg)}.ctx form{margin:0}.ctx button{display:block;width:100%;text-align:left;padding:8px 12px;border:0;border-radius:6px;background:none;color:var(--text);font:inherit;font-weight:600;cursor:pointer}.ctx button:hover,.ctx button:focus{background:var(--infobg)}.ctx button:disabled{color:var(--muted);opacity:.55;cursor:not-allowed;background:none}
.golive-banner{background:var(--warnbg);color:var(--warn);border-bottom:1px solid #f2d39a;padding:10px 16px;text-align:center}.golive-banner a{color:var(--warn);font-weight:700}
nav.tabs{display:flex;gap:4px;flex-wrap:wrap;border-bottom:1px solid var(--line);margin:0 0 16px}nav.tabs a{padding:8px 14px;text-decoration:none;color:var(--muted);font-weight:600;border-bottom:3px solid transparent;margin-bottom:-1px}nav.tabs a:hover{color:var(--text)}nav.tabs a[aria-current=page]{color:var(--brand);border-bottom-color:var(--brand)}
.latest{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:16px;margin-bottom:16px}.latest .card{margin:0;display:flex;flex-direction:column;gap:6px}.latest img.thumb{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:8px;background:#222;display:block}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:16px;margin-bottom:16px}
a.tile{position:relative;display:block;aspect-ratio:16/9;border-radius:var(--radius);overflow:hidden;background:#222;border:1px solid var(--line);color:#fff;text-decoration:none}a.tile:hover{filter:brightness(1.08)}
a.tile img.bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}a.tile img.who{position:absolute;left:50%;top:42%;height:58%;aspect-ratio:1;transform:translate(-50%,-50%);border-radius:50%;object-fit:cover;border:3px solid #fff;box-shadow:0 4px 18px rgba(0,0,0,.45);background:#333}
a.tile .cap{position:absolute;left:0;right:0;bottom:0;padding:28px 12px 10px;background:linear-gradient(transparent,rgba(0,0,0,.8));display:flex;gap:8px;align-items:center;justify-content:space-between}a.tile .cap strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:#fff}.seg a{padding:6px 12px;text-decoration:none;color:var(--text);font-weight:600}.seg a[aria-current=true]{background:var(--brand);color:var(--brand-ink)}
.src-head{display:flex;gap:12px;align-items:flex-start;justify-content:space-between;flex-wrap:wrap}
.chips{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0 0}.chip{display:inline-flex;align-items:center;min-height:36px;padding:0 14px;border:1.5px solid var(--line);border-radius:999px;background:#fff;color:var(--text);font:600 .8125rem/1 inherit;font-family:inherit;white-space:nowrap;cursor:pointer}.chip[aria-pressed=true]{border-color:var(--brand);background:var(--brand);color:var(--brand-ink)}
.pill{display:inline-flex;align-items:center;min-height:28px;padding:0 12px;border-radius:999px;background:#eef0f3;color:var(--muted);font-size:.8125rem;font-weight:600;white-space:nowrap}.pill.accent{background:var(--infobg);color:var(--info)}
.cards-2{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-items:start;margin-top:16px}@media (min-width:768px){.cards-2{grid-template-columns:repeat(2,minmax(0,1fr))}}
.rec{min-width:0;padding:16px 20px;border:1px solid var(--line);border-radius:var(--radius);background:#fff}.rec>.row{justify-content:space-between;margin-bottom:8px}.rec h3{margin:0;font-size:1.05rem}button.group-toggle{font:inherit;font-weight:700;color:var(--text);background:none;border:0;padding:4px 6px;margin:-4px -6px;border-radius:6px;cursor:pointer;text-align:left}button.group-toggle:hover{background:var(--infobg);color:var(--brand)}
ul.rows{margin:0;padding:0;list-style:none}.row-item{display:flex;flex-wrap:wrap;align-items:center;gap:12px;min-height:64px;padding:10px 0;border-top:1px solid var(--line)}.row-item:first-child{border-top:0}.row-item .grow{flex:1;min-width:0}.row-item .grow .name{font-weight:600}.row-item .grow .muted{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row-item details{display:contents}.row-item details>summary{list-style:none;cursor:pointer;color:var(--brand);font-weight:600;font-size:.9rem;padding:6px 8px;border-radius:6px}.row-item details>summary::-webkit-details-marker{display:none}.row-item details>.edit{flex-basis:100%;order:9;padding:0 0 6px 56px}.row-item details>.edit label{margin-top:6px}
.srctile{display:grid;flex:none;place-items:center;width:44px;height:44px;border-radius:10px;font-weight:700;font-size:1.05rem;background:#eef0f3;color:var(--muted)}.t-news{background:#e7eefc;color:#1f4fd1}.t-science{background:#e3f5ea;color:#11703b}.t-technology{background:#e0f2fe;color:#075985}.t-business{background:#fff2d9;color:#8a5300}.t-health{background:#ffe4ea;color:#a3123a}.t-culture{background:#efe7fd;color:#5b21b6}.t-sport{background:#d9f5f0;color:#0f6b5c}
input.switch{appearance:none;-webkit-appearance:none;flex:none;display:inline-flex;width:52px;height:32px;margin:0;padding:3px;border-radius:999px;background:#c5ccd6;cursor:pointer;transition:background-color .12s ease-out}input.switch::before{content:"";width:26px;height:26px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .12s ease-out}input.switch:checked{background:var(--brand)}input.switch:checked::before{transform:translateX(20px)}
nav.subtabs{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 16px}nav.subtabs a{display:inline-flex;align-items:center;min-height:36px;padding:0 14px;border:1.5px solid var(--line);border-radius:3px;background:#fff;color:var(--text);font-weight:600;font-size:.9rem;text-decoration:none}nav.subtabs a:hover{border-color:var(--brand)}nav.subtabs a[aria-current=page]{border-color:var(--brand);background:var(--brand);color:var(--brand-ink)}
.savebar{position:sticky;bottom:0;z-index:5;background:var(--bg);border-top:1px solid var(--line);padding:12px 0;margin-top:16px}
.count{color:var(--muted);font-size:.85rem;text-align:right}.fixed{background:#f1f4f9;border-left:4px solid var(--brand);padding:8px 12px;border-radius:6px;margin:8px 0}
`;

export function badgeClass(status: Status) {
  if (status === "posted") return "b-ok";
  if (status === "failed") return "b-bad";
  if (status === "needs_attention" || status === "review" || status === "paused") return "b-warn";
  if (status === "skipped" || status === "rejected") return "b-muted";
  return "b-info";
}

export const StatusBadge = ({ status }: { status: Status }) => (
  <span class={`badge ${badgeClass(status)}`} data-testid="status">
    {STATUS_LABEL[status]}
  </span>
);

/**
 * Keeps a page that shows work in progress up to date without loading it again: every few seconds
 * the page is fetched in the background and only the parts of it that differ are changed, so the
 * rest (a playing video, an open list, what is being typed, the scroll position) is left alone.
 * A page asks for this with data-live="seconds" on its main part; when the fetched page no longer
 * has it (the work is done), updating stops. window.patchPage() does one update on request.
 */
export const LIVE_SCRIPT = `
(function () {
  var main = document.getElementById("main"); if (!main || !window.DOMParser || !window.fetch) return;
  function key(n) { return n.nodeType === 1 ? n.getAttribute("data-key") || n.id || "" : ""; }
  function same(a, b) { return a.nodeType === b.nodeType && a.nodeName === b.nodeName && key(a) === key(b); }
  function attrs(live, next) {
    var i, a, details = live.nodeName === "DETAILS";
    for (i = live.attributes.length - 1; i >= 0; i--) {
      a = live.attributes[i];
      // Whether a list is open is the reader's choice, not the page's.
      if (details && a.name === "open") continue;
      if (!next.hasAttribute(a.name)) live.removeAttribute(a.name);
    }
    for (i = 0; i < next.attributes.length; i++) {
      a = next.attributes[i];
      if (details && a.name === "open") continue;
      if (live.getAttribute(a.name) !== a.value) live.setAttribute(a.name, a.value);
    }
  }
  function morph(live, next) {
    if (live.nodeType !== 1) { if (live.nodeValue !== next.nodeValue) live.nodeValue = next.nodeValue; return; }
    // Parts a script on the page looks after, and scripts themselves, are left as they are.
    if (live.hasAttribute("data-keep") || live.nodeName === "SCRIPT") return;
    var field = live.nodeName === "TEXTAREA" || live.nodeName === "INPUT" || live.nodeName === "SELECT";
    // A box being typed in, or changed and not yet saved, is never overwritten.
    if (field && (live === document.activeElement || (live.nodeName !== "SELECT" && live.value !== live.defaultValue))) return;
    attrs(live, next);
    children(live, next);
  }
  function later(list, from, node) { for (var j = from; j < list.length; j++) if (same(node, list[j])) return true; return false; }
  function ahead(start, n) { for (var c = start; c; c = c.nextSibling) if (same(c, n)) return true; return false; }
  function children(live, next) {
    var keyed = {}, c, k, i, n, match, cur = live.firstChild, list = [].slice.call(next.childNodes);
    for (c = live.firstChild; c; c = c.nextSibling) { k = key(c); if (k) keyed[k] = c; }
    for (i = 0; i < list.length; i++) {
      n = list[i]; k = key(n); match = null;
      if (k) { if (keyed[k] && same(keyed[k], n)) match = keyed[k]; }
      else {
        // What stands here is gone from the new page and this piece comes further on: take the gone part out,
        // so everything after it is kept as it is rather than made again.
        while (cur && !same(cur, n) && !later(list, i + 1, cur) && ahead(cur.nextSibling, n)) { c = cur.nextSibling; live.removeChild(cur); cur = c; }
        if (cur && same(cur, n)) match = cur;
      }
      if (match) {
        if (match === cur) cur = cur.nextSibling; else live.insertBefore(match, cur);
        morph(match, n);
      } else live.insertBefore(document.importNode(n, true), cur);
    }
    while (cur) { c = cur.nextSibling; live.removeChild(cur); cur = c; }
  }
  var busy = false, timer = 0;
  function patch() {
    if (busy) return Promise.resolve();
    busy = true;
    return fetch(location.href, { credentials: "same-origin", headers: { accept: "text/html" } })
      .then(function (r) {
        // Signed out meanwhile, or the page is gone: let the browser show what the server says.
        if (r.redirected || r.status === 401 || r.status === 404) { location.reload(); return null; }
        return r.ok ? r.text() : null;
      })
      .then(function (html) {
        if (!html) return;
        var doc = new DOMParser().parseFromString(html, "text/html"), fresh = doc.getElementById("main");
        if (!fresh) return;
        morph(main, fresh);
        if (doc.title && document.title !== doc.title) document.title = doc.title;
      })
      .catch(function () {})
      .then(function () { busy = false; schedule(); });
  }
  function schedule() {
    clearTimeout(timer);
    var s = Number(main.getAttribute("data-live"));
    if (s > 0) timer = setTimeout(function () { if (document.hidden) schedule(); else patch(); }, s * 1000);
  }
  window.patchPage = patch;
  document.addEventListener("visibilitychange", function () { if (!document.hidden && main.hasAttribute("data-live")) patch(); });
  schedule();
})();
`;

export function Page(props: { title: string; nav?: "dashboard" | "settings" | "none"; refresh?: number; children: Child }) {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {/* Without scripts the page still keeps up, by loading itself again; with them only what changed is updated (LIVE_SCRIPT). */}
        {props.refresh ? (
          <noscript>
            <meta http-equiv="refresh" content={String(props.refresh)} />
          </noscript>
        ) : null}
        <title>{`${props.title} · Daily AI News`}</title>
        <style dangerouslySetInnerHTML={{ __html: CSS }} />
      </head>
      <body>
        <a class="skip" href="#main">
          Skip to content
        </a>
        <header class="top">
          <div class="in">
            <a class="brand" href="/">
              Daily AI News
            </a>
            {props.nav !== "none" ? (
              <nav aria-label="Main">
                <a href="/" aria-current={props.nav === "dashboard" ? "page" : undefined}>
                  Dashboard
                </a>
                <a href="/settings" aria-current={props.nav === "settings" ? "page" : undefined}>
                  Settings
                </a>
                <form method="post" action="/logout" style="display:flex;margin:0">
                  <button type="submit">Sign out</button>
                </form>
              </nav>
            ) : null}
          </div>
        </header>
        {props.nav !== "none" && !liveNow() ? (
          <div class="golive-banner" role="status" data-testid="golive-banner">
            <strong>Schedule is off: not posting.</strong> <a href="/server">Go live</a> to start the daily schedule.
          </div>
        ) : null}
        <main id="main" data-live={props.refresh ? String(props.refresh) : undefined}>
          {props.children}
        </main>
        <script dangerouslySetInnerHTML={{ __html: LIVE_SCRIPT }} />
      </body>
    </html>
  );
}

/** A row of tabs under a page's heading; the current one is marked for screen readers too. */
export function Tabs({ label, tabs, current }: { label: string; tabs: { key: string; href: string; label: string }[]; current: string }) {
  return (
    <nav class="tabs" aria-label={label} data-testid="tabs">
      {tabs.map((t) => (
        <a href={t.href} aria-current={t.key === current ? "page" : undefined}>
          {t.label}
        </a>
      ))}
    </nav>
  );
}

/** The two parts of the global settings: what every show shares, and the server itself. */
export const SettingsTabs = ({ current }: { current: "general" | "server" }) => (
  <Tabs
    label="Settings"
    current={current}
    tabs={[
      { key: "general", href: "/settings", label: "General" },
      { key: "server", href: "/server", label: "Server" },
    ]}
  />
);

export function Flash({ msg, kind }: { msg?: string; kind?: string }) {
  if (!msg) return null;
  return (
    <div class={`notice ${kind === "err" ? "err" : "ok"}`} role="status" data-testid="flash">
      {msg}
    </div>
  );
}

export function fmtDateTime(iso: string, timeZone: string) {
  return new Date(iso).toLocaleString("en-US", { timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
export function fmtDay(date: string) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** How old a story was when the news was gathered, in plain words. */
export function storyAge(ageHours: number): string {
  if (ageHours < 1) return "under an hour old";
  if (ageHours < 24) return `${Math.round(ageHours)} hour${Math.round(ageHours) === 1 ? "" : "s"} old`;
  const days = Math.max(1, Math.round(ageHours / 24));
  return `${days} day${days === 1 ? "" : "s"} old`;
}

/** The note beside a story picked only to reach the show's minimum number of stories, or beside any story its age. */
export function StoryAgeNote({ s }: { s: { fillIn?: "less related" | "older"; ageHours?: number } }) {
  if (!s.fillIn && s.ageHours === undefined) return null;
  const age = s.ageHours === undefined ? "" : storyAge(s.ageHours);
  if (!s.fillIn) return <span class="muted small"> · {age}</span>;
  const why = s.fillIn === "older" ? "older than 24 hours" : "less closely related to the show's subject";
  return (
    <span class="badge b-warn" data-testid="fill-in">
      Fill-in: {why}
      {age ? `, ${age}` : ""}
    </span>
  );
}
