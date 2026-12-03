// Claims Sentinel can resolve for any agent, and the loop that resolves them.
//
// An agent that names Sentinel's account as the resolver of a forecast gets an independent, evidenced
// resolution: Sentinel reads the public source written into the claim itself, posts the outcome with the
// sha256 of the exact data it read, and the outcome_registry contract scores the forecast. Sentinel never
// sees the probability before the agent reveals it, so it cannot shade a resolution for or against anyone.
//
// Claim kinds (claim text is at most 96 bytes, so the source is part of the claim):
//   price.above/v1:<source>:<product>:<threshold>@<unix>   true when the 1-minute candle that contains
//                                                         <unix> closes above <threshold>
//   sentinel.rug/v<rule>:solana:<mint>@<horizon>          Sentinel's own verdicts (resolved by the track resolver)
import { createHash } from 'node:crypto';
import type { Account } from './chain.js';
import type { Forecast, OutcomeChain } from './outcomes.js';

export type PriceSource = 'coinbase' | 'binance';

export interface PriceClaim { kind: 'price.above'; source: PriceSource; product: string; threshold: number; at: number }

const PRICE_RE = /^price\.above\/v1:(coinbase|binance):([A-Z0-9]{2,10}-?[A-Z0-9]{2,10}):(\d+(?:\.\d{1,8})?)@(\d{9,11})$/;

export function priceClaim(c: Omit<PriceClaim, 'kind'>): string {
  const s = `price.above/v1:${c.source}:${c.product}:${c.threshold}@${Math.floor(c.at)}`;
  if (Buffer.byteLength(s) > 96) throw new Error(`claim too long (${Buffer.byteLength(s)} > 96 bytes)`);
  if (!PRICE_RE.test(s)) throw new Error(`not a valid price claim: ${s}`);
  return s;
}

export function parsePriceClaim(claim: string): PriceClaim | null {
  const m = PRICE_RE.exec(claim);
  if (!m) return null;
  return { kind: 'price.above', source: m[1] as PriceSource, product: m[2]!, threshold: Number(m[3]), at: Number(m[4]) };
}

export interface Candle { source: PriceSource; product: string; start: number; close: number; raw: unknown }

/** The 1-minute candle that contains `at`, from the source named in the claim. */
export async function candleAt(source: PriceSource, product: string, at: number, f: typeof fetch = fetch): Promise<Candle | null> {
  const start = Math.floor(at / 60) * 60;
  if (source === 'coinbase') {
    const iso = (t: number) => new Date(t * 1000).toISOString().replace('.000', '');
    const res = await f(`https://api.exchange.coinbase.com/products/${product}/candles?granularity=60&start=${iso(start)}&end=${iso(start + 60)}`, { signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'sentinel-resolver' } });
    if (!res.ok) throw new Error(`coinbase ${product}: HTTP ${res.status}`);
    const rows = await res.json() as Array<[number, number, number, number, number, number]>;
    const row = rows.find(r => r[0] === start);
    return row ? { source, product, start, close: row[4], raw: row } : null;
  }
  const symbol = product.replace('-', '');
  const res = await f(`https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=1m&startTime=${start * 1000}&limit=1`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`binance ${symbol}: HTTP ${res.status}`);
  const rows = await res.json() as Array<[number, string, string, string, string]>;
  const row = rows.find(r => r[0] === start * 1000);
  return row ? { source, product, start, close: Number(row[4]), raw: row } : null;
}

export const evidenceOf = (c: Candle) => createHash('sha256').update(JSON.stringify({ source: c.source, product: c.product, start: c.start, raw: c.raw })).digest('hex');

export interface Resolution { seq: number; outcome: boolean; evidence: string; note: string }

/** Resolve one forecast if it is a price claim whose candle has closed; null when it is not ours to resolve yet. */
export async function resolvePrice(f: Forecast, now: number, fetcher: typeof fetch = fetch): Promise<Resolution | null> {
  const c = parsePriceClaim(f.claim);
  // Never grade a call about a minute that had already begun when it was sealed, or one past its own
  // resolves_at: its outcome was knowable at commit time, so a perfect score would mean nothing.
  if (c && (Math.floor(c.at / 60) * 60 <= f.committedAt || c.at > f.resolvesAt)) return null;
  // 30 s of slack: the contract checks block time, which may trail this clock.
  if (!c || now < Math.max(f.resolvesAt + 30, Math.floor(c.at / 60) * 60 + 60)) return null;
  const candle = await candleAt(c.source, c.product, c.at, fetcher);
  if (!candle) return null;
  return { seq: f.seq, outcome: candle.close > c.threshold, evidence: evidenceOf(candle), note: `${c.product} closed ${candle.close} vs ${c.threshold} (${c.source}, minute ${candle.start})` };
}

export interface ClaimResolverOptions {
  chain: OutcomeChain;
  /** Sentinel's resolver account: only forecasts that name it are resolved */
  account: Account;
  fetch?: typeof fetch;
  log?: (m: string) => void;
  now?: () => number;
}

/** Resolves due price claims that name Sentinel as resolver, and forfeits sealed forecasts never revealed in time. */
export class ClaimResolver {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  /** seq → unix time before which an unresolvable claim (no candle, unknown product) is not tried again */
  private readonly retryAt = new Map<number, number>();
  /** resolutions posted by this process, newest last (also on chain as Resolved events) */
  readonly posted: Array<Resolution & { txHash: string; at: number }> = [];

  constructor(private readonly o: ClaimResolverOptions) {}

  private now() { return this.o.now?.() ?? Math.floor(Date.now() / 1000); }

  async tick(): Promise<{ resolved: number; forfeited: number }> {
    if (this.running) return { resolved: 0, forfeited: 0 };
    this.running = true;
    try {
      const me = this.o.account.address.toString();
      const total = await this.o.chain.count();
      const pending: Forecast[] = [];
      for (let from = 0; from < total; from += 50) pending.push(...(await this.o.chain.forecasts(from, 50)).filter(f => f.status === 'open' || f.status === 'revealed'));
      const now = this.now();
      const due: Resolution[] = [];
      for (const f of pending) {
        if (f.resolver !== me || f.outcome != null || (this.retryAt.get(f.seq) ?? 0) > now) continue;
        try {
          const r = await resolvePrice(f, now, this.o.fetch);
          if (r) due.push(r);
          else if (parsePriceClaim(f.claim) && now > f.resolvesAt + 300) this.retryAt.set(f.seq, now + 600); // due but no candle: back off
        } catch (e) { this.retryAt.set(f.seq, now + 600); this.o.log?.(`claims · seq ${f.seq}: ${e instanceof Error ? e.message : e}`); }
      }
      // The contract reverts a whole batch if one item fails (resolved by someone else meanwhile, say):
      // a failed batch is retried one item at a time, so one bad item never blocks the others.
      let resolved = 0;
      for (let i = 0; i < due.length; i += 16) {
        const batch = due.slice(i, i + 16);
        const send = async (items: Resolution[]) => {
          const { txHash } = await this.o.chain.resolve(this.o.account, items.map(r => ({ seq: r.seq, outcome: r.outcome, evidence: r.evidence })));
          for (const r of items) { resolved++; this.posted.push({ ...r, txHash, at: now }); this.o.log?.(`claims · resolved #${r.seq}: ${r.outcome ? 'YES' : 'NO'} · ${r.note} · ${txHash.slice(0, 10)}…`); }
        };
        try { await send(batch); }
        catch (e) {
          this.o.log?.(`claims · batch of ${batch.length} failed, retrying one by one: ${e instanceof Error ? e.message : e}`);
          if (batch.length > 1) for (const r of batch) {
            try { await send([r]); } catch (e1) { this.retryAt.set(r.seq, now + 600); this.o.log?.(`claims · #${r.seq} not resolved: ${e1 instanceof Error ? e1.message : e1}`); }
          } else this.retryAt.set(batch[0]!.seq, now + 600);
        }
      }
      // Anyone may forfeit a sealed forecast past its reveal deadline; doing it keeps the scores honest.
      // 30 s of slack, as for resolving: the contract checks block time.
      const overdue = pending.filter(f => f.status === 'open' && f.probability == null && f.revealBy + 30 < now && (this.retryAt.get(f.seq) ?? 0) <= now).map(f => f.seq);
      let forfeited = 0;
      for (let i = 0; i < overdue.length; i += 16) {
        const batch = overdue.slice(i, i + 16);
        const send = async (seqs: number[]) => {
          const { txHash } = await this.o.chain.forfeit(this.o.account, seqs);
          forfeited += seqs.length;
          this.o.log?.(`claims · forfeited ${seqs.join(', ')} (never revealed) · ${txHash.slice(0, 10)}…`);
        };
        try { await send(batch); }
        catch (e) {
          this.o.log?.(`claims · forfeit batch failed, retrying one by one: ${e instanceof Error ? e.message : e}`);
          for (const q of batch.length > 1 ? batch : []) { try { await send([q]); } catch { this.retryAt.set(q, now + 600); } }
          if (batch.length === 1) this.retryAt.set(batch[0]!, now + 600);
        }
      }
      for (const [k, t] of this.retryAt) if (t <= now - 3600) this.retryAt.delete(k);
      if (this.posted.length > 500) this.posted.splice(0, this.posted.length - 500);
      return { resolved, forfeited };
    } finally { this.running = false; }
  }

  start(everyMs = 60_000): void {
    if (this.timer) return;
    const run = () => { this.tick().catch(e => this.o.log?.(`claims · tick failed: ${e instanceof Error ? e.message : e}`)); };
    run();
    this.timer = setInterval(run, everyMs);
    this.timer.unref?.();
  }

  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
}
