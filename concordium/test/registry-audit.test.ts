import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { cardFacts, endpointLive, fetchCard, hostOf, pool, summarize, type AgentAuditRow } from '../src/registry-audit.js';

const row = (o: Partial<AgentAuditRow>): AgentAuditRow => ({
  tokenId: 0, owner: 'A', status: 'Active', uri: 'https://x.io/card.json', uriHost: 'x.io', card: 'match',
  endpointLive: true, hasBadge: false, badgeValid: null, x402: false, graded: 0, ...o,
});

describe('cardFacts', () => {
  it('collects url and service endpoints, badge and x402 flags', () => {
    const f = cardFacts({
      name: 'Judge', url: 'https://a.io/a2a', x402Support: true,
      services: [{ name: 'mcp', endpoint: 'https://a.io/mcp' }, { endpoint: 'not-a-url' }],
      capabilities: { extensions: [{ uri: 'https://docs.concordium.com/a2a-extensions/concordium-badge/v1' }] },
    });
    expect(f).toEqual({ name: 'Judge', endpoints: ['https://a.io/a2a', 'https://a.io/mcp'], hasBadge: true, x402: true });
  });
  it('survives junk', () => {
    expect(cardFacts(null)).toEqual({ name: null, endpoints: [], hasBadge: false, x402: false });
    expect(cardFacts([1, 2])).toEqual({ name: null, endpoints: [], hasBadge: false, x402: false });
  });
});

describe('hostOf', () => {
  it('lowercases hosts and rejects non-http uris', () => {
    expect(hostOf('https://API.Example.com/x')).toBe('api.example.com');
    expect(hostOf('ipfs://abc')).toBeNull();
    expect(hostOf(null)).toBeNull();
  });
});

describe('fetchCard', () => {
  it('hashes the exact bytes served', async () => {
    const body = '{"name":"n","url":"https://e.io"}';
    const f = (async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
    const r = await fetchCard('https://e.io/card', f);
    expect(r.ok && r.sha256).toBe(createHash('sha256').update(body).digest('hex'));
  });
  it('classifies failures', async () => {
    const notFound = (async () => new Response('no', { status: 404 })) as unknown as typeof fetch;
    expect(await fetchCard('https://e.io', notFound)).toEqual({ ok: false, reason: 'http', status: 404 });
    const html = (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch;
    expect(await fetchCard('https://e.io', html)).toEqual({ ok: false, reason: 'not_json' });
    const boom = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    expect(await fetchCard('https://e.io', boom)).toEqual({ ok: false, reason: 'network' });
  });
});

describe('endpointLive', () => {
  it('counts paywalls and auth walls as live, 5xx and errors as dead', async () => {
    const st = (s: number) => (async () => new Response('', { status: s })) as unknown as typeof fetch;
    expect(await endpointLive('https://e.io', st(402))).toBe(true);
    expect(await endpointLive('https://e.io', st(401))).toBe(true);
    expect(await endpointLive('https://e.io', st(503))).toBe(false);
    expect(await endpointLive('https://e.io', (async () => { throw new Error('x'); }) as unknown as typeof fetch)).toBe(false);
  });
});

describe('pool', () => {
  it('keeps order and bounds concurrency', async () => {
    let inFlight = 0, peak = 0;
    const out = await pool([1, 2, 3, 4, 5, 6], 2, async n => { inFlight++; peak = Math.max(peak, inFlight); await new Promise(r => setTimeout(r, 5)); inFlight--; return n * 2; });
    expect(out).toEqual([2, 4, 6, 8, 10, 12]);
    expect(peak).toBe(2);
  });
});

describe('summarize', () => {
  it('measures ownership concentration, card integrity, liveness, badges and grading', () => {
    const rows = [
      row({ tokenId: 1, owner: 'A', uri: 'https://dup.io/c', uriHost: 'dup.io', hasBadge: true, badgeValid: true, graded: 3 }),
      row({ tokenId: 2, owner: 'A', uri: 'https://dup.io/c', uriHost: 'dup.io', card: 'mismatch', endpointLive: false }),
      row({ tokenId: 3, owner: 'A', uri: 'https://dup.io/c', uriHost: 'dup.io', card: 'unreachable', endpointLive: null }),
      row({ tokenId: 4, owner: 'B', uri: null, uriHost: null, card: 'no_uri', endpointLive: null, status: 'Revoked' }),
    ];
    const s = summarize('testnet', rows, 't');
    expect(s.agents).toBe(4);
    expect(s.active).toBe(3);
    expect(s.revoked).toBe(1);
    expect(s.owners).toBe(2);
    expect(s.topOwnerShare).toBe(75);
    expect(s.ownersWithOneAgent).toBe(1);
    expect(s.duplicateUriAgents).toBe(3);
    expect(s.distinctUris).toBe(1);
    expect(s.hostsTop).toEqual([{ host: 'dup.io', agents: 3 }]);
    expect(s.card).toEqual({ match: 1, mismatch: 1, unreachable: 1, noUri: 1, matchPct: 25 });
    expect(s.endpoints).toEqual({ checked: 2, live: 1, livePct: 25, noEndpoint: 0 });
    expect(s.badge).toEqual({ claimed: 1, checked: 1, valid: 1, validPct: 100 });
    expect(s.graded).toEqual({ agents: 1, pct: 25 });
  });
  it('handles an empty registry', () => {
    const s = summarize('mainnet', [], 't');
    expect(s.topOwnerShare).toBeNull();
    expect(s.card.matchPct).toBeNull();
  });
});
