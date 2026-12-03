import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VerdictService, type TrustService } from '@sentinel/concordium';
import { sentinelApp } from '../src/app.js';
import { fakeLLM } from './fake-llm.js';

const BUYER = '4Q6F8vgX8ESuH5B6kY47oZYssBFRea37ad4wE9Drx71HexJdvL';

function makeApp(trust: TrustService | null) {
  const service = new VerdictService({ rpcUrl: 'http://127.0.0.1:1', llm: fakeLLM({}, { verdict: 'SAFE', riskScore: 5 }) });
  return sentinelApp({ service, cardsDir: mkdtempSync(join(tmpdir(), 'c-')), network: 'testnet', baseUrl: 'https://sentinel.example', rateLimitPerMinute: 0, trust });
}

describe('/trust routes', () => {
  it('404 when trust is not configured', async () => {
    const r = await makeApp(null).request('/trust/agents/1');
    expect(r.status).toBe(404);
  });
  it('validates input and passes price in microCCD and the buyer', async () => {
    const calls: unknown[] = [];
    const trust = { assess: async (id: number, o: unknown) => { calls.push([id, o]); return { agent: { tokenId: id } }; } } as unknown as TrustService;
    const app = makeApp(trust);
    expect((await app.request('/trust/agents/abc')).status).toBe(400);
    expect((await app.request('/trust/agents/5?buyer=nope')).status).toBe(400);
    expect((await app.request('/trust/agents/5?price=-1')).status).toBe(400);
    const ok = await app.request(`/trust/agents/5?price=0.5&buyer=${BUYER}`);
    expect(ok.status).toBe(200);
    expect(calls).toEqual([[5, { buyer: BUYER, priceMicroCcd: 500_000 }]]);
  });
  it('502 when the assessment fails, without leaking the error', async () => {
    const trust = { assess: async () => { throw new Error('secret node url'); } } as unknown as TrustService;
    const r = await makeApp(trust).request('/trust/agents/5');
    expect(r.status).toBe(502);
    expect(await r.text()).not.toContain('secret');
  });
});
