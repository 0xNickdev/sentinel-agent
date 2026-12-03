import { describe, expect, it } from 'vitest';
import type { Account } from '../src/chain.js';
import type { Forecast, OutcomeChain } from '../src/outcomes.js';
import { ClaimResolver, candleAt, evidenceOf, parsePriceClaim, priceClaim, resolvePrice } from '../src/claims.js';

const START = 1_796_303_760;
const coinbase = (close: number) => (async (url: string) => {
  expect(url).toContain('api.exchange.coinbase.com/products/BTC-USD/candles');
  return new Response(JSON.stringify([[START, 1, 2, 3, close, 5]]), { status: 200 });
}) as unknown as typeof fetch;

const fc = (seq: number, claim: string, o: Partial<Forecast> = {}): Forecast => ({
  seq, agentId: 7, committer: 'c', claim, commitment: '', evidence: '', probability: 0.6, resolver: 'ME', resolvesAt: START + 30,
  revealBy: START + 3600, committedAt: START - 1800, outcome: null, outcomeEvidence: '', resolvedAt: null, status: 'revealed', brier: null, ...o,
});

describe('price claims', () => {
  it('round-trips and fits the contract limit', () => {
    const s = priceClaim({ source: 'coinbase', product: 'BTC-USD', threshold: 52300.5, at: START + 12 });
    expect(s).toBe(`price.above/v1:coinbase:BTC-USD:52300.5@${START + 12}`);
    expect(parsePriceClaim(s)).toEqual({ kind: 'price.above', source: 'coinbase', product: 'BTC-USD', threshold: 52300.5, at: START + 12 });
    expect(Buffer.byteLength(s)).toBeLessThanOrEqual(96);
  });
  it('rejects anything else', () => {
    expect(parsePriceClaim('sentinel.rug/v3:solana:abc@86400')).toBeNull();
    expect(parsePriceClaim('price.above/v1:kraken:BTC-USD:1@1796303760')).toBeNull();
    expect(() => priceClaim({ source: 'coinbase', product: 'btc usd', threshold: 1, at: START })).toThrow();
  });
  it('reads the candle that contains the claim time', async () => {
    const c = await candleAt('coinbase', 'BTC-USD', START + 42, coinbase(52_400));
    expect(c?.close).toBe(52_400);
    expect(c?.start).toBe(START);
    expect(evidenceOf(c!)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('resolvePrice', () => {
  const claim = priceClaim({ source: 'coinbase', product: 'BTC-USD', threshold: 52_300, at: START + 10 });
  it('waits for the candle to close and for the contract clock', async () => {
    expect(await resolvePrice(fc(1, claim), START + 59, coinbase(1))).toBeNull();
    expect(await resolvePrice(fc(1, claim, { resolvesAt: START + 100 }), START + 120, coinbase(1))).toBeNull(); // resolvesAt + 30 not reached
  });
  it('resolves YES above and NO at or below the threshold, with evidence', async () => {
    const yes = await resolvePrice(fc(1, claim), START + 120, coinbase(52_300.01));
    expect(yes).toMatchObject({ seq: 1, outcome: true });
    expect((await resolvePrice(fc(1, claim), START + 120, coinbase(52_300)))?.outcome).toBe(false);
  });
});

describe('ClaimResolver', () => {
  it('resolves only due price claims naming it, and forfeits overdue sealed forecasts', async () => {
    const claim = priceClaim({ source: 'coinbase', product: 'BTC-USD', threshold: 52_300, at: START + 10 });
    const forecasts = [
      fc(0, claim),
      fc(1, claim, { resolver: 'SOMEONE_ELSE' }),
      fc(2, 'sentinel.rug/v3:solana:x@86400'),
      fc(3, claim, { status: 'scored', outcome: true }),
      fc(4, claim, { status: 'open', probability: null, revealBy: START + 100 }),
    ];
    const calls: string[] = [];
    const chain = {
      count: async () => forecasts.length,
      forecasts: async (from: number, limit: number) => forecasts.slice(from, from + limit),
      resolve: async (_a: Account, items: Array<{ seq: number; outcome: boolean }>) => { calls.push(`resolve ${items.map(i => `${i.seq}:${i.outcome}`).join(',')}`); return { txHash: 'aa'.repeat(32) }; },
      forfeit: async (_a: Account, seqs: number[]) => { calls.push(`forfeit ${seqs.join(',')}`); return { txHash: 'bb'.repeat(32) }; },
    } as unknown as OutcomeChain;
    const r = new ClaimResolver({ chain, account: { address: { toString: () => 'ME' } } as unknown as Account, fetch: coinbase(53_000), now: () => START + 200 });
    expect(await r.tick()).toEqual({ resolved: 2, forfeited: 1 });
    // seq 4 is sealed, but its outcome can still be posted; it scores once revealed, or forfeits
    expect(calls).toEqual(['resolve 0:true,4:true', 'forfeit 4']);
    expect(r.posted).toHaveLength(2);
  });
});
