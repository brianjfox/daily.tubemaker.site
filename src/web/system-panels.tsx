// The Server page's "Video tools" and "Domain and HTTPS" panels and their actions (src/ops/video-tools.ts,
// src/ops/https.ts). Long work runs as a job; the page shows its output as it comes and reloads when done.
import type { Context, Hono } from "hono";
import { raw } from "hono/html";
import { dnsCheck, getCertificate, saveDomain, savePublicUrl, setMethod, setRedirect, switchToProduction, switchToStaging, youtubeReturn, type HttpsView } from "../ops/https";
import { getJob, type Job, type JobKind } from "../ops/system";
import { downloadVideoTools, runSelfTest, type VideoToolsView } from "../ops/video-tools";
import { store } from "../store";

function back(c: Context, msg: string, kind: "ok" | "err" = "ok", anchor = "") {
  return c.redirect(`/server?msg=${encodeURIComponent(msg)}&kind=${kind}${anchor}`, 303);
}

export function systemRoutes(app: Hono) {
  app.get("/api/system/jobs/:kind{video-tools|https}", (c) => {
    const job = getJob(c.req.param("kind") as JobKind);
    if (!job) return c.json({ status: "none", output: "", message: "" });
    return c.json({ status: job.status, output: job.output, message: job.message, startedAt: job.startedAt, endedAt: job.endedAt ?? null });
  });
  app.post("/server/video-tools/download", (c) => {
    const r = downloadVideoTools();
    if (r.problem) return back(c, r.problem, "err", "#video-tools");
    return c.redirect("/server#video-tools", 303);
  });
  app.post("/server/video-tools/test", async (c) => {
    const r = await runSelfTest();
    return back(c, r.message, r.ok ? "ok" : "err", "#video-tools");
  });
  app.post("/server/video-tools/check", (c) => c.redirect("/server#video-tools", 303));
  app.post("/server/domain", async (c) => {
    const body = await c.req.parseBody();
    const r = await saveDomain(String(body.domain ?? ""));
    if (r.problem) return back(c, r.problem, "err", "#https");
    const dns = await dnsCheck(r.domain!);
    return back(c, `Domain saved. ${dns.message}`, dns.ok ? "ok" : "err", "#https");
  });
  app.post("/server/dns-check", async (c) => {
    const domain = (await store.state()).domain;
    if (!domain) return back(c, "Type your domain and save it first.", "err", "#https");
    const dns = await dnsCheck(domain);
    return back(c, dns.message, dns.ok ? "ok" : "err", "#https");
  });
  app.post("/server/https/certificate", async (c) => {
    const r = await getCertificate();
    if (r.problem) return back(c, r.problem, "err", "#https");
    return c.redirect("/server#https", 303);
  });
  app.post("/server/https/production", async (c) => {
    const r = await switchToProduction();
    if (r.problem) return back(c, r.problem, "err", "#https");
    return c.redirect("/server#https", 303);
  });
  app.post("/server/https/staging", async (c) => {
    await switchToStaging();
    return back(c, "The next certificate comes from Let's Encrypt's staging (test) service.", "ok", "#https");
  });
  app.post("/server/https/method", async (c) => {
    const body = await c.req.parseBody();
    const method = body.method === "dns-01" ? "dns-01" : "http-01";
    const r = await setMethod(method, String(body.provider ?? ""), String(body.token ?? ""));
    if (r.problem) return back(c, r.problem, "err", "#https");
    return back(c, method === "dns-01" ? "Saved: the domain is proven with a DNS record." : "Saved: the domain is proven with a check file on port 80.", "ok", "#https");
  });
  app.post("/server/https/redirect", async (c) => {
    const body = await c.req.parseBody();
    const on = body.on === "1";
    await setRedirect(on);
    return back(c, on ? "Plain-http visits to the domain now go on to https." : "Plain-http visits to the domain are no longer sent to https.", "ok", "#https");
  });
  app.post("/server/public-url", async (c) => {
    const body = await c.req.parseBody();
    const r = await savePublicUrl(String(body.publicUrl ?? ""));
    if (r.problem) return back(c, r.problem, "err", "#https");
    return back(c, String(body.publicUrl ?? "").trim() ? "Address saved. The app now uses it, for example for the YouTube return address." : "Address cleared.", "ok", "#https");
  });
}

/** A job's output, followed live while it runs; the page reloads once it ends. */
function JobOutput({ job, kind }: { job?: Job; kind: JobKind }) {
  if (!job) return null;
  const id = `job-${kind}`;
  return (
    <div data-testid={id}>
      <p class="small">
        {job.status === "running" ? (
          <span class="badge b-info">Working… the progress below updates by itself</span>
        ) : job.status === "ok" ? (
          <span class="badge b-ok">Done</span>
        ) : (
          <span class="badge b-bad">Did not finish</span>
        )}
      </p>
      {job.status !== "running" && job.message ? <p class={`notice ${job.status === "ok" ? "ok" : "err"}`}>{job.message}</p> : null}
      <details open={job.status === "running"}>
        <summary class="small">Progress</summary>
        <pre id={id} class="script small" style="background:#101828;color:#e4e7ec;padding:10px;border-radius:8px;max-height:320px">
          {job.output}
        </pre>
      </details>
      {job.status === "running"
        ? raw(`<script>
(function(){var el=document.getElementById(${JSON.stringify(id)});
function poll(){fetch(${JSON.stringify(`/api/system/jobs/${kind}`)},{credentials:"same-origin"}).then(function(r){return r.json()}).then(function(j){
el.textContent=j.output;el.scrollTop=el.scrollHeight;
if(j.status==="running"){setTimeout(poll,1500)}else{location.hash=${JSON.stringify(kind === "https" ? "https" : "video-tools")};location.reload()}
}).catch(function(){setTimeout(poll,3000)})}
setTimeout(poll,1000)})();
</script>`)
        : null}
    </div>
  );
}

const day = (iso?: string) => (iso ? iso.slice(0, 10) : "");
const when = (iso?: string) => (iso ? iso.slice(0, 16).replace("T", " ") : "");

export function VideoToolsPanel({ v }: { v: VideoToolsView }) {
  const running = v.job?.status === "running";
  return (
    <section class="card" id="video-tools" data-testid="video-tools">
      <h2>Video tools</h2>
      <p class="small">
        ffmpeg puts each episode's video together. The app brings its own copy, downloaded into its data folder, so nothing has to be installed on the server. Without it,
        episodes use HeyGen's own background picture.
      </p>
      <dl class="kv">
        <dt>Status</dt>
        <dd data-testid="video-tools-status">
          <span class={`badge ${v.ready ? "b-ok" : "b-bad"}`}>{v.ready ? "Ready" : "Not ready"}</span> <span class="small">{v.message}</span>
        </dd>
        <dt>Font</dt>
        <dd class="small">{v.font ? "Roboto Bold (open licence), kept with the app's data" : "Not written yet"}</dd>
        <dt>Self-test</dt>
        <dd class="small" data-testid="video-tools-test">
          {v.lastTest ? (
            <>
              <span class={`badge ${v.lastTest.ok ? "b-ok" : "b-bad"}`}>{v.lastTest.ok ? "Passed" : "Failed"}</span> {when(v.lastTest.at)}: {v.lastTest.message}
            </>
          ) : (
            "Not run yet"
          )}
        </dd>
      </dl>
      <div class="row" style="margin-top:12px">
        {v.canDownload ? (
          <form method="post" action="/server/video-tools/download">
            <button class={`btn ${v.ready ? "" : "primary"}`} type="submit" disabled={running} data-testid="btn-download-video-tools">
              {running ? "Downloading…" : v.downloaded ? "Download video tools again" : "Download video tools"}
            </button>
          </form>
        ) : null}
        <form method="post" action="/server/video-tools/test">
          <button class="btn" type="submit" disabled={running || !v.ready} data-testid="btn-video-tools-test">
            Run self-test
          </button>
        </form>
        <form method="post" action="/server/video-tools/check">
          <button class="btn" type="submit">
            Check again
          </button>
        </form>
      </div>
      {v.canDownload ? (
        <p class="small muted" style="margin-top:8px">
          About 55 MB, checked against a fixed fingerprint before use. Takes a minute or two; nothing needs restarting afterwards.
        </p>
      ) : (
        <p class="notice warn small" style="margin-top:12px">
          There is no ready-made copy of the video tools for this kind of server ({v.arch}).
        </p>
      )}
      <JobOutput job={v.job} kind="video-tools" />
    </section>
  );
}

export function HttpsPanel({ h }: { h: HttpsView }) {
  const running = h.job?.status === "running";
  const staging = h.certs?.staging;
  const prod = h.certs?.production;
  const stagingOk = Boolean(staging && staging.domain === h.domain);
  const prodOk = Boolean(prod && prod.domain === h.domain);
  const serving = h.listen.listening && prodOk;
  return (
    <section class="card" id="https" data-testid="https">
      <h2>Domain and HTTPS</h2>
      <p class="small">
        Give the dashboard your own name, such as news.example.com, with a secure https address. The app gets a free certificate from Let's Encrypt by itself and renews it.
        This server's address is <strong data-testid="server-ip">{h.ip || "still being found (reload the page in a moment)"}</strong>.
      </p>
      <ol class="small">
        <li>
          At the company where you bought your domain, add an "A" record for the name you want, with the value <strong>{h.ip || "this server's address"}</strong> (no proxy in
          front of it).
        </li>
        <li>Type the name below and save it. The check says when it points here (minutes to a few hours).</li>
        <li>Press Get test certificate. When it works, press Switch to production for the real one.</li>
      </ol>
      <form method="post" action="/server/domain" class="row">
        <label for="domain" style="margin:0">
          Your domain
        </label>
        <input id="domain" name="domain" type="text" value={h.domain} placeholder="news.example.com" style="max-width:320px" required />
        <button class="btn" type="submit">
          Save domain
        </button>
      </form>
      {h.domain && h.dns ? (
        <p class={`notice ${h.dns.ok ? "ok" : "warn"}`} style="margin-top:12px" data-testid="dns-check">
          {h.dns.message}
        </p>
      ) : null}
      {h.domain ? (
        <div class="row" style="margin-top:12px">
          <form method="post" action="/server/dns-check">
            <button class="btn" type="submit">
              Check DNS
            </button>
          </form>
          <form method="post" action="/server/https/certificate">
            <button class="btn primary" type="submit" disabled={running} data-testid="btn-get-certificate">
              {running ? "Working…" : h.mode === "staging" ? "Get test certificate" : prodOk ? "Get certificate again" : "Get certificate"}
            </button>
          </form>
          {h.mode === "staging" && stagingOk ? (
            <form method="post" action="/server/https/production">
              <button class="btn primary" type="submit" disabled={running} data-testid="btn-switch-production">
                Switch to production
              </button>
            </form>
          ) : null}
          {h.mode === "production" ? (
            <form method="post" action="/server/https/staging">
              <button class="btn" type="submit" disabled={running}>
                Back to test certificates
              </button>
            </form>
          ) : null}
        </div>
      ) : null}
      <JobOutput job={h.job} kind="https" />
      <dl class="kv" style="margin-top:12px" data-testid="https-status">
        <dt>Certificate service</dt>
        <dd class="small">{h.mode === "staging" ? "Let's Encrypt staging (test certificates, not trusted by browsers)" : "Let's Encrypt production (real certificates)"}</dd>
        <dt>Test certificate</dt>
        <dd class="small">{staging ? `${staging.domain}, got ${day(staging.issuedAt)}, ends ${day(staging.notAfter)}` : "None yet"}</dd>
        <dt>Real certificate</dt>
        <dd class="small" data-testid="cert-production">
          {prod ? `${prod.domain}, got ${day(prod.issuedAt)}, ends ${day(prod.notAfter)}; renews by itself from ${h.renewsOn}` : "None yet"}
        </dd>
        <dt>Last renewal</dt>
        <dd class="small" data-testid="last-renewal">
          {h.lastRenewal ? (
            <>
              <span class={`badge ${h.lastRenewal.ok ? "b-ok" : "b-bad"}`}>{h.lastRenewal.ok ? "Renewed" : "Failed"}</span> {when(h.lastRenewal.at)}
              {h.lastRenewal.ok ? null : <>: {h.lastRenewal.message} (an alert email was sent; it tries again every 12 hours)</>}
            </>
          ) : (
            "None yet"
          )}
        </dd>
        <dt>HTTPS port {h.listen.port}</dt>
        <dd class="small" data-testid="port-443">
          {h.listen.listening ? (
            <>
              <span class="badge b-ok">Answering</span> The app answers HTTPS on port {h.listen.port} itself.
            </>
          ) : h.port443.ok ? (
            <>
              <span class="badge b-ok">Can be used</span> The app may open port {h.listen.port}; it does so once it holds the real certificate.
            </>
          ) : (
            <>
              <span class="badge b-bad">Blocked</span> {h.port443.problem}
            </>
          )}
        </dd>
        <dt>This program</dt>
        <dd class="small" data-testid="process-facts">
          Runs as "{h.facts.user}" and answers plain http on port {h.appPort}
          {h.appPort === 80 ? " directly" : " (port 80 reaches it through the server's front door)"}.
        </dd>
      </dl>
      {h.options.length ? (
        <div class="notice warn" style="margin-top:12px" data-testid="https-blocked">
          <strong>HTTPS cannot be served yet.</strong> {h.port443.problem} What can be done:
          <ul>
            {h.options.map((o) => (
              <li>{o}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {serving ? (
        <div class="notice ok" style="margin-top:12px" data-testid="https-ready">
          HTTPS works: <strong>https://{h.domain}</strong>. YouTube return address to add in Google Cloud (APIs and Services, Credentials, your OAuth client, authorised redirect URIs):{" "}
          <strong data-testid="youtube-return">{youtubeReturn(h.domain)}</strong>
        </div>
      ) : h.domain ? (
        <p class="small" style="margin-top:12px">
          Once HTTPS works, the YouTube return address is <strong data-testid="youtube-return">{youtubeReturn(h.domain)}</strong>.
        </p>
      ) : null}
      <p class="small" style="margin-top:12px">
        Ports 80 and 443 must be open from the internet. This server cannot see a firewall in front of it: if the droplet is in a DigitalOcean firewall (Networking, Firewalls),
        it must allow inbound HTTP (80) and HTTPS (443). If https://{h.domain || "your domain"} does not open in your browser while the port above says Answering, that firewall is
        the cause.
      </p>
      {serving ? (
        <form method="post" action="/server/https/redirect" class="row">
          <input type="hidden" name="on" value={h.redirect ? "0" : "1"} />
          <span class="small">{h.redirect ? "Plain-http visits to the domain go on to https." : "Plain-http visits to the domain stay on http."}</span>
          <button class="btn" type="submit">
            {h.redirect ? "Stop sending to https" : "Send to https"}
          </button>
        </form>
      ) : null}
      <h3>Prove the domain with a DNS record instead</h3>
      <p class="small">
        Only needed when port 80 cannot reach this app. With an API token for the company that runs your domain's DNS, the app adds the check as a DNS record (this does not
        turn on any proxy). Serving the site still needs port 443 to answer, as above.
      </p>
      <form method="post" action="/server/https/method" class="stack" data-testid="dns-method">
        <label class="small">
          <input type="radio" name="method" value="http-01" checked={h.method === "http-01"} /> Check file on port 80 (usual)
        </label>
        <label class="small">
          <input type="radio" name="method" value="dns-01" checked={h.method === "dns-01"} /> DNS record through
          <select name="provider" style="margin-left:6px">
            <option value="cloudflare" selected={h.dnsProvider === "cloudflare"}>
              Cloudflare DNS
            </option>
            <option value="digitalocean" selected={h.dnsProvider === "digitalocean"}>
              DigitalOcean DNS
            </option>
          </select>
        </label>
        <input name="token" type="password" autocomplete="off" placeholder={h.hasDnsToken ? "Token saved (paste to replace)" : "API token that may edit DNS records"} style="max-width:420px" />
        <button class="btn" type="submit">
          Save
        </button>
      </form>
      <h3>The app's address</h3>
      <p class="small">
        The address the app gives for itself, for example in the YouTube return address{h.publicUrl ? <> ({h.publicUrl}/api/youtube/callback)</> : null}. Getting the real
        certificate saves it by itself; clear it to use the address the dashboard is opened at.
      </p>
      <form method="post" action="/server/public-url" class="row">
        <input name="publicUrl" type="text" value={h.publicUrl} placeholder="https://news.example.com" aria-label="The app's address" style="max-width:320px" />
        <button class="btn" type="submit">
          Save address
        </button>
      </form>
    </section>
  );
}
