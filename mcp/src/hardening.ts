// Small, dependency-free protections at the HTTP edge. Real deployments put a
// reverse proxy in front as well; this is what the app guarantees on its own.
import { createHash } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';

export interface RateLimitOptions {
  perMinute: number;
  /** routes that never count (cards, health) */
  skip?: (c: Context) => boolean;
  /** how to identify the client; default: proxy headers, then socket address */
  key?: (c: Context) => string;
  now?: () => number;
}

/** Token bucket per client: `perMinute` requests sustained, same size burst. Memory-bounded by pruning idle clients. */
export function rateLimit(o: RateLimitOptions): MiddlewareHandler {
  const buckets = new Map<string, { tokens: number; at: number }>();
  const now = o.now ?? Date.now;
  const refillPerMs = o.perMinute / 60_000;
  const key = o.key ?? clientKey;
  let lastPrune = now();
  return async (c, next) => {
    if (o.skip?.(c)) return next();
    const t = now();
    if (t - lastPrune > 60_000) { for (const [k, b] of buckets) if (t - b.at > 120_000) buckets.delete(k); lastPrune = t; }
    const k = key(c);
    if (buckets.size > 50_000 && !buckets.has(k)) buckets.clear(); // a flood of distinct keys cannot grow memory without bound
    const b = buckets.get(k) ?? { tokens: o.perMinute, at: t };
    b.tokens = Math.min(o.perMinute, b.tokens + (t - b.at) * refillPerMs);
    b.at = t;
    if (b.tokens < 1) {
      buckets.set(k, b);
      const retry = Math.ceil((1 - b.tokens) / refillPerMs / 1000);
      return c.json({ error: 'rate limit exceeded', retryAfterSeconds: retry }, 429, { 'retry-after': String(retry) });
    }
    b.tokens -= 1;
    buckets.set(k, b);
    return next();
  };
}

/**
 * One run per payment. x402 verifies a payment, runs the handler, then settles: the same signed payment sent
 * N times at once would pass verification N times and run the paid work N times, though only one settles.
 * While a payment (or anything else its sender signed) is in flight, another request carrying it gets 409.
 */
export function onePaymentAtATime(senderOf: (header: string) => string | null): MiddlewareHandler {
  const inFlight = new Set<string>();
  return async (c, next) => {
    const sig = c.req.header('payment-signature');
    if (!sig) return next();
    const keys = [`sig:${createHash('sha256').update(sig).digest('hex')}`];
    const sender = senderOf(sig);
    if (sender) keys.push(`from:${sender}`);
    if (keys.some(k => inFlight.has(k))) return c.json({ error: 'a payment from this account is already being processed; retry when it completes', charged: false }, 409, { 'retry-after': '10' });
    for (const k of keys) inFlight.add(k);
    try { await next(); } finally { for (const k of keys) inFlight.delete(k); }
  };
}

/**
 * The client's address. The leftmost X-Forwarded-For entry is whatever the client wrote, so it is never used:
 * the entry our own proxy appended is the `TRUSTED_PROXIES`-th from the right (Railway: one hop).
 */
export function clientKey(c: Context): string {
  const hops = Math.max(1, Number(process.env.TRUSTED_PROXIES ?? 1) || 1);
  const chain = (c.req.header('x-forwarded-for') ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const fwd = chain.length ? chain[Math.max(0, chain.length - hops)] : undefined;
  const info = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
  return fwd || info || 'anonymous';
}
