// Fetching URLs that strangers wrote into the registry: only public http(s) hosts, every redirect
// re-checked, and a cap on how much of the body is read. Keeps an audit run from being pointed at
// localhost, a cloud metadata service or a private network, and from being fed a 10 GB "card".
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export class UnsafeUrlError extends Error {}

/** true for loopback, private, link-local, CGNAT, multicast, reserved and unspecified addresses (v4 and v6). */
export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x === '::' || x === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
    if (mapped) return isPrivateAddress(mapped[1]!);
    return /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x) || x.startsWith('64:ff9b:') || x.startsWith('2001:db8');
  }
  return true;
}

/** Throws unless the URL is http(s) on a host that resolves only to public addresses. */
export async function assertPublicUrl(raw: string, resolve: (h: string) => Promise<string[]> = async h => (await lookup(h, { all: true })).map(r => r.address)): Promise<URL> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new UnsafeUrlError('not a URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new UnsafeUrlError(`scheme ${u.protocol}`);
  if (u.username || u.password) throw new UnsafeUrlError('credentials in URL');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^localhost$|\.localhost$|\.internal$|\.local$/i.test(host)) throw new UnsafeUrlError(`host ${host}`);
  const addrs = isIP(host) ? [host] : await resolve(host).catch(() => { throw new UnsafeUrlError(`cannot resolve ${host}`); });
  if (!addrs.length || addrs.some(isPrivateAddress)) throw new UnsafeUrlError(`non-public address for ${host}`);
  return u;
}

export interface SafeFetchOptions { method?: string; timeoutMs?: number; maxRedirects?: number; fetch?: typeof fetch; resolve?: (h: string) => Promise<string[]> }

/** fetch with every hop checked by assertPublicUrl; redirects are followed by hand, at most `maxRedirects`. */
export async function safeFetch(raw: string, o: SafeFetchOptions = {}): Promise<Response> {
  const f = o.fetch ?? fetch;
  let url = raw;
  for (let hop = 0; ; hop++) {
    const u = await assertPublicUrl(url, o.resolve);
    const res = await f(u.toString(), { method: o.method ?? 'GET', redirect: 'manual', signal: AbortSignal.timeout(o.timeoutMs ?? 8_000) });
    if (res.status < 300 || res.status >= 400 || !res.headers.get('location')) return res;
    await res.body?.cancel();
    if (hop >= (o.maxRedirects ?? 3)) throw new UnsafeUrlError('too many redirects');
    url = new URL(res.headers.get('location')!, u).toString();
  }
}

/** Read at most `max` bytes of a body; more than that is an error, not a truncation. */
export async function readCapped(res: Response, max = 1 << 20): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) { await res.body?.cancel(); throw new UnsafeUrlError(`body ${declared} bytes > ${max}`); }
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel(); throw new UnsafeUrlError(`body > ${max} bytes`); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out;
}
