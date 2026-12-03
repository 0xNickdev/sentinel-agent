// A small, honest forecaster: the reference third-party agent that uses Sentinel's Proof-of-Outcome.
// It forecasts P(price in H minutes closes above a threshold) from a driftless random walk whose
// volatility is the realised volatility of the last hour of 1-minute candles. Nothing clever on purpose:
// the point is that its record is earned on chain, call by call, and anyone can check it.

/** Standard normal CDF (Abramowitz–Stegun 7.1.26 via erf), accurate to ~1e-7. */
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

/** Per-minute standard deviation of log returns. */
export function minuteVolatility(closes: number[]): number | null {
  const r: number[] = [];
  for (let i = 1; i < closes.length; i++) if (closes[i - 1]! > 0 && closes[i]! > 0) r.push(Math.log(closes[i]! / closes[i - 1]!));
  if (r.length < 10) return null;
  const mean = r.reduce((s, x) => s + x, 0) / r.length;
  return Math.sqrt(r.reduce((s, x) => s + (x - mean) ** 2, 0) / (r.length - 1));
}

/**
 * P(close after `horizonMin` minutes > threshold), clamped to [0.02, 0.98]: a forecaster that says 0 or 1
 * about a coin price is miscalibrated by construction.
 */
export function probabilityAbove(price: number, threshold: number, sigmaPerMin: number, horizonMin: number): number {
  const sd = sigmaPerMin * Math.sqrt(horizonMin);
  if (!(sd > 0)) return price > threshold ? 0.98 : 0.02;
  const p = 1 - normCdf(Math.log(threshold / price) / sd);
  return Math.min(0.98, Math.max(0.02, Math.round(p * 10_000) / 10_000));
}

/** Thresholds around the current price, as fractions: below, at and above, so outcomes are not all one way. */
export const THRESHOLD_OFFSETS = [-0.0015, -0.0005, 0, 0.0005, 0.0015] as const;

export function pickThreshold(price: number, round: number): number {
  const k = THRESHOLD_OFFSETS[round % THRESHOLD_OFFSETS.length]!;
  return Math.round(price * (1 + k) * 100) / 100;
}

/** Last `n` 1-minute closes from Coinbase, oldest first. */
export async function recentCloses(product: string, n = 60, f: typeof fetch = fetch): Promise<{ closes: number[]; lastStart: number }> {
  const res = await f(`https://api.exchange.coinbase.com/products/${product}/candles?granularity=60`, { signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'sentinel-forecaster' } });
  if (!res.ok) throw new Error(`coinbase ${product}: HTTP ${res.status}`);
  const rows = (await res.json() as Array<[number, number, number, number, number, number]>).sort((a, b) => a[0] - b[0]).slice(-n);
  if (!rows.length) throw new Error(`coinbase ${product}: no candles`);
  return { closes: rows.map(r => r[4]), lastStart: rows[rows.length - 1]![0] };
}
