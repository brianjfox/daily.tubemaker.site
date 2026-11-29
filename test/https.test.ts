// Let's Encrypt built into the app, driven through the Server page against a stand-in ACME server:
// the test certificate first, Switch to production, HTTPS on the app's own port with the certificate,
// the https address saved as PUBLIC_URL, plain http sent to https for the domain only, renewal 30 days
// before the end with the certificate reloaded in place, an alert email when renewal fails, a refused
// HTTPS port said plainly, and DNS-01 through the Cloudflare and DigitalOcean DNS APIs.
import { afterEach, describe, expect, test } from "bun:test";
import { clock, fakeControl, fresh, store } from "./helpers";
import { createApp } from "../src/app";
import { config, saved } from "../src/config";
import { acmeControl, loadSavedAddress, readCertificate, renewIfDue } from "../src/ops/https";
import { getJob, resetSystem, system } from "../src/ops/system";
import { httpsStatus, setHttpsHandler, stopHttps, tlsControl } from "../src/ops/tls";
import { LETS_ENCRYPT } from "../src/ops/acme";
import { acmeStandIn } from "./acme-standin";

const IP = "203.0.113.7";
const DOMAIN = "news.example.com";

afterEach(async () => {
  await getJob("https")?.done;
  stopHttps();
  resetSystem();
  tlsControl.serve = (o) => Bun.serve(o as any);
  acmeControl.directory = { ...LETS_ENCRYPT };
  saved.publicUrl = "";
  saved.httpsDomain = "";
  delete process.env.HTTPS_PORT;
  clock.reset();
});

/** A signed-in app with a stand-in Let's Encrypt for staging and one for production, the domain saved and pointing here. */
async function setUp(opts: { reachable?: () => boolean } = {}) {
  resetSystem();
  const f = await fresh({ alertEmail: "owner@example.com" });
  const app = createApp();
  setHttpsHandler(app.fetch);
  process.env.HTTPS_PORT = "0"; // any free port stands in for 443
  const reachable = opts.reachable ?? (() => true);
  const httpGet = async (domain: string, token: string) => {
    if (!reachable()) return undefined;
    const res = await app.request(`http://${domain}/.well-known/acme-challenge/${token}`);
    return res.status === 200 ? res.text() : `status ${res.status}`;
  };
  const staging = acmeStandIn({ base: "https://staging.acme.test", httpGet, badNonceOnce: true });
  const production = acmeStandIn({ base: "https://acme.test", httpGet });
  acmeControl.directory = { staging: staging.directory, production: production.directory };
  acmeControl.pollEveryMs = 0;
  const dnsCalls: string[] = [];
  const txt = new Map<string, string[]>();
  let nextId = 1;
  system.publicIp = async () => IP;
  system.resolve4 = async (name) => (name === DOMAIN ? [IP] : []);
  system.resolveTxt = async (name) => txt.get(name) ?? [];
  system.sleep = async () => {};
  system.fetch = async (url: string, init?: RequestInit) => {
    if (url.startsWith(staging.base)) return staging.handle(url, init);
    if (url.startsWith(production.base)) return production.handle(url, init);
    if (url.startsWith(`http://${DOMAIN}/`)) return app.request(url, init);
    // The DNS providers' APIs.
    const method = init?.method ?? "GET";
    dnsCalls.push(`${method} ${url}`);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url.startsWith("https://api.cloudflare.com/client/v4/zones?name=")) {
      const name = decodeURIComponent(url.split("name=")[1]!);
      return Response.json({ success: true, result: name === "example.com" ? [{ id: "zone-1" }] : [] });
    }
    if (url === "https://api.cloudflare.com/client/v4/zones/zone-1/dns_records" && method === "POST") {
      txt.set(body.name, [body.content]);
      return Response.json({ success: true, result: { id: `rec-${nextId++}` } });
    }
    if (url.startsWith("https://api.cloudflare.com/client/v4/zones/zone-1/dns_records/") && method === "DELETE") {
      txt.clear();
      return Response.json({ success: true });
    }
    if (url === "https://api.digitalocean.com/v2/domains/news.example.com") return Response.json({ id: "not_found" }, { status: 404 });
    if (url === "https://api.digitalocean.com/v2/domains/example.com") return Response.json({ domain: { name: "example.com" } });
    if (url === "https://api.digitalocean.com/v2/domains/example.com/records" && method === "POST") {
      txt.set(`${body.name}.example.com`, [body.data]);
      return Response.json({ domain_record: { id: nextId++ } }, { status: 201 });
    }
    if (url.startsWith("https://api.digitalocean.com/v2/domains/example.com/records/") && method === "DELETE") {
      txt.clear();
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected request ${url}`);
  };
  staging.setOptions({ txt: async (n) => txt.get(n) ?? [] });
  production.setOptions({ txt: async (n) => txt.get(n) ?? [] });
  const post = (path: string, fields: Record<string, string> = {}, headers: Record<string, string> = {}) =>
    app.request(`http://${IP}${path}`, { method: "POST", body: new URLSearchParams(fields), headers: { cookie: f.cookie, ...headers } });
  // Signs in again each time, since some tests move the clock past the session's 30 days.
  const page = async () => {
    const login = await app.request(`http://${IP}/api/login`, { method: "POST", body: JSON.stringify({ password: "test-password" }), headers: { "content-type": "application/json" } });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const res = await app.request(`http://${IP}/server`, { headers: { cookie } });
    if (res.status !== 200) throw new Error(`page ${res.status} ${res.headers.get("location")} ${login.status} ${await login.text()}`);
    return res.text();
  };
  expect((await post("/server/domain", { domain: DOMAIN })).status).toBe(303);
  return { ...f, app, post, page, staging, production, dnsCalls, txt };
}

async function waitJob() {
  await getJob("https")?.done;
  return getJob("https")!;
}
const flash = (res: Response) => decodeURIComponent(res.headers.get("location") ?? "");

describe("Let's Encrypt in the app", () => {
  test("test certificate first through the app's own check file, then Switch to production: HTTPS on its own port, PUBLIC_URL, redirect for the domain only", async () => {
    const { app, post, page, staging, production, cookie } = await setUp();
    let html = await page();
    expect(html).toContain("Get test certificate");
    expect(html).not.toContain("btn-switch-production");
    expect(html).not.toMatch(/apt-get|sudo|Caddy/);

    // Staging (test) certificate.
    expect((await post("/server/https/certificate")).status).toBe(303);
    let job = await waitJob();
    expect(job.message).toContain("The test certificate worked");
    expect(job.output).toContain(`http://${DOMAIN} reaches this app on port 80.`);
    expect(staging.log).toContain("/new-account");
    expect(staging.log.some((p) => p.startsWith("/finalize/"))).toBe(true);
    expect(production.log).toEqual([]);
    expect(readCertificate("staging")?.names).toEqual([DOMAIN]);
    expect(readCertificate("production")).toBeUndefined();
    expect(httpsStatus().listening).toBe(false); // a test certificate is never served
    expect(config.publicUrl).toBe("");
    html = await page();
    expect(html).toContain("btn-switch-production");

    // The check file is no longer served once the check is over.
    expect((await app.request(`http://${DOMAIN}/.well-known/acme-challenge/anything`)).status).toBe(404);

    // Production certificate, served on the app's own HTTPS port.
    expect((await post("/server/https/production")).status).toBe(303);
    job = await waitJob();
    expect(job.status).toBe("ok");
    expect(job.message).toContain(`HTTPS works: https://${DOMAIN}`);
    expect(production.log.some((p) => p.startsWith("/finalize/"))).toBe(true);
    const listen = httpsStatus();
    expect(listen.listening).toBe(true);
    const state = await store.state();
    expect(state.publicUrl).toBe(`https://${DOMAIN}`);
    expect(state.acme?.mode).toBe("production");
    expect(config.publicUrl).toBe(`https://${DOMAIN}`);
    html = await page();
    expect(html).toContain("https://news.example.com/api/youtube/callback");
    expect(html).toContain("Answering");

    // The real TLS listener answers with the certificate, and sign-in over it gives a Secure cookie.
    const health = await fetch(`https://127.0.0.1:${listen.port}/health`, { tls: { rejectUnauthorized: false } } as any);
    expect(await health.text()).toBe("ok");
    const login = await fetch(`https://127.0.0.1:${listen.port}/api/login`, {
      method: "POST",
      body: JSON.stringify({ password: "test-password" }),
      headers: { "content-type": "application/json", host: DOMAIN },
      tls: { rejectUnauthorized: false },
    } as any);
    expect(login.headers.get("set-cookie")).toContain("Secure");
    expect(login.headers.get("strict-transport-security")).toBeNull(); // HSTS only in production mode

    // Plain http to the domain goes to https; the check path, /health and the IP address stay on http.
    const toDomain = await app.request(`http://${DOMAIN}/episodes?x=1`, { headers: { cookie } });
    expect(toDomain.status).toBe(301);
    expect(toDomain.headers.get("location")).toBe(`https://${DOMAIN}/episodes?x=1`);
    expect((await app.request(`http://${DOMAIN}/.well-known/acme-challenge/zzz`)).status).toBe(404);
    expect((await app.request(`http://${DOMAIN}/health`)).status).toBe(200);
    expect((await app.request(`http://${IP}/server`, { headers: { cookie } })).status).toBe(200);
    // A proxy in front saying the visit was https is trusted.
    expect((await app.request(`http://${DOMAIN}/server`, { headers: { cookie, "x-forwarded-proto": "https" } })).status).toBe(200);
    // Plain http through the IP keeps a cookie that works on http.
    const ipLogin = await app.request(`http://${IP}/api/login`, { method: "POST", body: JSON.stringify({ password: "test-password" }), headers: { "content-type": "application/json" } });
    expect(ipLogin.headers.get("set-cookie")).not.toContain("Secure");

    // The redirect can be turned off and on.
    await post("/server/https/redirect", { on: "0" });
    expect((await app.request(`http://${DOMAIN}/server`, { headers: { cookie } })).status).toBe(200);
    await post("/server/https/redirect", { on: "1" });
    expect((await app.request(`http://${DOMAIN}/server`, { headers: { cookie } })).status).toBe(301);

    // A restart serves HTTPS again from the saved certificate.
    stopHttps();
    await loadSavedAddress();
    expect(saved.httpsDomain).toBe("");
    const { serveHttps } = await import("../src/ops/https");
    expect((await serveHttps())?.listening).toBe(true);
    expect(saved.httpsDomain).toBe(DOMAIN);
  });

  test("renews 30 days before the end and reloads the certificate in place; a failed renewal is shown and emails the owner", async () => {
    let up = true;
    const { post, page, production } = await setUp({ reachable: () => up });
    await post("/server/https/certificate");
    await waitJob();
    await post("/server/https/production");
    expect((await waitJob()).status).toBe("ok");
    const first = readCertificate("production")!;
    const firstSince = httpsStatus().since;
    expect(await renewIfDue()).toBe("not-due");

    clock.advance(61 * 86400_000); // 29 days left
    await Bun.sleep(5);
    expect(await renewIfDue()).toBe("renewed");
    const second = readCertificate("production")!;
    expect(second.certPem).not.toBe(first.certPem);
    expect(httpsStatus().listening).toBe(true);
    expect(httpsStatus().since).not.toBe(firstSince);
    expect((await store.state()).acme?.lastRenewal?.ok).toBe(true);
    expect(await page()).toContain("Renewed");
    expect(production.log.filter((p) => p.startsWith("/finalize/")).length).toBe(2);

    // The stand-in issues from today's real date, so move far enough on to be due again, with port 80 unreachable.
    up = false;
    clock.advance(70 * 86400_000);
    fakeControl.outbox.length = 0;
    expect(await renewIfDue()).toBe("failed");
    const st = await store.state();
    expect(st.acme?.lastRenewal?.ok).toBe(false);
    expect(st.acme?.lastRenewal?.message).toContain("could not reach");
    expect(fakeControl.outbox.map((m) => m.subject)).toEqual(["Daily News Video: the HTTPS certificate could not be renewed"]);
    expect(httpsStatus().listening).toBe(true); // the old certificate keeps serving
    expect(await renewIfDue()).toBe("waiting");
    const html = await page();
    expect(html).toContain("Failed");
    expect(html).toContain("an alert email was sent");
  });

  test("HTTPS port refused: says which user and what is blocked, keeps the certificate, saves no https address and redirects nothing", async () => {
    const { app, post, page, cookie } = await setUp();
    tlsControl.serve = () => {
      throw Object.assign(new Error("permission denied 0.0.0.0:443"), { code: "EACCES" });
    };
    await post("/server/https/certificate");
    await waitJob();
    await post("/server/https/production");
    const job = await waitJob();
    expect(job.message).toContain("HTTPS is not served yet");
    expect(job.message).toContain("may not open port");
    expect(readCertificate("production")).toBeDefined();
    expect(config.publicUrl).toBe("");
    expect((await app.request(`http://${DOMAIN}/server`, { headers: { cookie } })).status).toBe(200);
    const html = await page();
    expect(html).toContain("Blocked");
    expect(html).toContain("HTTPS cannot be served yet");
    expect(html).toContain("cap_net_bind_service");
    expect(html).toMatch(/Runs as &quot;[^&]+&quot;|Runs as "[^"]+"/);
  });

  test("plain refusals: DNS not pointing here, port 80 not reaching the app, too many tries", async () => {
    let up = true;
    const { post, staging } = await setUp({ reachable: () => up });
    system.resolve4 = async () => ["198.51.100.1"];
    await post("/server/https/certificate");
    expect((await waitJob()).message).toContain("not to this server");
    expect(staging.log).toEqual([]);
    system.resolve4 = async () => [IP];
    up = false;
    await post("/server/https/certificate");
    expect((await waitJob()).message).toContain("allow inbound HTTP (80)");
    up = true;
    staging.setOptions({ orderProblem: { type: "rateLimited", detail: "too many certificates already issued" } });
    await post("/server/https/certificate");
    expect((await waitJob()).message).toContain("too many tries");
    expect((await store.state()).acme?.lastAttempt?.ok).toBe(false);
  });

  for (const provider of ["cloudflare", "digitalocean"] as const) {
    test(`DNS-01 through the ${provider} DNS API: the TXT record is added, checked and removed`, async () => {
      const { post, dnsCalls, txt, staging } = await setUp({ reachable: () => false });
      expect(flash(await post("/server/https/method", { method: "dns-01", provider, token: "" }))).toContain("API token");
      expect(flash(await post("/server/https/method", { method: "dns-01", provider, token: "dns-token-SECRET-1" }))).toContain("DNS record");
      await post("/server/https/certificate");
      const job = await waitJob();
      expect(job.message).toContain("The test certificate worked");
      expect(job.output).toContain("_acme-challenge.news.example.com is in place");
      expect(staging.log.some((p) => p.startsWith("/finalize/"))).toBe(true);
      expect(dnsCalls.some((c) => c.startsWith("POST"))).toBe(true);
      expect(dnsCalls.some((c) => c.startsWith("DELETE"))).toBe(true);
      expect(txt.size).toBe(0);
      expect(JSON.stringify(await store.state())).not.toContain("dns-token-SECRET-1"); // kept with the encrypted keys
    });
  }
});
