// Registry audit: what the Concordium Agent Registry actually contains, measured the way the ERC-8004
// study measured Ethereum's (3–15% of registrations reach a live endpoint, 59–91% of
// reviewers are Sybil). A badge says who stands behind an agent; this audit asks how many registered
// agents can be reached, whose cards still match their on-chain hash, how concentrated ownership is,
// and how many have any outcome-graded record at all.
//
// The network-facing collectors take an injected fetch so the aggregation stays pure and testable.
import { readCapped, safeFetch, UnsafeUrlError } from './safe-fetch.js';
import { createHash } from 'node:crypto';
import { callRegistryTool, type Network } from './registry.js';

export interface RegistryAgent {
  token_id: number;
  owner_account: string;
  agent_uri: string | null;
  metadata_hash_hex: string | null;
  agent_wallet: string | null;
  status: string;
  registered_at: string | null;
}

/** What one agent card says about itself, as far as the audit needs it. */
export interface CardFacts {
  name: string | null;
  endpoints: string[];
  hasBadge: boolean;
  x402: boolean;
}

export type CardFetch = { ok: true; sha256: string; facts: CardFacts } | { ok: false; reason: 'http' | 'timeout' | 'network' | 'not_json' | 'unsafe' | 'too_large'; status?: number };

export interface AgentAuditRow {
  tokenId: number;
  owner: string;
  status: string;
  uri: string | null;
  uriHost: string | null;
  card: 'match' | 'mismatch' | 'unreachable' | 'no_uri';
  endpointLive: boolean | null;
  hasBadge: boolean;
  badgeValid: boolean | null;
  x402: boolean;
  graded: number;
}

const ADDR_RE = /^https?:\/\//i;

export function hostOf(uri: string | null): string | null {
  if (!uri || !ADDR_RE.test(uri)) return null;
  try { return new URL(uri).host.toLowerCase(); } catch { return null; }
}

/** Pull endpoints, badge and x402 flags out of an A2A / ERC-8004 card without trusting its shape. */
export function cardFacts(json: unknown): CardFacts {
  const c = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  const endpoints = new Set<string>();
  const add = (v: unknown) => { if (typeof v === 'string' && ADDR_RE.test(v)) endpoints.add(v); };
  add(c.url);
  for (const key of ['services', 'endpoints', 'additionalInterfaces']) {
    const list = c[key];
    if (Array.isArray(list)) for (const s of list) if (s && typeof s === 'object') { const o = s as Record<string, unknown>; add(o.endpoint); add(o.url); }
  }
  const text = JSON.stringify(c).toLowerCase();
  const hasBadge = text.includes('concordium') && (text.includes('badge') || text.includes('verified'));
  const x402 = c.x402Support === true || text.includes('"x402support":true');
  return { name: typeof c.name === 'string' ? c.name : null, endpoints: [...endpoints].slice(0, 4), hasBadge, x402 };
}

/**
 * Fetch a registrant's card. URIs are written by strangers, so only public http(s) hosts are fetched
 * (see safe-fetch.ts) and at most 1 MB is read. `f` is injectable for tests and then trusted as is.
 */
export async function fetchCard(uri: string, f?: typeof fetch, timeoutMs = 8_000): Promise<CardFetch> {
  let res: Response;
  try { res = f ? await f(uri, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' }) : await safeFetch(uri, { timeoutMs }); }
  catch (e) { return { ok: false, reason: e instanceof UnsafeUrlError ? 'unsafe' : e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'network' }; }
  if (!res.ok) { await res.body?.cancel(); return { ok: false, reason: 'http', status: res.status }; }
  let bytes: Uint8Array;
  try { bytes = await readCapped(res, 1 << 20); } catch { return { ok: false, reason: 'too_large' }; }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  try { return { ok: true, sha256, facts: cardFacts(JSON.parse(new TextDecoder().decode(bytes))) }; }
  catch { return { ok: false, reason: 'not_json' }; }
}

/** An endpoint is live when it answers HTTP at all below 500: auth walls and 402 paywalls count as live. Public hosts only. */
export async function endpointLive(url: string, f?: typeof fetch, timeoutMs = 6_000): Promise<boolean> {
  try { const r = f ? await f(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' }) : await safeFetch(url, { timeoutMs }); await r.body?.cancel(); return r.status < 500; }
  catch { return false; }
}

export async function listAllAgents(network: Network, opts: { fetch?: typeof fetch; pageSize?: number } = {}): Promise<RegistryAgent[]> {
  const out: RegistryAgent[] = [];
  const limit = opts.pageSize ?? 500;
  for (let offset = 0; ; offset += limit) {
    const page = await callRegistryTool<{ total: number; agents: RegistryAgent[] }>('list_agents', { network, limit, offset }, opts.fetch ? { fetch: opts.fetch } : {});
    out.push(...page.agents);
    if (page.agents.length < limit || out.length >= page.total) break;
  }
  return out;
}

/** Run `f` over `items` with at most `n` in flight. */
export async function pool<T, R>(items: T[], n: number, f: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await f(items[i]!, i); }
  }));
  return out;
}

const pct = (a: number, b: number) => (b === 0 ? null : Math.round((a / b) * 1000) / 10);

export interface AuditSummary {
  network: Network;
  at: string;
  agents: number;
  active: number;
  revoked: number;
  owners: number;
  topOwnerShare: number | null;
  ownersWithOneAgent: number;
  agentsPerOwnerMedian: number;
  duplicateUriAgents: number;
  distinctUris: number;
  hostsTop: Array<{ host: string; agents: number }>;
  card: { match: number; mismatch: number; unreachable: number; noUri: number; matchPct: number | null };
  endpoints: { checked: number; live: number; livePct: number | null; noEndpoint: number };
  badge: { claimed: number; checked: number; valid: number; validPct: number | null };
  x402Claimed: number;
  graded: { agents: number; pct: number | null };
  identityBacked: { owners: number; note: string };
  comparison: { erc8004LiveEndpointPct: string; erc8004SybilReviewerPct: string; source: string };
}

export function summarize(network: Network, rows: AgentAuditRow[], at = new Date().toISOString()): AuditSummary {
  const byOwner = new Map<string, number>();
  const byUri = new Map<string, number>();
  const byHost = new Map<string, number>();
  for (const r of rows) {
    byOwner.set(r.owner, (byOwner.get(r.owner) ?? 0) + 1);
    if (r.uri) byUri.set(r.uri, (byUri.get(r.uri) ?? 0) + 1);
    if (r.uriHost) byHost.set(r.uriHost, (byHost.get(r.uriHost) ?? 0) + 1);
  }
  const counts = [...byOwner.values()].sort((a, b) => a - b);
  const median = counts.length ? counts[Math.floor((counts.length - 1) / 2)]! : 0;
  const top = counts.length ? counts[counts.length - 1]! : 0;
  const dupAgents = [...byUri.values()].filter(n => n > 1).reduce((s, n) => s + n, 0);
  const card = { match: 0, mismatch: 0, unreachable: 0, noUri: 0 };
  for (const r of rows) {
    if (r.card === 'match') card.match++; else if (r.card === 'mismatch') card.mismatch++; else if (r.card === 'unreachable') card.unreachable++; else card.noUri++;
  }
  const withEndpointCheck = rows.filter(r => r.endpointLive !== null);
  const live = withEndpointCheck.filter(r => r.endpointLive).length;
  const reachableCards = rows.filter(r => r.card === 'match' || r.card === 'mismatch');
  const claimed = rows.filter(r => r.hasBadge).length;
  const badgeChecked = rows.filter(r => r.badgeValid !== null);
  const badgeValid = badgeChecked.filter(r => r.badgeValid).length;
  const graded = rows.filter(r => r.graded > 0).length;
  return {
    network, at,
    agents: rows.length,
    active: rows.filter(r => r.status === 'Active').length,
    revoked: rows.filter(r => r.status === 'Revoked').length,
    owners: byOwner.size,
    topOwnerShare: pct(top, rows.length),
    ownersWithOneAgent: counts.filter(n => n === 1).length,
    agentsPerOwnerMedian: median,
    duplicateUriAgents: dupAgents,
    distinctUris: byUri.size,
    hostsTop: [...byHost.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([host, agents]) => ({ host, agents })),
    card: { ...card, matchPct: pct(card.match, rows.length) },
    endpoints: { checked: withEndpointCheck.length, live, livePct: pct(live, rows.length), noEndpoint: reachableCards.length - withEndpointCheck.length },
    badge: { claimed, checked: badgeChecked.length, valid: badgeValid, validPct: pct(badgeValid, badgeChecked.length) },
    x402Claimed: rows.filter(r => r.x402).length,
    graded: { agents: graded, pct: pct(graded, rows.length) },
    identityBacked: {
      owners: byOwner.size,
      note: 'Every Concordium account is opened from an identity issued by an identity provider, so every owner here is identity-backed by protocol. One identity may open several accounts, so owner accounts are an upper bound on distinct people.',
    },
    comparison: {
      erc8004LiveEndpointPct: '3–15%',
      erc8004SybilReviewerPct: '59–91%',
      source: 'published ERC-8004 ecosystem measurements (Ethereum, BSC, Base)',
    },
  };
}
