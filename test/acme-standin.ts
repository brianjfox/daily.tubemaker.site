// A stand-in Let's Encrypt (ACME) server, answered through a fetch function: it checks each request's
// signature, nonce and address like the real one, validates HTTP-01 by asking the app for its check
// file and DNS-01 by looking up the TXT record, reads the certificate request (checking its signature)
// and issues a real X.509 certificate for the requested key, signed by a stand-in CA.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { b64u, der, OID, sanExtension, thumbprint } from "../src/ops/acme";

const utc = (d: Date) => der.tlv(0x17, Buffer.from(`${d.toISOString().slice(2, 19).replace(/[-:T]/g, "")}Z`, "ascii"));
const name = (cn: string) => der.seq(der.set(der.seq(der.oid(OID.commonName), der.utf8(cn))));

export type StandInOptions = {
  base?: string;
  /** Asks the app for http://<domain>/.well-known/acme-challenge/<token>; returns the body or undefined. */
  httpGet: (domain: string, token: string) => Promise<string | undefined>;
  /** TXT values of a name. */
  txt?: (name: string) => Promise<string[]>;
  /** How long issued certificates last (days). */
  validDays?: number;
  /** Refuse the first signed request with badNonce (tests the retry). */
  badNonceOnce?: boolean;
  /** Problem to answer new orders with, such as rate limiting. */
  orderProblem?: { type: string; detail: string };
};

export function acmeStandIn(o: StandInOptions) {
  const base = o.base ?? "https://acme.test";
  const ca = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const nonces = new Set<string>();
  const accounts = new Map<string, any>();
  const orders = new Map<string, any>();
  const authzs = new Map<string, any>();
  const certs = new Map<string, string>();
  let n = 0;
  let badNonceLeft = o.badNonceOnce ? 1 : 0;
  const log: string[] = [];
  const nonce = () => {
    const v = `n${++n}${Math.random().toString(36).slice(2)}`;
    nonces.add(v);
    return v;
  };
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "replay-nonce": nonce(), ...headers } });
  const problem = (type: string, detail: string, status = 400) => json({ type: `urn:ietf:params:acme:error:${type}`, detail }, status);

  function issue(csrDer: Buffer, notBefore: Date): string {
    const [info, , bits] = der.children(der.read(csrDer).body);
    const parts = der.children(info!.body);
    const spki = parts[2]!.raw;
    const pub = createPublicKey({ key: spki, format: "der", type: "spki" });
    if (!verify("sha256", info!.raw, { key: pub, dsaEncoding: "der" }, bits!.body.subarray(1))) throw new Error("bad CSR signature");
    const names = [...parts[3]!.raw.toString("latin1").matchAll(/\x82([\s\S])([a-z0-9.-]+)/g)].map((m) => m[2]!.slice(0, m[1]!.charCodeAt(0)));
    const notAfter = new Date(notBefore.getTime() + (o.validDays ?? 90) * 86400_000);
    const tbs = der.seq(
      der.tlv(0xa0, der.int(2)),
      der.int(Buffer.from(createHash("sha256").update(String(Math.random())).digest().subarray(0, 8))),
      der.seq(der.oid(OID.ecdsaSha256)),
      name("Stand-in ACME CA"),
      der.seq(utc(notBefore), utc(notAfter)),
      name(names[0]!),
      spki,
      der.tlv(0xa3, der.seq(sanExtension(names))),
    );
    const sig = sign("sha256", tbs, { key: ca.privateKey, dsaEncoding: "der" });
    const cert = der.seq(tbs, der.seq(der.oid(OID.ecdsaSha256)), der.bits(sig));
    return `-----BEGIN CERTIFICATE-----\n${cert.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`;
  }

  async function handle(url: string, init: RequestInit = {}): Promise<Response> {
    const path = url.slice(base.length);
    if (path === "/directory") return json({ newNonce: `${base}/new-nonce`, newAccount: `${base}/new-account`, newOrder: `${base}/new-order` });
    if (path === "/new-nonce") return new Response(null, { status: 200, headers: { "replay-nonce": nonce() } });
    if (init.method !== "POST") return new Response("not found", { status: 404 });
    // Check the signed request.
    const body = JSON.parse(String(init.body));
    const header = JSON.parse(Buffer.from(body.protected, "base64url").toString());
    if (header.alg !== "ES256") return problem("badSignatureAlgorithm", "ES256 expected");
    if (header.url !== url) return problem("unauthorized", "url in header differs");
    if (!nonces.delete(header.nonce)) return problem("badNonce", "unknown nonce");
    if (badNonceLeft > 0) {
      badNonceLeft--;
      return problem("badNonce", "try again");
    }
    const jwk = header.jwk ?? accounts.get(header.kid)?.jwk;
    if (!jwk) return problem("accountDoesNotExist", "no such account", 400);
    const ok = verify("sha256", Buffer.from(`${body.protected}.${body.payload}`), { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(body.signature, "base64url"));
    if (!ok) return problem("unauthorized", "bad signature");
    const payload = body.payload ? JSON.parse(Buffer.from(body.payload, "base64url").toString()) : undefined;
    log.push(path);

    if (path === "/new-account") {
      if (!header.jwk || !payload?.termsOfServiceAgreed) return problem("malformed", "terms not agreed");
      const kid = `${base}/acct/${thumbprint(header.jwk)}`;
      accounts.set(kid, { jwk: header.jwk, contact: payload.contact });
      return json({ status: "valid" }, 201, { location: kid });
    }
    const acct = accounts.get(header.kid);
    if (!acct) return problem("accountDoesNotExist", "unknown account");
    if (path === "/new-order") {
      if (o.orderProblem) return problem(o.orderProblem.type, o.orderProblem.detail, 429);
      const id = String(++n);
      const domain = payload.identifiers[0].value;
      const token = b64u(createHash("sha256").update(`tok${id}`).digest()).slice(0, 32);
      authzs.set(id, { status: "pending", identifier: { type: "dns", value: domain }, token, jwk: acct.jwk, challenges: ["http-01", "dns-01"].map((type) => ({ type, url: `${base}/chall/${id}/${type}`, token, status: "pending" })) });
      orders.set(id, { status: "pending", authorizations: [`${base}/authz/${id}`], finalize: `${base}/finalize/${id}`, identifiers: payload.identifiers });
      return json(orders.get(id), 201, { location: `${base}/order/${id}` });
    }
    let m: RegExpMatchArray | null;
    if ((m = path.match(/^\/authz\/(\d+)$/))) {
      const a = authzs.get(m[1]!);
      return json({ status: a.status, identifier: a.identifier, challenges: a.challenges });
    }
    if ((m = path.match(/^\/chall\/(\d+)\/(http-01|dns-01)$/))) {
      const a = authzs.get(m[1]!);
      const ch = a.challenges.find((c: any) => c.type === m![2]);
      const expected = `${a.token}.${thumbprint(a.jwk)}`;
      let good = false;
      let detail = "";
      if (ch.type === "http-01") {
        const got = await o.httpGet(a.identifier.value, a.token).catch(() => undefined);
        good = got === expected;
        detail = got === undefined ? `Fetching http://${a.identifier.value}/.well-known/acme-challenge/${a.token}: Timeout during connect (likely firewall problem)` : `Invalid response from http://${a.identifier.value}/.well-known/acme-challenge/${a.token}: 404`;
      } else {
        const values = (await o.txt?.(`_acme-challenge.${a.identifier.value}`)) ?? [];
        good = values.includes(b64u(createHash("sha256").update(expected).digest()));
        detail = `No TXT record found at _acme-challenge.${a.identifier.value}`;
      }
      ch.status = good ? "valid" : "invalid";
      a.status = good ? "valid" : "invalid";
      if (!good) ch.error = { type: `urn:ietf:params:acme:error:${ch.type === "http-01" ? (detail.startsWith("Fetching") ? "connection" : "unauthorized") : "dns"}`, detail };
      const order = orders.get(m[1]!);
      order.status = good ? "ready" : "invalid";
      return json(ch);
    }
    if ((m = path.match(/^\/finalize\/(\d+)$/))) {
      const order = orders.get(m[1]!);
      if (order.status !== "ready") return problem("orderNotReady", "order not ready", 403);
      certs.set(m[1]!, issue(Buffer.from(payload.csr, "base64url"), new Date(Date.now() - 60_000)));
      order.status = "valid";
      order.certificate = `${base}/cert/${m[1]}`;
      return json(order);
    }
    if ((m = path.match(/^\/order\/(\d+)$/))) return json(orders.get(m[1]!));
    if ((m = path.match(/^\/cert\/(\d+)$/))) return new Response(certs.get(m[1]!), { headers: { "content-type": "application/pem-certificate-chain", "replay-nonce": nonce() } });
    return problem("malformed", `unknown path ${path}`, 404);
  }
  return { base, directory: `${base}/directory`, handle, log, accounts, setOptions: (p: Partial<StandInOptions>) => Object.assign(o, p) };
}

/** A self-signed certificate and key for a name (for the HTTPS listener tests). */
export function selfSigned(domain: string, days = 90): { certPem: string; keyPem: string } {
  const k = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = k.publicKey.export({ type: "spki", format: "der" });
  const now = new Date(Date.now() - 60_000);
  const tbs = der.seq(
    der.tlv(0xa0, der.int(2)),
    der.int(7),
    der.seq(der.oid(OID.ecdsaSha256)),
    name(domain),
    der.seq(utc(now), utc(new Date(now.getTime() + days * 86400_000))),
    name(domain),
    spki,
    der.tlv(0xa3, der.seq(sanExtension([domain]))),
  );
  const sig = sign("sha256", tbs, { key: k.privateKey, dsaEncoding: "der" });
  const cert = der.seq(tbs, der.seq(der.oid(OID.ecdsaSha256)), der.bits(sig));
  return {
    certPem: `-----BEGIN CERTIFICATE-----\n${cert.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`,
    keyPem: createPrivateKey(k.privateKey.export({ type: "pkcs8", format: "pem" })).export({ type: "pkcs8", format: "pem" }).toString(),
  };
}
