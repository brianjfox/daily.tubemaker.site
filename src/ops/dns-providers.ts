// DNS-01 for Let's Encrypt through a DNS provider's API: the app adds the TXT record
// _acme-challenge.<domain>, waits until public name servers show it, and removes it afterwards.
// Cloudflare's DNS API (records only; the Cloudflare proxy is not used or changed) and DigitalOcean's.
import { system } from "./system";

export type DnsProvider = "cloudflare" | "digitalocean";
export const PROVIDER_NAMES: Record<DnsProvider, string> = { cloudflare: "Cloudflare DNS", digitalocean: "DigitalOcean DNS" };

/** The domain and each parent above it, longest first ("a.b.example.com", "b.example.com", "example.com"). */
export function zoneCandidates(name: string): string[] {
  const labels = name.split(".");
  const out: string[] = [];
  for (let i = 0; i < labels.length - 1; i++) out.push(labels.slice(i).join("."));
  return out;
}

async function call(url: string, token: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const res = await system.fetch(url, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(20_000) });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

const plain = (provider: DnsProvider, status: number, body: any) => {
  if (status === 401 || status === 403) return `${PROVIDER_NAMES[provider]} refused the token (${status}). Check that it is copied whole and may edit DNS records for this domain.`;
  const detail = body?.errors?.[0]?.message ?? body?.message ?? "";
  return `${PROVIDER_NAMES[provider]} answered ${status}${detail ? `: ${detail}` : ""}.`;
};

/** Adds the TXT record; returns what is needed to remove it. */
export async function addTxt(provider: DnsProvider, token: string, record: string, value: string): Promise<{ zone: string; id: string }> {
  if (provider === "cloudflare") {
    for (const zone of zoneCandidates(record.replace(/^_acme-challenge\./, ""))) {
      const z = await call(`https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(zone)}`, token);
      if (z.status !== 200) throw new Error(plain(provider, z.status, z.body));
      const id = z.body?.result?.[0]?.id;
      if (!id) continue;
      const r = await call(`https://api.cloudflare.com/client/v4/zones/${id}/dns_records`, token, { method: "POST", body: JSON.stringify({ type: "TXT", name: record, content: value, ttl: 60 }) });
      if (r.status !== 200 || !r.body?.result?.id) throw new Error(plain(provider, r.status, r.body));
      return { zone: id, id: r.body.result.id };
    }
    throw new Error(`None of ${zoneCandidates(record.replace(/^_acme-challenge\./, "")).join(", ")} is a domain in this Cloudflare account.`);
  }
  for (const zone of zoneCandidates(record.replace(/^_acme-challenge\./, ""))) {
    const z = await call(`https://api.digitalocean.com/v2/domains/${encodeURIComponent(zone)}`, token);
    if (z.status === 404) continue;
    if (z.status !== 200) throw new Error(plain(provider, z.status, z.body));
    const name = record.slice(0, -(zone.length + 1));
    const r = await call(`https://api.digitalocean.com/v2/domains/${encodeURIComponent(zone)}/records`, token, { method: "POST", body: JSON.stringify({ type: "TXT", name, data: value, ttl: 30 }) });
    if (r.status !== 201 && r.status !== 200) throw new Error(plain(provider, r.status, r.body));
    return { zone, id: String(r.body?.domain_record?.id ?? "") };
  }
  throw new Error(`None of ${zoneCandidates(record.replace(/^_acme-challenge\./, "")).join(", ")} is a domain in this DigitalOcean account (Networking, Domains).`);
}

export async function removeTxt(provider: DnsProvider, token: string, handle: { zone: string; id: string }): Promise<void> {
  if (!handle?.id) return;
  const url =
    provider === "cloudflare"
      ? `https://api.cloudflare.com/client/v4/zones/${handle.zone}/dns_records/${handle.id}`
      : `https://api.digitalocean.com/v2/domains/${encodeURIComponent(handle.zone)}/records/${handle.id}`;
  await call(url, token, { method: "DELETE" });
}

/** Waits until public name servers show the value (up to about 3 minutes). */
export async function waitForTxt(record: string, value: string, say: (t: string) => void, tries = 36): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    if ((await system.resolveTxt(record)).includes(value)) return true;
    if (i === 0) say(`Waiting for ${record} to show in public DNS…`);
    await system.sleep(5_000);
  }
  return false;
}
