// Rug cover: insurance on a token, priced by the probability Sentinel sealed on Concordium for it.
//
// A verdict already carries P(rugged within 24 h), calibrated on the graded track and anchored before the outcome.
// Cover turns that number into a price: a buyer names a payout, pays premium = P × payout × (1 + load) over x402,
// and if the token is graded rugged at the horizon the payout goes to the paying account automatically, with a memo
// naming the policy. Each policy is anchored on chain (RegisterData) the moment it is sold.
//
// The book is the honesty test. If Sentinel's probabilities are calibrated, the payouts it makes track the expected
// loss it priced in; if it is overconfident, it pays for that in public. GET /cover shows both.
//
// Guards against the obvious ways to game it: cover is sold only for a short window after the verdict is sealed (no
// buying once the chart has already turned), never on tokens with nothing at stake, never above a probability cap
// (a likely rug is not insurable at any sane price), with caps per policy, per token and in total. A token's creator
// buying cover and then rugging is the hazard the caps contain on testnet; mainnet cover needs a signed proof of a
// position outside the creator's cluster (the engine already maps that cluster).
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { AccountAddress } from '@concordium/web-sdk';
import { HORIZONS, hasStake } from '@sentinel/engine';
import { explorerTx, registerData, transferCcd, txOutcome, type Account, type TxOutcome } from './chain.js';
import { attempt, reconcile, type PayoutStatus } from './payout-guard.js';
import type { Network } from './registry.js';
import type { StoredVerdict } from './service.js';
import { marketThen } from './track.js';

export interface CoverTerms {
  /** the grade at this horizon decides every policy */
  horizonSec: number;
  /** risk margin over the fair premium */
  load: number;
  minPremiumMicroCcd: string;
  maxPayoutMicroCcd: string;
  /** most payout open on one token */
  maxPerMintMicroCcd: string;
  /** most payout open in total */
  maxOpenMicroCcd: string;
  /** cover is sold for this long after the verdict was sealed */
  quoteWindowSec: number;
  /** above this sealed probability a token is not insurable */
  maxProbability: number;
}

export const DEFAULT_COVER_TERMS: CoverTerms = {
  horizonSec: HORIZONS.d1, load: 0.25, minPremiumMicroCcd: '50000', maxPayoutMicroCcd: '10000000', maxPerMintMicroCcd: '30000000',
  maxOpenMicroCcd: '200000000', quoteWindowSec: 300, maxProbability: 0.5,
};

export interface Policy {
  /** the x402 settlement transaction that paid the premium */
  id: string;
  digest: string;
  mint: string;
  verdict: string;
  /** the sealed P(rug) the premium was priced from */
  probability: number;
  payout: string;
  premium: string;
  payer: string;
  paymentTx: string;
  /** RegisterData transaction anchoring sha256 of the policy */
  anchorTx: string | null;
  at: number;
  /** when the grade that decides it is due */
  expiresAt: number;
  status: 'open' | 'paid' | 'expired' | 'failed' | PayoutStatus;
  payoutTx: string | null;
  reason: string | null;
}

export interface Quote {
  digest: string;
  mint: string | null;
  verdict: string | null;
  probability: number | null;
  payout: string;
  premium: string | null;
  load: number;
  horizonSec: number;
  validUntil: number | null;
  insurable: boolean;
  reason?: string;
}

export interface CoverOptions {
  network: Network;
  /** pays out and anchors; null runs the book read-only */
  pool: Account | null;
  client: ConcordiumGRPCNodeClient | null;
  lookup: (digest: string) => StoredVerdict | null | undefined;
  dataDir?: string | null;
  terms?: Partial<CoverTerms>;
  now?: () => number;
  log?: (m: string) => void;
  /** injected in tests */
  transfer?: (to: string, microCcd: bigint, memo: string) => Promise<{ hash: string }>;
  anchor?: (dataHex: string) => Promise<{ hash: string }>;
  txOutcome?: (hash: string) => Promise<TxOutcome>;
}

const DIGEST = /^[0-9a-f]{64}$/;
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** CCD as a decimal string ("2.5") → microCCD; null when not a positive amount with at most 6 decimals. */
export function parseCcd(s: string | null | undefined): bigint | null {
  const m = /^\s*(\d{1,9})(?:\.(\d{1,6}))?\s*$/.exec(s ?? '');
  if (!m) return null;
  const v = BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0') || '0');
  return v > 0n ? v : null;
}

/** premium = max(minimum, ⌈payout × p × (1 + load)⌉), in microCCD. p is read to the basis point. */
export function premiumFor(payout: bigint, probability: number, terms: CoverTerms): bigint {
  const pBps = BigInt(Math.max(0, Math.min(10_000, Math.round(probability * 10_000))));
  const loadBps = BigInt(Math.round((1 + terms.load) * 10_000));
  const fair = ceilDiv(payout * pBps * loadBps, 100_000_000n);
  const min = BigInt(terms.minPremiumMicroCcd);
  return fair > min ? fair : min;
}

export class CoverBook {
  readonly terms: CoverTerms;
  private readonly policies = new Map<string, Policy>();
  private readonly file: string | null;
  private running = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly o: CoverOptions) {
    this.terms = { ...DEFAULT_COVER_TERMS, ...o.terms };
    this.file = o.dataDir ? join(o.dataDir, 'cover.jsonl') : null;
    if (this.file && existsSync(this.file)) for (const line of readFileSync(this.file, 'utf8').split('\n')) if (line.trim()) { try { const p = JSON.parse(line) as Policy; this.policies.set(p.id, p); } catch { o.log?.('cover · skipped an unreadable line (a write cut short?)'); } }
  }

  private now() { return this.o.now?.() ?? Math.floor(Date.now() / 1000); }
  private save(p: Policy) {
    this.policies.set(p.id, p);
    if (!this.file) return;
    mkdirSync(this.o.dataDir!, { recursive: true });
    appendFileSync(this.file, JSON.stringify(p) + '\n');
  }

  /** payouts promised to payments that are being settled right now: counted against the caps until issued or dropped */
  private readonly reserved = new Map<string, { mint: string; payout: bigint; payer: string | null; until: number }>();

  private openOn(mint?: string) {
    const t = this.now();
    for (const [k, r] of this.reserved) if (r.until < t) this.reserved.delete(k);
    const open = [...this.policies.values()].filter(p => (p.status === 'open' || p.status === 'failed' || p.status === 'unconfirmed' || p.status === 'sending' || p.status === 'held') && (!mint || p.mint === mint)).reduce((s, p) => s + BigInt(p.payout), 0n);
    return open + [...this.reserved.values()].filter(r => !mint || r.mint === mint).reduce((s, r) => s + r.payout, 0n);
  }

  /**
   * Hold the cap room for a payment about to settle, so concurrent buyers cannot each see an empty pool. Returns
   * the quote re-checked with the room held (and the payer, when known, checked for cover it already holds).
   */
  reserve(key: string, digest: string, payout: bigint | null, payer: string | null): Quote {
    const q = this.quote(digest, payout, payer);
    if (!q.insurable || !q.mint) return q;
    if (payer && [...this.reserved.values()].some(r => r.mint === q.mint && r.payer === payer)) return { ...q, insurable: false, premium: null, reason: 'this account is already buying cover on this token' };
    this.reserved.set(key, { mint: q.mint, payout: BigInt(q.payout), payer, until: this.now() + 300 });
    return q;
  }
  release(key: string): void { this.reserved.delete(key); }

  /** The price of covering `payout` microCCD on the token a verdict was about, or why it cannot be covered. */
  quote(digest: string, payout: bigint | null, payer?: string | null): Quote {
    const t = this.terms;
    const no = (reason: string, v?: StoredVerdict | null): Quote => ({ digest, mint: v?.mint ?? null, verdict: v?.verdict ?? null, probability: v ? this.probabilityOf(v) : null, payout: (payout ?? 0n).toString(), premium: null, load: t.load, horizonSec: t.horizonSec, validUntil: null, insurable: false, reason });
    if (!DIGEST.test(digest)) return no('digest must be 64 hex characters');
    const v = this.o.lookup(digest);
    if (!v) return no('no verdict with this digest');
    if (payout == null) return no('payout must be a positive CCD amount, e.g. 2.5');
    if (payout > BigInt(t.maxPayoutMicroCcd)) return no(`payout above the per-policy limit of ${Number(t.maxPayoutMicroCcd) / 1e6} CCD`, v);
    const validUntil = v.stored.at + t.quoteWindowSec;
    if (this.now() > validUntil) return no(`cover is sold only within ${Math.round(t.quoteWindowSec / 60)} min of the verdict; ask for a fresh verdict`, v);
    if (!hasStake(marketThen(v))) return no('nothing at stake on this token when it was judged: there is nothing to insure', v);
    const p = this.probabilityOf(v);
    if (p > t.maxProbability) return no(`sealed P(rug) ${(p * 100).toFixed(1)}% is above the ${(t.maxProbability * 100).toFixed(0)}% cap: not insurable`, v);
    if (this.openOn(v.mint) + payout > BigInt(t.maxPerMintMicroCcd)) return no('cover on this token is full', v);
    if (this.openOn() + payout > BigInt(t.maxOpenMicroCcd)) return no('the pool is fully committed; try later', v);
    if (payer && [...this.policies.values()].some(x => x.status === 'open' && x.mint === v.mint && x.payer === payer)) return no('this account already holds open cover on this token', v);
    return { digest, mint: v.mint, verdict: v.verdict, probability: p, payout: payout.toString(), premium: premiumFor(payout, p, t).toString(), load: t.load, horizonSec: t.horizonSec, validUntil, insurable: true };
  }

  /** The probability the verdict sealed for the horizon (the judge's score / 100 on verdicts sealed before calibration). */
  probabilityOf(v: StoredVerdict): number { return v.probability?.rug ?? v.riskScore / 100; }

  /** Record a policy once its premium has settled. Idempotent on the settlement transaction; anchors it in the background. */
  issue(r: { digest: string; payout: bigint; premium: bigint; payer: string; paymentTx: string }): Policy | null {
    if (!/^[0-9a-f]{64}$/i.test(r.paymentTx) || this.policies.has(r.paymentTx)) return null;
    try { AccountAddress.fromBase58(r.payer); } catch { return null; }
    const v = this.o.lookup(r.digest);
    if (!v) return null;
    const at = this.now();
    const p: Policy = { id: r.paymentTx, digest: r.digest, mint: v.mint, verdict: v.verdict, probability: this.probabilityOf(v), payout: r.payout.toString(), premium: r.premium.toString(), payer: r.payer, paymentTx: r.paymentTx, anchorTx: null, at, expiresAt: v.stored.at + this.terms.horizonSec, status: 'open', payoutTx: null, reason: null };
    this.save(p);
    this.o.log?.(`cover · issued ${Number(p.payout) / 1e6} CCD on ${v.mint.slice(0, 6)} at P=${(p.probability * 100).toFixed(1)}% for ${Number(p.premium) / 1e6} CCD · payer ${p.payer.slice(0, 8)}…`);
    void this.anchor(p);
    return p;
  }

  /** sha256 of the policy terms, anchored with RegisterData: proof of what was sold, when, at what price. */
  static policyHash(p: Policy): string {
    return createHash('sha256').update(JSON.stringify({ schema: 'sentinel.cover/1', id: p.id, digest: p.digest, mint: p.mint, probability: p.probability, payout: p.payout, premium: p.premium, payer: p.payer, expiresAt: p.expiresAt })).digest('hex');
  }

  private async anchor(p: Policy) {
    const data = CoverBook.policyHash(p);
    try {
      const tx = this.o.anchor ? await this.o.anchor(data)
        : this.o.pool && this.o.client ? await registerData(this.o.client, this.o.network, this.o.pool, data)
        : null;
      if (tx) { this.save({ ...this.policies.get(p.id)!, anchorTx: tx.hash }); this.o.log?.(`cover · anchored ${p.id.slice(0, 8)} · ${explorerTx(this.o.network, tx.hash)}`); }
    } catch (e) { this.o.log?.(`cover · anchor failed for ${p.id.slice(0, 8)}: ${e instanceof Error ? e.message : String(e)}`); }
  }

  /** Close every open policy whose verdict has been graded at the horizon: pay on a rug, expire otherwise. */
  async tick(): Promise<Policy[]> {
    if (this.running) return [];
    this.running = true;
    const made: Policy[] = [];
    try {
      for (const p of [...this.policies.values()]) {
        if (p.status !== 'open' && p.status !== 'failed' && p.status !== 'unconfirmed' && p.status !== 'sending' && p.status !== 'held') continue;
        const g = this.o.lookup(p.digest)?.outcomes?.find(x => x.horizon === this.terms.horizonSec);
        if (!g) continue;
        if (!g.rugged) { const c = { ...p, status: 'expired' as const, reason: `alive at +${this.terms.horizonSec / 3600} h` }; this.save(c); made.push(c); continue; }
        if (!this.o.transfer && !(this.o.pool && this.o.client)) { if (p.status !== 'failed') { const c = { ...p, status: 'failed' as const, reason: 'no payout pool configured' }; this.save(c); made.push(c); } continue; }
        // Never pay twice: an unconfirmed payout is looked up on chain, one cut off mid-send is held (payout-guard.ts).
        const check = this.o.txOutcome ?? (this.o.client ? (h: string) => txOutcome(this.o.client!, h) : null);
        const rec = await reconcile(p.status === 'open' ? null : { status: p.status, tx: p.payoutTx, at: p.at }, check, this.now()).catch(() => ({ next: 'wait' as const }));
        if (rec.next === 'wait') continue;
        if (rec.next === 'hold') { if (p.status !== 'held') { const c = { ...p, status: 'held' as const, at: this.now(), reason: 'the process stopped while this payout was being sent; held until someone checks the pool on chain' }; this.save(c); made.push(c); } continue; }
        const why = `rugged by +${this.terms.horizonSec / 3600} h: ${g.labels.join(', ') || 'rug'}`;
        if (rec.next === 'done') { const c = { ...p, status: 'paid' as const, reason: why }; this.save(c); made.push(c); continue; }
        const memo = `sentinel cover ${p.id.slice(0, 16)} ${p.digest}`;
        this.save({ ...p, status: 'sending', at: this.now(), reason: why });
        const sent = await attempt(() => this.o.transfer ? this.o.transfer(p.payer, BigInt(p.payout), memo) : transferCcd(this.o.client!, this.o.network, this.o.pool!, p.payer, BigInt(p.payout), memo));
        if (sent.ok) {
          const c = { ...p, status: 'paid' as const, payoutTx: sent.hash, reason: why };
          this.save(c); made.push(c);
          this.o.log?.(`cover · paid ${Number(p.payout) / 1e6} CCD to ${p.payer.slice(0, 8)}… · ${explorerTx(this.o.network, sent.hash)}`);
        } else if (sent.unconfirmed) {
          const c = { ...p, status: 'unconfirmed' as const, payoutTx: sent.unconfirmed, at: this.now(), reason: `${why} · sent, finalization not seen yet; checked on chain before any resend` };
          this.save(c); made.push(c);
        } else {
          const reason = `payout failed, retried next tick: ${sent.error}`;
          const c = { ...p, status: 'failed' as const, reason }; this.save(c); if (p.reason !== reason) made.push(c);
        }
      }
    } finally { this.running = false; }
    return made;
  }

  start(everyMs = 5 * 60_000): void {
    if (this.timer) return;
    const run = () => { this.tick().catch(e => this.o.log?.(`cover · ${e instanceof Error ? e.message : e}`)); };
    this.timer = setInterval(run, everyMs);
    this.timer.unref?.();
    setTimeout(run, 7_000).unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  get(id: string) { return this.policies.get(id) ?? null; }

  /** where premiums are paid: the pool that pays the claims */
  get payTo(): string | null { return this.o.pool?.address.toString() ?? null; }

  /**
   * The actuarial book, in microCCD. expectedLoss is Σ P × payout over decided policies: what honest probabilities say
   * the payouts should come to. calibration = realized / expected on decided policies (1 is honest; > 1 overconfident).
   */
  report(limit = 50) {
    const all = [...this.policies.values()].sort((a, b) => b.at - a.at);
    const decided = all.filter(p => p.status === 'paid' || p.status === 'expired');
    const sum = (xs: Policy[], f: (p: Policy) => bigint) => xs.reduce((s, p) => s + f(p), 0n);
    const exp = (p: Policy) => BigInt(Math.round(Number(p.payout) * p.probability));
    const premiums = sum(all, p => BigInt(p.premium));
    const expectedLoss = sum(decided, exp);
    const realizedLoss = sum(all.filter(p => p.status === 'paid'), p => BigInt(p.payout));
    const decidedPremiums = sum(decided, p => BigInt(p.premium));
    const t = this.terms;
    return {
      terms: { ...t, statement: `Name a payout up to ${Number(t.maxPayoutMicroCcd) / 1e6} CCD on a token Sentinel judged in the last ${Math.round(t.quoteWindowSec / 60)} min. Premium = sealed P(rug) × payout × ${1 + t.load}. If the token is graded rugged at +${t.horizonSec / 3600} h, the payout goes to the paying account automatically.` },
      pool: this.o.pool ? { account: this.o.pool.address.toString(), explorer: `https://${this.o.network === 'mainnet' ? '' : 'testnet.'}ccdscan.io/?dcount=1&dentity=account&daddress=${this.o.pool.address.toString()}` } : null,
      book: {
        policies: all.length, open: all.filter(p => p.status === 'open' || p.status === 'failed').length, paid: all.filter(p => p.status === 'paid').length, expired: all.filter(p => p.status === 'expired').length,
        premiums: premiums.toString(), expectedLoss: expectedLoss.toString(), realizedLoss: realizedLoss.toString(), openExposure: this.openOn().toString(),
        lossRatio: decidedPremiums > 0n ? Math.round((Number(realizedLoss) / Number(decidedPremiums)) * 1000) / 1000 : null,
        calibration: expectedLoss > 0n ? Math.round((Number(realizedLoss) / Number(expectedLoss)) * 1000) / 1000 : null,
      },
      policies: all.slice(0, limit),
    };
  }
}
