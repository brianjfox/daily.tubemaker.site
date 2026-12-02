// Domain and HTTPS from the Server page, with Let's Encrypt built into the app: nothing is installed
// on the server and no root rights are used. The owner enters the domain; the app checks that its DNS
// points here; "Get certificate" runs the ACME flow (src/ops/acme.ts). The domain is proven either by
// a file the app itself serves at /.well-known/acme-challenge/ on the plain-HTTP port that already
// reaches it (HTTP-01), or, when a Cloudflare or DigitalOcean DNS token is entered, by a TXT record
// (DNS-01). Let's Encrypt's staging (test) service comes first; "Switch to production" then gets the
// real certificate. Keys and certificates live in DATA_DIR/acme. With the real certificate the app
// opens its own HTTPS port (443), saves https://<domain> as its address (PUBLIC_URL), and sends
// plain-http visits to the domain on to https; the ACME path and the bare IP address stay on http.
// It renews by itself 30 days before expiry, reloading the certificate in place, and emails the owner
// when a renewal fails.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { clock, config, log, saved } from "../config";
import { store, type AcmeMode, type AcmeState } from "../store";
import { AcmeError, certificateInfo, certMatchesKey, issueCertificate, LETS_ENCRYPT, newKeyPem, type Responder } from "./acme";
import { addTxt, PROVIDER_NAMES, removeTxt, waitForTxt, type DnsProvider } from "./dns-providers";
import { notifyOwner } from "./notify";
import { getJob, publicIp, startJob, system, type Job } from "./system";
import { appPort, httpsPort, httpsStatus, probePort, processFacts, startHttps, stopHttps, type ListenStatus } from "./tls";

export { appPort, httpsPort };
export const youtubeReturn = (domain: string) => `https://${domain}/api/youtube/callback`;
/** Renew this long before the certificate ends. */
export const RENEW_BEFORE_DAYS = 30;

/** Addresses of the Let's Encrypt services (tests point them at a stand-in). */
export const acmeControl = { directory: { ...LETS_ENCRYPT } as Record<AcmeMode, string>, pollEveryMs: 3000 };

/** The domain as typed, made plain ("https://News.Example.com/" becomes "news.example.com"), or a problem. */
export function normalizeDomain(input: string): { domain: string } | { problem: string } {
  let d = input.trim().toLowerCase();
  d = d.replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  if (!d) return { problem: "Type your domain name, for example news.example.com." };
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(d)) return { problem: "Type a domain name, not an address of numbers. HTTPS certificates are given for names like news.example.com." };
  if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(d)) return { problem: `"${input.trim()}" is not a domain name. Type it like news.example.com, without spaces.` };
  return { domain: d };
}

// ---------- the address the app gives for itself ----------

/** Copies the saved address into the plain settings the rest of the app reads. */
export async function loadSavedAddress() {
  const st = await store.state();
  saved.publicUrl = st.publicUrl ?? "";
  saved.httpsDomain = st.httpsReadyAt && st.domain && st.acme?.redirect !== false && httpsStatus().listening ? st.domain : "";
}

export async function saveDomain(input: string): Promise<{ problem?: string; domain?: string }> {
  const n = normalizeDomain(input);
  if ("problem" in n) return { problem: n.problem };
  const st = await store.state();
  if (st.domain !== n.domain) await store.saveState({ domain: n.domain, httpsReadyAt: null });
  await loadSavedAddress();
  return { domain: n.domain };
}

/** Sets (or, with "", clears) the address the app gives for itself, such as the YouTube return address. */
export async function savePublicUrl(input: string): Promise<{ problem?: string }> {
  const v = input.trim().replace(/\/+$/, "");
  if (v) {
    let u: URL;
    try {
      u = new URL(v);
    } catch {
      return { problem: "Type the address the way it opens in a browser, starting with https://" };
    }
    if (!/^https?:$/.test(u.protocol) || u.pathname !== "/" || u.search) return { problem: "Type only the start of the address, like https://news.example.com, with nothing after the name." };
    await store.saveState({ publicUrl: u.origin });
  } else await store.saveState({ publicUrl: "" });
  await loadSavedAddress();
  return {};
}

// ---------- DNS ----------

export type DnsCheck = { ip: string; addresses: string[]; ok: boolean; message: string };

export async function dnsCheck(domain: string): Promise<DnsCheck> {
  const [ip, addresses] = await Promise.all([publicIp(), system.resolve4(domain).catch(() => [] as string[])]);
  if (!addresses.length)
    return { ip, addresses, ok: false, message: `${domain} does not point anywhere yet. At the company where you bought the domain, add an "A" record for ${domain} with the value ${ip || "this server's address"}. It can take from a few minutes to a few hours to work; then check again.` };
  if (ip && !addresses.includes(ip))
    return { ip, addresses, ok: false, message: `${domain} points to ${addresses.join(", ")}, not to this server (${ip}). Change its "A" record to ${ip} at the company where you bought the domain, remove any other "A" records for it (and turn off any proxy in front of it), wait a little, then check again.` };
  return { ip, addresses, ok: true, message: ip ? `${domain} points to this server (${ip}).` : `${domain} points to ${addresses.join(", ")} (this server's own address could not be found to compare).` };
}

// ---------- the HTTP-01 check file ----------

const challenges = new Map<string, string>();
/** The answer for a check file Let's Encrypt asks for, served by the app on plain http. */
export const acmeChallenge = (token: string) => challenges.get(token);

// ---------- files in the data folder ----------

const acmeDir = () => resolve(config.dataDir, "acme");
const accountKeyFile = (mode: AcmeMode) => resolve(acmeDir(), `account-${mode}.key.pem`);
const accountMetaFile = (mode: AcmeMode) => resolve(acmeDir(), `account-${mode}.json`);
const certFile = (mode: AcmeMode) => resolve(acmeDir(), mode, "cert.pem");
const certKeyFile = (mode: AcmeMode) => resolve(acmeDir(), mode, "key.pem");

function accountFor(mode: AcmeMode): { keyPem: string; kid?: string } {
  mkdirSync(acmeDir(), { recursive: true, mode: 0o700 });
  if (!existsSync(accountKeyFile(mode))) writeFileSync(accountKeyFile(mode), newKeyPem(), { mode: 0o600 });
  let kid: string | undefined;
  try {
    const meta = JSON.parse(readFileSync(accountMetaFile(mode), "utf8"));
    if (meta.directory === acmeControl.directory[mode]) kid = meta.kid;
  } catch {}
  return { keyPem: readFileSync(accountKeyFile(mode), "utf8"), kid };
}

export function readCertificate(mode: AcmeMode): { certPem: string; keyPem: string; notAfter: Date; names: string[] } | undefined {
  try {
    const certPem = readFileSync(certFile(mode), "utf8");
    const keyPem = readFileSync(certKeyFile(mode), "utf8");
    if (!certMatchesKey(certPem, keyPem)) return undefined;
    const info = certificateInfo(certPem);
    return { certPem, keyPem, notAfter: info.notAfter, names: info.names };
  } catch {
    return undefined;
  }
}

// ---------- serving HTTPS ----------

/** Opens the HTTPS port with the real certificate for the domain when there is one. Called at start and after each certificate. */
export async function serveHttps(): Promise<ListenStatus | undefined> {
  const st = await store.state();
  const cert = readCertificate("production");
  if (!cert || !st.domain || !cert.names.includes(st.domain)) {
    stopHttps();
    await loadSavedAddress();
    return undefined;
  }
  const s = startHttps(cert.certPem, cert.keyPem);
  if (s.listening) {
    log.info(`HTTPS: answering on port ${s.port} for ${st.domain} (certificate valid until ${cert.notAfter.toISOString().slice(0, 10)}).`);
    if (!st.httpsReadyAt || st.publicUrl !== `https://${st.domain}`) await store.saveState({ publicUrl: `https://${st.domain}`, httpsReadyAt: clock.now().toISOString() });
  } else log.info(`HTTPS: not served. ${s.problem}`);
  await loadSavedAddress();
  return s;
}

/** What can be done when the HTTPS port cannot be opened, in plain words. */
export function blockedOptions(s: { code?: string; port: number }): string[] {
  const port = s.port;
  if (s.code === "EADDRINUSE")
    return [
      `Find out what already answers on port ${port} on this server. If it is a front door that Builder or someone else set up, it can pass port ${port} on to the app's plain port ${appPort()} as-is (TCP pass-through), or stop using ${port} so the app can take it.`,
      "Until then the certificate is kept and renewed, but the dashboard stays on plain http.",
    ];
  return [
    `Have the app run as the root user, or give its program the permission to open low ports (on Linux: the "cap_net_bind_service" capability), from whatever starts the app on this server (Builder's publish). Then restart the app: it opens port ${port} by itself.`,
    `Or have the front door that brings port 80 to the app also bring port ${port} to it, passed through as-is, and set HTTPS_PORT to the port it arrives on.`,
    "Until then the certificate is kept and renewed, but the dashboard stays on plain http.",
  ];
}

// ---------- getting a certificate ----------

/** Why Let's Encrypt said no, in plain words. */
export function plainAcmeProblem(e: unknown, domain: string, ip: string, method: "http-01" | "dns-01"): string {
  const m = (e as Error)?.message ?? String(e);
  const type = e instanceof AcmeError ? e.type : "";
  if (/rateLimited/.test(type) || /too many (certificates|failed authorizations|new orders)/i.test(m))
    return `Let's Encrypt refused for now because of too many tries for this domain (${m}). Wait an hour or more, then try again.`;
  if (/caa/i.test(type) || /\bCAA\b/.test(m)) return `A "CAA" record for ${domain} does not allow Let's Encrypt to give it a certificate. Remove or change that record at your domain company.`;
  if (method === "http-01" && (/connection|Timeout|timeout|refused|reset|no route|firewall/i.test(m) || /connection/i.test(type)))
    return `Let's Encrypt could not reach http://${domain}/.well-known/acme-challenge/ on port 80 (${m}). Port 80 must reach this app from the internet: when the droplet is in a DigitalOcean firewall (Networking, Firewalls), allow inbound HTTP (80). Or use the DNS check instead (enter a DNS token below).`;
  if (method === "http-01" && (/unauthorized/.test(type) || /404|Invalid response/i.test(m)))
    return `Let's Encrypt reached ${domain} on port 80 but did not get this app's check file (${m}). Something else answers for ${domain}: check that its "A" record is ${ip || "this server's address"} only and that no proxy (such as Cloudflare's orange cloud) is in front of it.`;
  if (/dns|NXDOMAIN|SERVFAIL|no valid A/i.test(type + m)) return `Let's Encrypt could not find ${domain} pointing at this server${ip ? ` (${ip})` : ""} (${m}). Check its DNS records, wait a little, then try again.`;
  return `The certificate could not be got: ${m}`;
}

function responderFor(method: "http-01" | "dns-01", provider: DnsProvider | undefined, token: string, say: (t: string) => void): Responder {
  if (method === "http-01")
    return {
      type: "http-01",
      publish: (t, keyAuth) => void challenges.set(t, keyAuth),
      unpublish: (t) => void challenges.delete(t),
    };
  return {
    type: "dns-01",
    publish: async (record, value) => {
      const handle = await addTxt(provider!, token, record, value);
      if (!(await waitForTxt(record, value, say))) say("The record did not show in public DNS yet; asking Let's Encrypt to check anyway.");
      return handle;
    },
    unpublish: async (_record, _value, handle) => removeTxt(provider!, token, handle as { zone: string; id: string }),
  };
}

/** Before asking Let's Encrypt: does http://<domain>/.well-known/acme-challenge/ reach this app? A hint only. */
async function selfCheckPort80(domain: string, say: (t: string) => void) {
  const token = `selfcheck-${Math.random().toString(36).slice(2)}`;
  challenges.set(token, "ok-from-daily-ai-news");
  try {
    const res = await system.fetch(`http://${domain}/.well-known/acme-challenge/${token}`, { signal: AbortSignal.timeout(8_000), redirect: "manual" });
    const text = await res.text();
    say(text === "ok-from-daily-ai-news" ? `http://${domain} reaches this app on port 80.` : `Note: http://${domain} answered ${res.status} without this app's check file; Let's Encrypt will probably fail the same way.`);
  } catch (e) {
    say(`Note: this server could not open http://${domain} itself (${(e as Error).message}); trying anyway.`);
  } finally {
    challenges.delete(token);
  }
}

async function patchAcme(patch: Partial<AcmeState>) {
  const st = await store.state();
  await store.saveState({ acme: { ...st.acme, ...patch } });
}

async function dnsToken(): Promise<string> {
  try {
    return (await store.secrets()).dnsApiToken ?? "";
  } catch {
    return "";
  }
}

/** One certificate from the service for the current mode; renewal marks a renewal. */
async function obtain(say: (t: string) => void, renewal: boolean): Promise<{ ok: boolean; message: string }> {
  const st = await store.state();
  const domain = st.domain;
  if (!domain) return { ok: false, message: "Type your domain and save it first." };
  const mode: AcmeMode = st.acme?.mode ?? "staging";
  const token = await dnsToken();
  const method = st.acme?.method === "dns-01" && st.acme.dnsProvider && token ? "dns-01" : "http-01";
  const ip = await publicIp();
  const finish = async (ok: boolean, message: string) => {
    const at = clock.now().toISOString();
    await patchAcme({ lastAttempt: { at, ok, message, renewal }, ...(renewal ? { lastRenewal: { at, ok, message } } : {}) });
    return { ok, message };
  };
  say(`Getting a ${mode === "staging" ? "test (staging)" : "real (production)"} certificate for ${domain}, proving the domain with ${method === "http-01" ? "a check file on port 80" : `a DNS record through ${PROVIDER_NAMES[st.acme!.dnsProvider!]}`}.\n`);
  if (method === "http-01") {
    const dns = await dnsCheck(domain);
    say(`${dns.message}\n`);
    if (!dns.ok) return finish(false, dns.message);
    await selfCheckPort80(domain, (t) => say(`${t}\n`));
  }
  const account = accountFor(mode);
  let issued;
  try {
    issued = await issueCertificate({
      directoryUrl: acmeControl.directory[mode],
      domain,
      accountKeyPem: account.keyPem,
      kid: account.kid,
      email: (await store.settings()).alertEmail || undefined,
      responder: responderFor(method, st.acme?.dnsProvider, token, (t) => say(`${t}\n`)),
      say: (t) => say(`${t}\n`),
      fetch: system.fetch,
      sleep: system.sleep,
      pollEveryMs: acmeControl.pollEveryMs,
    });
  } catch (e) {
    // An account the service no longer knows is made again next time.
    if (e instanceof AcmeError && /accountDoesNotExist/.test(e.type)) writeFileSync(accountMetaFile(mode), "{}");
    return finish(false, plainAcmeProblem(e, domain, ip, method));
  }
  writeFileSync(accountMetaFile(mode), JSON.stringify({ kid: issued.kid, directory: acmeControl.directory[mode] }), { mode: 0o600 });
  mkdirSync(resolve(acmeDir(), mode), { recursive: true, mode: 0o700 });
  writeFileSync(certKeyFile(mode), issued.keyPem, { mode: 0o600 });
  writeFileSync(certFile(mode), issued.certPem, { mode: 0o644 });
  const now = clock.now().toISOString();
  await patchAcme({ certs: { ...(await store.state()).acme?.certs, [mode]: { domain, notAfter: issued.notAfter.toISOString(), issuedAt: now, method } } });
  const until = issued.notAfter.toISOString().slice(0, 10);
  if (mode === "staging") return finish(true, `The test certificate worked: Let's Encrypt's staging service confirmed that ${domain} belongs to this server (test certificate valid until ${until}; browsers do not trust test certificates). Press Switch to production to get the real certificate.`);
  const s = await serveHttps();
  if (s?.listening) return finish(true, afterHttps(domain, until));
  return finish(true, `The real certificate for ${domain} is saved (valid until ${until}) and will be renewed by itself, but HTTPS is not served yet. ${s?.problem ?? ""} ${blockedOptions(s ?? { port: httpsPort() }).join(" ")}`.trim());
}

/** What the person reads once HTTPS answers. */
export const afterHttps = (domain: string, until?: string) =>
  `HTTPS works: https://${domain}${until ? ` (certificate valid until ${until}, renewed by itself ${RENEW_BEFORE_DAYS} days before)` : ""}. The app now uses this as its address (PUBLIC_URL), saved in its own settings, and sends plain-http visits to ${domain} on to https. One step left for you: in Google Cloud (APIs and Services, Credentials, your OAuth client), add ${youtubeReturn(domain)} as an authorised redirect URI, save, then press Connect YouTube in Settings.`;

/** Starts "Get certificate" (or returns the one already running). */
export async function getCertificate(): Promise<{ job?: Job; problem?: string }> {
  const st = await store.state();
  if (!st.domain) return { problem: "Type your domain and save it first." };
  if (st.acme?.method === "dns-01" && (!st.acme.dnsProvider || !(await dnsToken()))) return { problem: "The DNS check needs a DNS provider and its API token; enter them below, or switch back to the check file on port 80." };
  return { job: startJob("https", (_job, say) => obtain(say, false)) };
}

/** Moves from the staging (test) service to the real one and gets the real certificate. */
export async function switchToProduction(): Promise<{ job?: Job; problem?: string }> {
  const st = await store.state();
  if (st.acme?.certs?.staging?.domain !== st.domain || !st.domain) return { problem: "Get a test certificate for this domain first; it proves everything works without using up Let's Encrypt's limits." };
  await patchAcme({ mode: "production" });
  return getCertificate();
}

/** Back to the test service (for a new domain, or to try again safely). */
export async function switchToStaging() {
  await patchAcme({ mode: "staging" });
}

export async function setMethod(method: "http-01" | "dns-01", provider?: string, token?: string): Promise<{ problem?: string }> {
  if (method === "http-01") {
    await patchAcme({ method });
    return {};
  }
  if (provider !== "cloudflare" && provider !== "digitalocean") return { problem: "Choose Cloudflare DNS or DigitalOcean DNS." };
  if (token?.trim()) await store.saveSecrets({ dnsApiToken: token } as any);
  if (!(await dnsToken())) return { problem: `Paste the ${PROVIDER_NAMES[provider]} API token.` };
  await patchAcme({ method, dnsProvider: provider });
  return {};
}

export async function setRedirect(on: boolean) {
  await patchAcme({ redirect: on });
  await loadSavedAddress();
}

/**
 * Renews the real certificate when it ends within 30 days. Run by the server's upkeep loop; after a
 * failure it waits 12 hours before trying again, and emails the owner at most once a day.
 */
export async function renewIfDue(): Promise<"not-due" | "renewed" | "failed" | "waiting" | "none"> {
  const st = await store.state();
  const cert = readCertificate("production");
  if (!cert || !st.domain) return "none";
  const left = cert.notAfter.getTime() - clock.now().getTime();
  if (left > RENEW_BEFORE_DAYS * 86400_000) return "not-due";
  const last = st.acme?.lastRenewal;
  if (last && !last.ok && clock.now().getTime() - Date.parse(last.at) < 12 * 3600_000) return "waiting";
  if (getJob("https")?.status === "running") return "waiting";
  if ((st.acme?.mode ?? "staging") !== "production") await patchAcme({ mode: "production" });
  const job = startJob("https", (_job, say) => obtain(say, true));
  await job.done;
  if (job.status === "ok") return "renewed";
  const now = clock.now();
  const notified = (await store.state()).acme?.failNotifiedAt;
  if (!notified || now.getTime() - Date.parse(notified) > 86400_000) {
    await patchAcme({ failNotifiedAt: now.toISOString() });
    await notifyOwner(
      "the HTTPS certificate could not be renewed",
      `Renewing the certificate for ${st.domain} failed: ${job.message}\n\nThe current certificate ends on ${cert.notAfter.toISOString().slice(0, 10)}. The app tries again every 12 hours; press Get certificate on the Server tab in Settings to try now.`,
    );
  }
  return "failed";
}

// ---------- the page ----------

export type HttpsView = {
  domain: string;
  ip: string;
  dns?: DnsCheck;
  publicUrl: string;
  httpsReadyAt: string | null;
  mode: AcmeMode;
  method: "http-01" | "dns-01";
  dnsProvider?: DnsProvider;
  hasDnsToken: boolean;
  certs: AcmeState["certs"];
  lastAttempt?: AcmeState["lastAttempt"];
  lastRenewal?: AcmeState["lastRenewal"];
  renewsOn?: string;
  redirect: boolean;
  listen: ListenStatus;
  port443: { ok: boolean; code?: string; problem?: string };
  options: string[];
  facts: ReturnType<typeof processFacts>;
  appPort: number;
  job?: Job;
};

export async function httpsView(withDns = true): Promise<HttpsView> {
  const st = await store.state();
  const domain = st.domain ?? "";
  const [ip, dns, token] = await Promise.all([publicIp(), withDns && domain ? dnsCheck(domain) : Promise.resolve(undefined), dnsToken()]);
  const listen = httpsStatus();
  const port443 = listen.listening ? { ok: true } : probePort(httpsPort());
  const prod = st.acme?.certs?.production;
  return {
    domain,
    ip,
    dns,
    publicUrl: saved.publicUrl,
    httpsReadyAt: st.httpsReadyAt ?? null,
    mode: st.acme?.mode ?? "staging",
    method: st.acme?.method ?? "http-01",
    dnsProvider: st.acme?.dnsProvider,
    hasDnsToken: Boolean(token),
    certs: st.acme?.certs,
    lastAttempt: st.acme?.lastAttempt,
    lastRenewal: st.acme?.lastRenewal,
    renewsOn: prod ? new Date(Date.parse(prod.notAfter) - RENEW_BEFORE_DAYS * 86400_000).toISOString().slice(0, 10) : undefined,
    redirect: st.acme?.redirect !== false,
    listen,
    port443,
    options: port443.ok ? [] : blockedOptions({ code: port443.code, port: httpsPort() }),
    facts: processFacts(),
    appPort: appPort(),
    job: getJob("https"),
  };
}
