import type { Child } from "hono/jsx";
import { STATUS_LABEL, type Status } from "../types";
import { liveNow } from "../golive";

export const CSS = `
:root{--bg:#f6f7f9;--card:#fff;--text:#17202a;--muted:#55606e;--line:#dde2e8;--brand:#1f4fd1;--brand-ink:#fff;--ok:#11703b;--okbg:#e3f5ea;--warn:#8a5300;--warnbg:#fff2d9;--bad:#b42318;--badbg:#fde8e6;--info:#1f4fd1;--infobg:#e7eefc;--radius:10px}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--text)}
a{color:var(--brand)}a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:3px solid #f0b400;outline-offset:2px}
header.top{background:#101828;color:#fff}header.top .in{max-width:1040px;margin:0 auto;padding:12px 16px;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
header.top .brand{font-weight:700;color:#fff;text-decoration:none;margin-right:auto}
header.top nav{display:flex;gap:4px;align-items:center;flex-wrap:wrap}header.top nav a,header.top nav button{color:#d0d5dd;text-decoration:none;padding:6px 10px;border-radius:6px;background:none;border:0;font:inherit;cursor:pointer}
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
.count{color:var(--muted);font-size:.85rem;text-align:right}.fixed{background:#f1f4f9;border-left:4px solid var(--brand);padding:8px 12px;border-radius:6px;margin:8px 0}
`;

export function badgeClass(status: Status) {
  if (status === "posted") return "b-ok";
  if (status === "failed") return "b-bad";
  if (status === "needs_attention" || status === "review") return "b-warn";
  if (status === "skipped" || status === "rejected") return "b-muted";
  return "b-info";
}

export const StatusBadge = ({ status }: { status: Status }) => (
  <span class={`badge ${badgeClass(status)}`} data-testid="status">
    {STATUS_LABEL[status]}
  </span>
);

export function Page(props: { title: string; nav?: "episodes" | "shows" | "settings" | "server" | "none"; refresh?: number; children: Child }) {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {props.refresh ? <meta http-equiv="refresh" content={String(props.refresh)} /> : null}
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
                <a href="/" aria-current={props.nav === "episodes" ? "page" : undefined}>
                  Episodes
                </a>
                <a href="/shows" aria-current={props.nav === "shows" ? "page" : undefined}>
                  Shows
                </a>
                <a href="/settings" aria-current={props.nav === "settings" ? "page" : undefined}>
                  Settings
                </a>
                <a href="/server" aria-current={props.nav === "server" ? "page" : undefined}>
                  Server
                </a>
                <form method="post" action="/logout" style="display:inline">
                  <button type="submit">Sign out</button>
                </form>
              </nav>
            ) : null}
          </div>
        </header>
        {props.nav !== "none" && !liveNow() ? (
          <div class="golive-banner" role="status" data-testid="golive-banner">
            <strong>Schedule is off: not posting.</strong> <a href="/server">Go live</a> when the move from the old app is done.
          </div>
        ) : null}
        <main id="main">{props.children}</main>
      </body>
    </html>
  );
}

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
