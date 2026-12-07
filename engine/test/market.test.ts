import { describe, expect, it } from 'vitest';
import { analyze, exitLiquidityUsd, liquidityFromMarket, marketFromPairs, type MarketData, type TokenSnapshot } from '../src/index.js';

const mint = 'MintX';
const pair = (o: Record<string, unknown>) => ({ baseToken: { address: mint, symbol: 'X', name: 'X' }, dexId: 'raydium', pairCreatedAt: 1_700_000_000_000, ...o });

describe('marketFromPairs', () => {
  it('sums liquidity and volume, weights price change by liquidity, finds the top venue', () => {
    const m = marketFromPairs(mint, [
      pair({ liquidity: { usd: 1000 }, volume: { h24: 10 }, priceChange: { h24: -10 }, fdv: 50_000, priceUsd: '1' }),
      pair({ dexId: 'meteora', liquidity: { usd: 3000 }, volume: { h24: 30 }, priceChange: { h24: -50 }, txns: { h24: { buys: 2, sells: 3 } } }),
      { baseToken: { address: 'Other' }, liquidity: { usd: 999_999 } },
    ])!;
    expect(m.liquidityUsd).toBe(4000);
    expect(m.volume24hUsd).toBe(40);
    expect(m.priceChangePct.h24).toBe(-40);
    expect(m.topVenue).toBe('meteora');
    expect(m.venues.sort()).toEqual(['meteora', 'raydium']);
    expect(m.txns24h).toBe(5);
    expect(m.oldestPairAt).toBe(1_700_000_000);
    expect(m.onCurve).toBe(false);
  });
  it('returns null with no pairs and recognises a pump.fun curve', () => {
    expect(marketFromPairs(mint, [])).toBeNull();
    const m = marketFromPairs(mint, [pair({ dexId: 'pumpfun', liquidity: { usd: 5000 } })])!;
    expect(m.onCurve).toBe(true);
    expect(liquidityFromMarket(m, { kind: 'unknown', lockedPct: null, quoteReserve: null })).toMatchObject({ kind: 'bonding_curve', lockedPct: 100, liquidityUsd: 5000, venue: 'pumpfun' });
    expect(liquidityFromMarket(null, { kind: 'unknown', lockedPct: null, quoteReserve: null }).kind).toBe('unknown');
  });
});

describe('market flags', () => {
  const base = (): TokenSnapshot => ({
    chain: 'solana', mint, creator: null, at: 1_700_000_000 + 30 * 86_400,
    mintInfo: { decimals: 6, supply: 1_000_000, mintAuthority: null, freezeAuthority: null },
    holders: [], trades: [], liquidity: { kind: 'amm', lockedPct: null, quoteReserve: null }, creatorHistory: null, funders: {}, hubs: [],
  });
  it('a drained pool on a big market cap is critical; a dead pair is a warning', () => {
    const s = base();
    s.market = marketFromPairs(mint, [pair({ liquidity: { usd: 4_600 }, fdv: 2_600_000, volume: { h24: 150 }, priceChange: { h24: -9 } })]);
    const codes = analyze(s).flags.map(f => f.code);
    expect(codes).toContain('liquidity_drained');
    expect(codes).toContain('volume_dead');
    expect(codes).not.toContain('thin_liquidity');
  });
  it('deep liquidity on a large token raises nothing', () => {
    const s = base();
    s.market = marketFromPairs(mint, [pair({ liquidity: { usd: 1_100_000 }, fdv: 260_000_000, volume: { h24: 1_400_000 }, priceChange: { h24: -4 } })]);
    expect(analyze(s).flags).toEqual([]);
  });
  it('a young thin pool is only thin, not drained', () => {
    const s = base();
    s.at = 1_700_000_000 + 3600;
    s.market = marketFromPairs(mint, [pair({ liquidity: { usd: 5_000 }, fdv: 60_000, volume: { h24: 20_000 }, priceChange: { h24: -70 } })]);
    const codes = analyze(s).flags.map(f => f.code);
    expect(codes).toEqual(['thin_liquidity', 'price_collapse']);
  });
});

describe('exit liquidity', () => {
  const mint = 'Bo9jh3wsmcC2AjakLWzNmKJ3SgtZmXEcSaW7L2FAvUsU';
  const p = (dexId: string, priceUsd: string, liquidity: { usd: number; base?: number; quote?: number }, fdv: number) => ({ dexId, priceUsd, liquidity, fdv, baseToken: { address: mint, symbol: 'LIBRA' }, volume: { h24: 5 } });
  // LIBRA on 6 Dec: a drained Raydium pool, plus a one-sided Meteora range holding almost only LIBRA at a stale price.
  const drained = p('raydium', '0.001247', { usd: 2626.84, base: 1_052_986, quote: 21.2 }, 1_247_328);
  const oneSided = p('meteora', '0.08', { usd: 20_903_198, base: 261_000_000, quote: 10 }, 79_999_879);
  const snapshotWith = (m: MarketData): TokenSnapshot => ({
    chain: 'solana', mint, creator: null, at: 1_700_000_000 + 30 * 86_400, market: m,
    mintInfo: { decimals: 6, supply: 1_000_000, mintAuthority: null, freezeAuthority: null },
    holders: [], trades: [], liquidity: { kind: 'amm', lockedPct: null, quoteReserve: null }, creatorHistory: null, funders: {}, hubs: [],
  });
  const small = [p('orca', '0.00124', { usd: 106.45, base: 32_299, quote: 1.09 }, 1_240_083), p('meteora', '0.00125', { usd: 68.53, base: 27_214, quote: 0.56 }, 1_253_706)];

  it('counts what a seller can exit into, not the token side of a pool', () => {
    expect(exitLiquidityUsd(drained)).toBeGreaterThan(2500);
    expect(exitLiquidityUsd(p('meteora', '0.0012', { usd: 4_788_497, base: 3_990_000_000, quote: 3 }, 0))).toBeLessThan(10_000);
    expect(exitLiquidityUsd(p('raydium', '1', { usd: 1000 }, 0))).toBe(1000); // no breakdown: the reported figure stands
  });

  it('a stale one-sided pool no longer hides a drained token, and the market cap comes from the live pools', () => {
    const m = marketFromPairs(mint, [oneSided, drained, ...small])!;
    expect(m.liquidityUsd).toBeLessThan(5_000);
    expect(m.reportedLiquidityUsd).toBeGreaterThan(20_000_000);
    expect(m.fdvUsd).toBe(1_247_328);
    expect(m.topVenue).toBe('raydium');
    const s = snapshotWith(m);
    expect(analyze(s).flags.map(f => f.code)).toContain('liquidity_drained');
  });

  it('leaves a balanced pool as reported', () => {
    const m = marketFromPairs(mint, [p('raydium', '2', { usd: 2_000_000, base: 500_000, quote: 1_000_000 }, 50_000_000)])!;
    expect(m.liquidityUsd).toBe(2_000_000);
  });
});
