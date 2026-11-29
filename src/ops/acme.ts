// A small Let's Encrypt (ACME, RFC 8555) client built into the app, so HTTPS needs nothing installed on
// the server. It makes keys, signs each request (ES256 with an EC P-256 account key), places an order
// for one domain, answers its challenge (HTTP-01: a file the app itself serves under
// /.well-known/acme-challenge/, or DNS-01: a TXT record made through a DNS provider's API), sends the
// certificate request (CSR, built here in DER) and downloads the certificate. Every web request goes
// through the fetch it is given, so tests run it against a stand-in ACME server.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, X509Certificate, type KeyObject } from "node:crypto";

export const LETS_ENCRYPT = {
  staging: "https://acme-staging-v02.api.letsencrypt.org/directory",
  production: "https://acme-v02.api.letsencrypt.org/directory",
} as const;
export type AcmeMode = keyof typeof LETS_ENCRYPT;

export const b64u = (b: Uint8Array | string) => Buffer.from(b).toString("base64url");
const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest();

/** A new EC P-256 private key, as PKCS#8 PEM (account keys and certificate keys alike). */
export function newKeyPem(): string {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

export function publicJwk(key: KeyObject | string): { crv: string; kty: string; x: string; y: string } {
  const pub = createPublicKey(typeof key === "string" ? createPrivateKey(key) : key);
  const j = pub.export({ format: "jwk" }) as Record<string, string>;
  return { crv: j.crv!, kty: j.kty!, x: j.x!, y: j.y! };
}
/** RFC 7638 thumbprint of the account key (members in alphabetical order). */
export const thumbprint = (jwk: { crv: string; kty: string; x: string; y: string }) => b64u(sha256(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })));
export const keyAuthorization = (token: string, accountKeyPem: string) => `${token}.${thumbprint(publicJwk(accountKeyPem))}`;
/** The TXT record value for a DNS-01 challenge. */
export const dns01Value = (keyAuth: string) => b64u(sha256(keyAuth));

// ---------- DER, just enough for a certificate request ----------

function derLen(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
export const der = {
  tlv: (tag: number, body: Uint8Array) => Buffer.concat([Buffer.from([tag]), derLen(body.length), body]),
  seq: (...items: Uint8Array[]) => der.tlv(0x30, Buffer.concat(items)),
  set: (...items: Uint8Array[]) => der.tlv(0x31, Buffer.concat(items)),
  int: (n: number | Uint8Array) => {
    let b = typeof n === "number" ? Buffer.from([n]) : Buffer.from(n);
    while (b.length > 1 && b[0] === 0 && !(b[1]! & 0x80)) b = b.subarray(1);
    if (b[0]! & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
    return der.tlv(0x02, b);
  },
  oid: (dotted: string) => {
    const parts = dotted.split(".").map(Number);
    const out = [parts[0]! * 40 + parts[1]!];
    for (const p of parts.slice(2)) {
      const stack = [p & 0x7f];
      let v = p >> 7;
      while (v > 0) {
        stack.unshift((v & 0x7f) | 0x80);
        v >>= 7;
      }
      out.push(...stack);
    }
    return der.tlv(0x06, Buffer.from(out));
  },
  utf8: (s: string) => der.tlv(0x0c, Buffer.from(s, "utf8")),
  octets: (b: Uint8Array) => der.tlv(0x04, b),
  bits: (b: Uint8Array) => der.tlv(0x03, Buffer.concat([Buffer.from([0]), b])),
  /** Reads one element: its tag, its body and the bytes after it. */
  read(buf: Uint8Array, at = 0): { tag: number; body: Buffer; end: number; start: number } {
    const b = Buffer.from(buf);
    const tag = b[at]!;
    let len = b[at + 1]!;
    let p = at + 2;
    if (len & 0x80) {
      const n = len & 0x7f;
      len = 0;
      for (let i = 0; i < n; i++) len = (len << 8) | b[p + i]!;
      p += n;
    }
    return { tag, body: b.subarray(p, p + len), end: p + len, start: at };
  },
  /** The elements inside a SEQUENCE or SET body. */
  children(body: Uint8Array) {
    const out: { tag: number; body: Buffer; raw: Buffer }[] = [];
    let p = 0;
    const b = Buffer.from(body);
    while (p < b.length) {
      const e = der.read(b, p);
      out.push({ tag: e.tag, body: e.body, raw: b.subarray(p, e.end) });
      p = e.end;
    }
    return out;
  },
};
export const OID = { commonName: "2.5.4.3", ecdsaSha256: "1.2.840.10045.4.3.2", extensionRequest: "1.2.840.113549.1.9.14", subjectAltName: "2.5.29.17" };
export const sanExtension = (domains: string[]) => der.seq(der.oid(OID.subjectAltName), der.octets(der.seq(...domains.map((d) => der.tlv(0x82, Buffer.from(d, "ascii"))))));

/** A PKCS#10 certificate request for the domains, signed with the certificate key, as DER. */
export function buildCsr(domains: string[], keyPem: string): Buffer {
  const key = createPrivateKey(keyPem);
  const spki = createPublicKey(key).export({ type: "spki", format: "der" });
  const info = der.seq(
    der.int(0),
    der.seq(der.set(der.seq(der.oid(OID.commonName), der.utf8(domains[0]!)))),
    spki,
    der.tlv(0xa0, der.seq(der.oid(OID.extensionRequest), der.set(der.seq(sanExtension(domains))))),
  );
  const sig = sign("sha256", info, { key, dsaEncoding: "der" });
  return der.seq(info, der.seq(der.oid(OID.ecdsaSha256)), der.bits(sig));
}

/** When a PEM certificate (the first in a chain) stops being valid, and the names it covers. */
export function certificateInfo(pem: string): { notAfter: Date; notBefore: Date; names: string[]; issuer: string } {
  const x = new X509Certificate(pem);
  const names = (x.subjectAltName ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.startsWith("DNS:"))
    .map((s) => s.slice(4));
  return { notAfter: new Date(x.validTo), notBefore: new Date(x.validFrom), names, issuer: x.issuer.replace(/\n/g, ", ") };
}
/** Whether the certificate was made for this key. */
export function certMatchesKey(certPem: string, keyPem: string): boolean {
  try {
    return new X509Certificate(certPem).checkPrivateKey(createPrivateKey(keyPem));
  } catch {
    return false;
  }
}

// ---------- the protocol ----------

export class AcmeError extends Error {
  constructor(
    message: string,
    readonly type = "",
    readonly status = 0,
  ) {
    super(message);
  }
}

type Directory = { newNonce: string; newAccount: string; newOrder: string; meta?: { termsOfService?: string } };
export type Order = { status: string; authorizations: string[]; finalize: string; certificate?: string; error?: { detail?: string; type?: string } };
export type Challenge = { type: string; url: string; token: string; status: string; error?: { detail?: string; type?: string } };
export type Authorization = { status: string; identifier: { type: string; value: string }; challenges: Challenge[]; wildcard?: boolean };
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export class AcmeClient {
  private dir?: Directory;
  private nonce = "";
  kid: string;
  constructor(
    readonly directoryUrl: string,
    readonly accountKeyPem: string,
    opts: { kid?: string; fetch?: Fetch; sleep?: (ms: number) => Promise<void> } = {},
  ) {
    this.kid = opts.kid ?? "";
    this.doFetch = opts.fetch ?? ((u, i) => fetch(u, i));
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }
  private doFetch: Fetch;
  private sleep: (ms: number) => Promise<void>;

  async directory(): Promise<Directory> {
    if (this.dir) return this.dir;
    const res = await this.doFetch(this.directoryUrl, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new AcmeError(`The certificate service did not answer properly (${res.status}).`, "", res.status);
    this.dir = (await res.json()) as Directory;
    return this.dir;
  }
  private async freshNonce(): Promise<string> {
    if (this.nonce) {
      const n = this.nonce;
      this.nonce = "";
      return n;
    }
    const res = await this.doFetch((await this.directory()).newNonce, { method: "HEAD", signal: AbortSignal.timeout(20_000) });
    const n = res.headers.get("replay-nonce");
    if (!n) throw new AcmeError("The certificate service gave no nonce.");
    return n;
  }

  /** A signed POST; payload undefined is POST-as-GET. Retries once on a bad nonce. */
  async post(url: string, payload: unknown, opts: { useJwk?: boolean } = {}, retried = false): Promise<Response> {
    const protectedHeader: Record<string, unknown> = { alg: "ES256", nonce: await this.freshNonce(), url };
    if (opts.useJwk || !this.kid) protectedHeader.jwk = publicJwk(this.accountKeyPem);
    else protectedHeader.kid = this.kid;
    const p = b64u(JSON.stringify(protectedHeader));
    const pl = payload === undefined ? "" : b64u(JSON.stringify(payload));
    const signature = b64u(sign("sha256", Buffer.from(`${p}.${pl}`), { key: createPrivateKey(this.accountKeyPem), dsaEncoding: "ieee-p1363" }));
    const res = await this.doFetch(url, {
      method: "POST",
      headers: { "content-type": "application/jose+json" },
      body: JSON.stringify({ protected: p, payload: pl, signature }),
      signal: AbortSignal.timeout(30_000),
    });
    const n = res.headers.get("replay-nonce");
    if (n) this.nonce = n;
    if (!res.ok) {
      const problem = (await res.json().catch(() => ({}))) as { type?: string; detail?: string };
      if (problem.type === "urn:ietf:params:acme:error:badNonce" && !retried) return this.post(url, payload, opts, true);
      throw new AcmeError(problem.detail || `The certificate service refused (${res.status}).`, problem.type ?? "", res.status);
    }
    return res;
  }

  /** Makes (or finds) the account for the key; returns its address (kid). */
  async account(email?: string): Promise<string> {
    const dir = await this.directory();
    const res = await this.post(dir.newAccount, { termsOfServiceAgreed: true, ...(email ? { contact: [`mailto:${email}`] } : {}) }, { useJwk: true });
    const kid = res.headers.get("location");
    if (!kid) throw new AcmeError("The certificate service did not return an account address.");
    this.kid = kid;
    return kid;
  }
  async newOrder(domains: string[]): Promise<{ url: string; order: Order }> {
    const res = await this.post((await this.directory()).newOrder, { identifiers: domains.map((value) => ({ type: "dns", value })) });
    return { url: res.headers.get("location") ?? "", order: (await res.json()) as Order };
  }
  async get<T>(url: string): Promise<T> {
    return (await (await this.post(url, undefined)).json()) as T;
  }
  async respond(challengeUrl: string): Promise<Challenge> {
    return (await (await this.post(challengeUrl, {})).json()) as Challenge;
  }
  /** Polls until the object leaves the given in-between states. */
  async waitWhile<T extends { status: string }>(url: string, pending: string[], tries = 40, everyMs = 3000): Promise<T> {
    for (let i = 0; ; i++) {
      const o = await this.get<T>(url);
      if (!pending.includes(o.status) || i >= tries) return o;
      await this.sleep(everyMs);
    }
  }
  async finalize(finalizeUrl: string, csrDer: Uint8Array): Promise<Order> {
    return (await (await this.post(finalizeUrl, { csr: b64u(csrDer) })).json()) as Order;
  }
  async certificate(url: string): Promise<string> {
    return (await this.post(url, undefined)).text();
  }
}

/** How the challenge is answered: the app serves a file, or a DNS provider gets a TXT record. */
export type Responder =
  | { type: "http-01"; publish: (token: string, keyAuth: string) => void | Promise<void>; unpublish: (token: string) => void | Promise<void> }
  | { type: "dns-01"; publish: (recordName: string, value: string) => Promise<unknown>; unpublish: (recordName: string, value: string, handle: unknown) => Promise<void> };

export type Issued = { certPem: string; keyPem: string; kid: string; notAfter: Date };

/** The whole flow for one domain. say() gets plain progress lines. */
export async function issueCertificate(opts: {
  directoryUrl: string;
  domain: string;
  accountKeyPem: string;
  kid?: string;
  email?: string;
  responder: Responder;
  say?: (line: string) => void;
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
  pollEveryMs?: number;
}): Promise<Issued> {
  const say = opts.say ?? (() => {});
  const every = opts.pollEveryMs ?? 3000;
  const client = new AcmeClient(opts.directoryUrl, opts.accountKeyPem, { kid: opts.kid, fetch: opts.fetch, sleep: opts.sleep });
  say(`Contacting the certificate service (${new URL(opts.directoryUrl).host})…`);
  const kid = opts.kid || (await client.account(opts.email));
  if (!opts.kid) say("Account ready.");
  const { url: orderUrl, order } = await client.newOrder([opts.domain]);
  say(`Order placed for ${opts.domain}.`);
  for (const authUrl of order.authorizations) {
    const auth = await client.get<Authorization>(authUrl);
    if (auth.status === "valid") {
      say(`${auth.identifier.value} was already checked recently.`);
      continue;
    }
    const ch = auth.challenges.find((c) => c.type === opts.responder.type);
    if (!ch) throw new AcmeError(`The certificate service did not offer the ${opts.responder.type} check for ${auth.identifier.value}.`);
    const keyAuth = keyAuthorization(ch.token, opts.accountKeyPem);
    let handle: unknown;
    const record = `_acme-challenge.${auth.identifier.value}`;
    if (opts.responder.type === "http-01") {
      await opts.responder.publish(ch.token, keyAuth);
      say(`Serving the check file at http://${auth.identifier.value}/.well-known/acme-challenge/${ch.token}`);
    } else {
      handle = await opts.responder.publish(record, dns01Value(keyAuth));
      say(`TXT record ${record} is in place.`);
    }
    try {
      await client.respond(ch.url);
      say("Asked the certificate service to check…");
      const done = await client.waitWhile<Authorization>(authUrl, ["pending", "processing"], 40, every);
      if (done.status !== "valid") {
        const failed = done.challenges.find((c) => c.type === opts.responder.type);
        throw new AcmeError(failed?.error?.detail || `The check for ${auth.identifier.value} ended as "${done.status}".`, failed?.error?.type ?? "");
      }
      say(`${auth.identifier.value} checked: it belongs to this server.`);
    } finally {
      if (opts.responder.type === "http-01") await opts.responder.unpublish(ch.token);
      else await opts.responder.unpublish(record, dns01Value(keyAuth), handle).catch(() => {});
    }
  }
  const keyPem = newKeyPem();
  let fin = await client.finalize(order.finalize, buildCsr([opts.domain], keyPem));
  say("Certificate requested…");
  if (fin.status !== "valid") fin = await client.waitWhile<Order>(orderUrl, ["pending", "ready", "processing"], 40, every);
  if (fin.status !== "valid" || !fin.certificate) throw new AcmeError(fin.error?.detail || `The order ended as "${fin.status}".`, fin.error?.type ?? "");
  const certPem = await client.certificate(fin.certificate);
  if (!certMatchesKey(certPem, keyPem)) throw new AcmeError("The certificate that came back does not match the key it was asked for.");
  const info = certificateInfo(certPem);
  say(`Certificate received, valid until ${info.notAfter.toISOString().slice(0, 10)}.`);
  return { certPem, keyPem, kid, notAfter: info.notAfter };
}
