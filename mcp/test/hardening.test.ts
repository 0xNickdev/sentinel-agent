import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { classicalKeyFromSeed, keysFromSeed, randomSeedHex, rugToken, verifyVerdict, verifyVerdictHybrid } from '@sentinel/agents';
import { VerdictService, bindingStatement, signPossession } from '@sentinel/concordium';
import { sentinelApp } from '../src/app.js';
import { rateLimit } from '../src/hardening.js';
import { fakeLLM } from './fake-llm.js';

describe('edge hardening', () => {
  it('rate limits per client and answers 429 with retry-after', async () => {
    let t = 0;
    const app = new Hono().use(rateLimit({ perMinute: 2, now: () => t, key: c => c.req.header('x-client') ?? 'a' })).get('/x', c => c.text('ok'));
    expect((await app.request('/x')).status).toBe(200);
    expect((await app.request('/x')).status).toBe(200);
    const limited = await app.request('/x');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
    expect((await app.request('/x', { headers: { 'x-client': 'b' } })).status).toBe(200);
    t += 60_000;
    expect((await app.request('/x')).status).toBe(200);
  });

  it('rejects oversized bodies, sets security headers, publishes the PQ key and signs verdicts', async () => {
    const service = new VerdictService({ rpcUrl: 'http://127.0.0.1:1', llm: fakeLLM({ holders: 90, snipers: 90, funding: 90, creator: 90, contract: 90, market: 90, flows: 90 }, { verdict: 'DANGER', riskScore: 90 }) });
    const rug = rugToken(); service.seed(rug);
    const app = sentinelApp({ service, cardsDir: mkdtempSync(join(tmpdir(), 'c-')), network: 'testnet', baseUrl: 'https://sentinel.example', corsOrigins: ['https://site.example'] });
    const big = await app.request('/x402/verdict', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mint: 'x'.repeat(300_000) }) });
    expect(big.status).toBe(413);
    const health = await app.request('/healthz', { headers: { origin: 'https://site.example' } });
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('access-control-allow-origin')).toBe('https://site.example');
    const keys = await (await app.request('/.well-known/sentinel-keys.json')).json() as { attestation: { alg: string; publicKey: string } };
    expect(keys.attestation.alg).toBe('ML-DSA-65');
    expect(keys.attestation.publicKey).toBe(service.keys.publicKeyHex);
    const res = await app.request('/x402/verdict', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mint: rug.mint }) });
    const v = await res.json() as Parameters<typeof verifyVerdict>[0] & { attestation: { signature: Parameters<typeof verifyVerdict>[1] } };
    expect(verifyVerdict(v, v.attestation.signature, keys.attestation.publicKey)).toBe(true);
    expect(verifyVerdict({ ...v, verdict: 'SAFE' }, v.attestation.signature, keys.attestation.publicKey)).toBe(false);
    const agents = await (await app.request('/api/agents')).json() as { agents: unknown[] };
    expect(agents.agents).toHaveLength(9);
  });

  it('signs hybrid when an Ed25519 key is set, and publishes both keys with their on-chain bindings', async () => {
    const pq = keysFromSeed(randomSeedHex()), ed = classicalKeyFromSeed(randomSeedHex());
    const service = new VerdictService({ rpcUrl: 'http://127.0.0.1:1', keys: { ...pq, classical: ed }, llm: fakeLLM({ holders: 90, snipers: 90, funding: 90, creator: 90, contract: 90, market: 90, flows: 90 }, { verdict: 'DANGER', riskScore: 90 }) });
    const rug = rugToken(); service.seed(rug);
    const cardsDir = mkdtempSync(join(tmpdir(), 'c-'));
    const owner = '4XB5Fr1jgcp9SuqTQQwyfiY7L6CncUQuvG1dY83ASpN9S4ZDhh', tx = 'ab'.repeat(32);
    writeFileSync(join(cardsDir, 'registry.json'), JSON.stringify({ gateway: { tokenId: 981 }, judge: { tokenId: 982 } }));
    const statement = bindingStatement({ alg: 'ML-DSA-65', publicKeyHex: pq.publicKeyHex, owner, agents: [981, 982] });
    writeFileSync(join(cardsDir, 'pq-binding.json'), JSON.stringify({ network: 'testnet', owner, alg: 'ML-DSA-65', statement, possession: signPossession(pq.secretKey, statement), tx, explorer: 'x', at: 'now' }));
    writeFileSync(join(cardsDir, 'cis8.json'), JSON.stringify({ network: 'testnet', contract: { index: 12801, subindex: 0 }, owner, externalKey: { namespace: 'solana:x', public_key_hex: ed.publicKeyHex }, registerTx: 'cd'.repeat(32) }));
    const app = sentinelApp({ service, cardsDir, network: 'testnet', baseUrl: 'https://s.example', rateLimitPerMinute: 0 });
    const keys = await (await app.request('/.well-known/sentinel-keys.json')).json() as { attestation: { publicKey: string; binding: { tx: string; statement: string } }; classical: { publicKey: string; binding: { tx: string } } };
    expect(keys.attestation.binding).toMatchObject({ tx, statement });
    expect(keys.classical).toMatchObject({ publicKey: ed.publicKeyHex, binding: { tx: 'cd'.repeat(32) } });
    const ak = await (await app.request('/.well-known/agent-keys.json')).json() as { format: string; keys: { alg: string; agents: number[] }[] };
    expect(ak.format).toBe('agent-keys/v1');
    expect(ak.keys.map(k => [k.alg, k.agents])).toEqual([['ML-DSA-65', [981, 982]], ['Ed25519', [981, 982]]]);
    const v = await (await app.request('/x402/verdict', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mint: rug.mint }) })).json() as Parameters<typeof verifyVerdict>[0] & { attestation: { signature: Parameters<typeof verifyVerdict>[1]; classicalSignature: Parameters<typeof verifyVerdictHybrid>[2] } };
    expect(verifyVerdictHybrid(v, v.attestation.signature, v.attestation.classicalSignature, { pq: pq.publicKeyHex, classical: ed.publicKeyHex })).toBe(true);
    // A binding written for another key is not served as this key's binding.
    writeFileSync(join(cardsDir, 'pq-binding.json'), JSON.stringify({ network: 'testnet', owner, alg: 'ML-DSA-65', statement: statement.replace(/sha256:\w+/, 'sha256:' + '0'.repeat(64)), possession: '', tx, explorer: 'x', at: 'now' }));
    expect((await (await app.request('/.well-known/sentinel-keys.json')).json() as { attestation: { binding: unknown } }).attestation.binding).toBeNull();
  });

  it('streams swarm events over SSE and ends with the verdict', async () => {
    const service = new VerdictService({ rpcUrl: 'http://127.0.0.1:1', llm: fakeLLM({ holders: 10, snipers: 10, funding: 10, creator: 10, contract: 10, market: 10, flows: 10 }, { verdict: 'SAFE', riskScore: 10 }) });
    const rug = rugToken(); service.seed(rug);
    const app = sentinelApp({ service, cardsDir: mkdtempSync(join(tmpdir(), 'c-')), network: 'testnet', baseUrl: 'https://sentinel.example' });
    const res = await app.request(`/stream/verdict?mint=${rug.mint}`);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const events = (await res.text()).split('\n\n').filter(Boolean).map(b => b.split('\n')[0]!.replace('event: ', ''));
    expect(events[0]).toBe('swarm_start');
    expect(events.filter(e => e === 'agent_finding')).toHaveLength(7);
    expect(events.at(-1)).toBe('verdict');
    const bad = await (await app.request('/stream/verdict?mint=nope')).text();
    expect(bad).toContain('event: error');
  });
});

describe('abuse paths found in review', () => {
  const mk = (perHour = 20) => {
    const service = new VerdictService({ rpcUrl: 'http://127.0.0.1:1', freeRunsPerHour: perHour, llm: fakeLLM({ holders: 90, snipers: 90, funding: 90, creator: 90, contract: 90, market: 90, flows: 90 }, { verdict: 'DANGER', riskScore: 90 }) });
    const rug = rugToken(); service.seed(rug);
    return { service, mint: rug.mint, app: sentinelApp({ service, cardsDir: mkdtempSync(join(tmpdir(), 'c-')), network: 'testnet', baseUrl: 'https://sentinel.example', rateLimitPerMinute: 0 }) };
  };

  it('keys the rate limit on the address our proxy saw, not on what the client wrote', async () => {
    const { clientKey } = await import('../src/hardening.js');
    const app = new Hono().get('/k', c => c.text(clientKey(c)));
    const k = await (await app.request('/k', { headers: { 'x-forwarded-for': 'spoofed-1, 203.0.113.7' } })).text();
    expect(k).toBe('203.0.113.7');
  });

  it('refuses JSON-RPC batches on /mcp when a paywall is on', async () => {
    const service = new VerdictService({ rpcUrl: 'http://127.0.0.1:1', llm: fakeLLM({}, { verdict: 'SAFE', riskScore: 10 }) });
    const app = sentinelApp({ service, cardsDir: mkdtempSync(join(tmpdir(), 'c-')), network: 'testnet', baseUrl: 'https://s.example', rateLimitPerMinute: 0,
      paywall: { network: 'testnet', facilitatorUrl: 'http://127.0.0.1:1', payTo: '4Q6F8vgX8ESuH5B6kY47oZYssBFRea37ad4wE9Drx71HexJdvL', priceMicroCcd: '1000000', routes: ['POST /x402/verdict'] } });
    const r = await app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'sentinel_verdict', arguments: { mint: 'x' } } }]) });
    expect(r.status).toBe(400);
  });

  it('lists the paid URLs for x402 catalogs, and nothing without a paywall', async () => {
    const service = new VerdictService({ rpcUrl: 'http://127.0.0.1:1', llm: fakeLLM({}, { verdict: 'SAFE', riskScore: 10 }) });
    const base = { service, cardsDir: mkdtempSync(join(tmpdir(), 'c-')), network: 'testnet' as const, baseUrl: 'https://s.example', rateLimitPerMinute: 0 };
    const paid = sentinelApp({ ...base, paywall: { network: 'testnet', facilitatorUrl: 'http://127.0.0.1:1', payTo: '4Q6F8vgX8ESuH5B6kY47oZYssBFRea37ad4wE9Drx71HexJdvL', priceMicroCcd: '1000000', routes: ['POST /x402/verdict'] } });
    const d = await (await paid.request('/.well-known/x402-discovery.json')).json() as { schema: string; resources: { url: string; method: string }[] };
    expect(d.schema).toBe('x402-discovery/v1');
    expect(d.resources.map(r => [r.method, r.url])).toEqual([['POST', 'https://s.example/x402/verdict']]); // cover is listed only when it is on
    const free = await (await sentinelApp(base).request('/.well-known/x402-discovery.json')).json() as { resources: unknown[] };
    expect(free.resources).toEqual([]);
  });

  it('serves the free stream from cache and stops new runs past the free budget', async () => {
    const { service, mint } = mk(0);
    await expect(service.freeVerdict(mint)).rejects.toThrow(/free swarm budget/);
    const paid = await service.verdict(mint);
    expect((await service.freeVerdict(mint)).attestation.digest).toBe(paid.attestation.digest);
  });

  it('runs one paid call per payment at a time', async () => {
    const { onePaymentAtATime } = await import('../src/hardening.js');
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const app = new Hono().use(onePaymentAtATime(() => null)).post('/p', async c => { await gate; return c.text('ok'); });
    const h = { 'payment-signature': 'abc' };
    const first = app.request('/p', { method: 'POST', headers: h });
    expect((await app.request('/p', { method: 'POST', headers: h })).status).toBe(409);
    release();
    expect((await first).status).toBe(200);
  });
});
