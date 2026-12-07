// Market facts from Dexscreener's public token endpoint (no key, ~300 rpm).
// Gives what RPC alone cannot: where the token trades, how deep the pools
// are in USD, and whether anyone still trades it. This is how a dead rug
// looks different from a quiet launch.
import type { Liquidity, MarketData } from '../types.js';

const ENDPOINT = 'https://api.dexscreener.com/latest/dex/tokens/';

interface DsPair {
  dexId?: string;
  labels?: string[];
  pairCreatedAt?: number;
  priceUsd?: string;
  priceNative?: string;
  fdv?: number;
  marketCap?: number;
  liquidity?: { usd?: number; base?: number; quote?: number };
  volume?: { h24?: number };
  txns?: { h24?: { buys?: number; sells?: number } };
  priceChange?: { h1?: number; h6?: number; h24?: number };
  baseToken?: { address?: string; name?: string; symbol?: string };
}

export async function fetchMarket(mint: string, opts: { fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<MarketData | null> {
  const f = opts.fetch ?? fetch;
  const res = await f(`${ENDPOINT}${mint}`, { signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000), headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`dexscreener ${res.status}`);
  const body = (await res.json()) as { pairs?: DsPair[] | null };
  return marketFromPairs(mint, body.pairs ?? []);
}

/** Pure reducer over Dexscreener pairs, so it can be unit-tested with fixtures. */
/** Third-party text goes through the model later: keep it short and printable, nothing else. */
const clean = (s: string | undefined | null, max = 32): string | null => {
  if (typeof s !== 'string') return null;
  const t = s.replace(/[^\p{L}\p{N}\p{P}\p{Zs}$]/gu, '').trim().slice(0, max);
  return t.length ? t : null;
};

/**
 * What a seller can actually take out of a pool, in USD. Aggregators value a pool's whole depth, both sides, at the
 * pair's own price. A one-sided pool (a concentrated range holding almost only the token) or one stuck at a stale price
 * then reports millions of "liquidity" that nobody can exit into. The exit is bounded by the quote side (SOL, USDC):
 * twice the smaller side, never more than the reported total. Without the base amount the reported total stands.
 */
const isCurve = (p: DsPair) => p.dexId === 'pumpfun' || p.dexId === 'moonshot' || !!p.labels?.includes('bonding-curve');

export function exitLiquidityUsd(p: DsPair): number {
  const usd = p.liquidity?.usd ?? 0;
  if (isCurve(p)) return Math.max(0, usd); // a launchpad curve is read separately (curveLiquidityUsd)
  const base = p.liquidity?.base, px = Number(p.priceUsd);
  if (!(usd > 0) || typeof base !== 'number' || !(base >= 0) || !(px > 0)) return Math.max(0, usd);
  const baseUsd = base * px, quoteUsd = Math.max(0, usd - baseUsd);
  return Math.min(usd, 2 * Math.min(baseUsd, quoteUsd));
}

/** Drop pairs priced more than `k` times away from the median of the others: a stale pool misquotes price and FDV. */
function withoutPriceOutliers(pairs: DsPair[], k = 3): DsPair[] {
  const prices = pairs.map(p => Number(p.priceUsd)).filter(x => x > 0).sort((a, b) => a - b);
  if (prices.length < 3) return pairs;
  const med = prices[Math.floor(prices.length / 2)]!;
  const kept = pairs.filter(p => { const x = Number(p.priceUsd); return !(x > 0) || (x <= med * k && x >= med / k); });
  return kept.length ? kept : pairs;
}

export function marketFromPairs(mint: string, raw: DsPair[]): MarketData | null {
  const all = raw.filter(p => (p.baseToken?.address ?? mint) === mint);
  if (!all.length) return null;
  const pairs = withoutPriceOutliers(all);
  const sum = (sel: (p: DsPair) => number | undefined) => pairs.reduce((s, p) => s + (sel(p) ?? 0), 0);
  const top = [...pairs].sort((a, b) => exitLiquidityUsd(b) - exitLiquidityUsd(a) || (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0]!;
  const created = pairs.map(p => p.pairCreatedAt).filter((t): t is number => typeof t === 'number' && t > 0);
  const weightedChange = (key: 'h1' | 'h6' | 'h24') => {
    let w = 0, acc = 0;
    for (const p of pairs) {
      const c = p.priceChange?.[key];
      const l = exitLiquidityUsd(p);
      if (typeof c === 'number' && l > 0) { acc += c * l; w += l; }
    }
    return w > 0 ? Math.round((acc / w) * 100) / 100 : null;
  };
  return {
    source: 'dexscreener',
    symbol: clean(top.baseToken?.symbol, 16),
    name: clean(top.baseToken?.name, 48),
    priceUsd: top.priceUsd ? Number(top.priceUsd) : null,
    priceNative: Number(top.priceNative) > 0 ? Number(top.priceNative) : null,
    liquidityUsd: Math.round(sum(exitLiquidityUsd)),
    reportedLiquidityUsd: Math.round(all.reduce((t, p) => t + (p.liquidity?.usd ?? 0), 0)),
    fdvUsd: top.fdv ?? top.marketCap ?? null,
    volume24hUsd: Math.round(sum(p => p.volume?.h24)),
    txns24h: sum(p => (p.txns?.h24?.buys ?? 0) + (p.txns?.h24?.sells ?? 0)),
    priceChangePct: { h1: weightedChange('h1'), h6: weightedChange('h6'), h24: weightedChange('h24') },
    pairs: pairs.length,
    topVenue: top.dexId ?? null,
    venues: [...new Set(pairs.map(p => p.dexId).filter((d): d is string => !!d))],
    oldestPairAt: created.length ? Math.floor(Math.min(...created) / 1000) : null,
    onCurve: pairs.every(isCurve),
  };
}

/** Liquidity as the market sees it; falls back to the RPC-only guess when there is no market data. */
export function liquidityFromMarket(market: MarketData | null, rpcGuess: Liquidity): Liquidity {
  if (!market) return rpcGuess;
  if (market.onCurve) return { kind: 'bonding_curve', lockedPct: 100, quoteReserve: null, curveProgressPct: null, liquidityUsd: market.liquidityUsd, ...(market.topVenue ? { venue: market.topVenue } : {}) };
  return { kind: 'amm', lockedPct: null, quoteReserve: null, liquidityUsd: market.liquidityUsd, ...(market.topVenue ? { venue: market.topVenue } : {}) };
}
