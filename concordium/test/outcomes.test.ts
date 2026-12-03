import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AccountAddress, ContractEvent } from '@concordium/web-sdk';
import { CoverBook, OutcomeLedger, commitmentHex, committedSeqs, deriveScore, parseCcd, premiumFor, rugClaim, DEFAULT_COVER_TERMS, WORST_BRIER, type AgentScore, type CommitItem, type Forecast, type OutcomeChain } from '../src/index.js';
import type { Account } from '../src/chain.js';
import type { StoredVerdict } from '../src/service.js';

const OPERATOR_ADDR = '4Q6F8vgX8ESuH5B6kY47oZYssBFRea37ad4wE9Drx71HexJdvL';
const PAYER = '4XB5Fr1jgcp9SuqTQQwyfiY7L6CncUQuvG1dY83ASpN9S4ZDhh';
const operator = { address: AccountAddress.fromBase58(OPERATOR_ADDR), signer: null as never, label: 'op' } as Account;
const TX = (n: number) => n.toString(16).padStart(64, '0');
const T0 = 1_800_000_000;
const MINT = 'So11111111111111111111111111111111111111112';

/** Just enough of a stored verdict: a market with something at stake, a sealed probability, two specialists. */
function verdict(digest: string, p: number, liquidityUsd = 50_000, at = T0): StoredVerdict {
  return {
    mint: MINT, verdict: 'SAFE', riskScore: Math.round(p * 100), probability: { rug: p, horizon: 86_400, calibration: { source: 'none' } },
    findings: [{ agent: 'holders', riskScore: 20 }, { agent: 'market', riskScore: 40 }],
    evidence: { market: { liquidityUsd, priceUsd: 0.01, txns24h: 100, fdvUsd: 500_000, onCurve: false, priceNative: null, topVenue: 'raydium' }, liquidity: { liquidityUsd, kind: 'amm' } },
    attestation: { digest, concordiumTx: null, agentRegistry: null }, stored: { at, auditSeq: null, auditExplorer: null }, outcomes: [],
  } as unknown as StoredVerdict;
}

/** An in-memory outcome_registry with the contract's rules for what the ledger does. */
class FakeChain implements OutcomeChain {
  readonly contract = { index: 1, subindex: 0 };
  fcs: Array<Forecast & { salt?: string }> = [];
  scores = new Map<number, AgentScore>();
  calls: string[] = [];
  private score(id: number) { if (!this.scores.has(id)) this.scores.set(id, { committed: 0, revealed: 0, resolved: 0, scored: 0, forfeited: 0, brierSum: 0, yes: 0, probabilitySum: 0 }); return this.scores.get(id)!; }
  private tryScore(f: Forecast) {
    if (f.probability == null || f.outcome == null || f.status !== 'revealed') return;
    const bps = Math.round(f.probability * 10_000), b = (bps - (f.outcome ? 10_000 : 0)) ** 2;
    f.status = 'scored'; f.brier = b / WORST_BRIER;
    const s = this.score(f.agentId); s.scored++; s.brierSum += b; s.yes += f.outcome ? 1 : 0; s.probabilitySum += bps;
  }
  async commit(_s: Account, items: CommitItem[]) {
    this.calls.push(`commit:${items.length}`);
    const seqs = items.map(i => {
      if (i.reveal && commitmentHex(i.agentId, i.reveal.probabilityBps, i.reveal.salt, i.claim) !== i.commitment) throw new Error('CommitmentMismatch');
      const seq = this.fcs.length;
      this.fcs.push({ seq, agentId: i.agentId, committer: OPERATOR_ADDR, claim: i.claim, commitment: i.commitment, evidence: i.evidence ?? '', probability: i.reveal ? i.reveal.probabilityBps / 10_000 : null, resolver: i.resolver, resolvesAt: i.resolvesAt, revealBy: i.resolvesAt + i.revealWindow, committedAt: T0, outcome: null, outcomeEvidence: '', resolvedAt: null, status: i.reveal ? 'revealed' : 'open', brier: null });
      const s = this.score(i.agentId); s.committed++; if (i.reveal) s.revealed++;
      return seq;
    });
    return { seqs, txHash: TX(this.calls.length) };
  }
  async reveal(_s: Account, items: Array<{ seq: number; probabilityBps: number; salt: string }>) {
    this.calls.push(`reveal:${items.length}`);
    for (const i of items) {
      const f = this.fcs[i.seq]!;
      if (commitmentHex(f.agentId, i.probabilityBps, i.salt, f.claim) !== f.commitment) throw new Error('CommitmentMismatch');
      f.probability = i.probabilityBps / 10_000; f.status = 'revealed'; this.score(f.agentId).revealed++; this.tryScore(f);
    }
    return { txHash: TX(this.calls.length) };
  }
  async resolve(_s: Account, items: Array<{ seq: number; outcome: boolean; evidence: string }>) {
    this.calls.push(`resolve:${items.length}`);
    for (const i of items) { const f = this.fcs[i.seq]!; f.outcome = i.outcome; this.score(f.agentId).resolved++; this.tryScore(f); }
    return { txHash: TX(this.calls.length) };
  }
  async forfeit() { return { txHash: TX(0) }; }
  async setOperator() { return { txHash: TX(0) }; }
  async count() { return this.fcs.length; }
  async forecasts(from: number, limit: number) { return this.fcs.slice(from, from + limit).map(f => ({ ...f })); }
  async agent(id: number) { return { ...this.score(id) }; }
  async operator() { return null; }
}

describe('outcome registry wire format', () => {
  it('builds the commitment the contract checks: sha256(agent u64 LE ‖ bps u16 LE ‖ salt ‖ claim)', () => {
    const salt = '11'.repeat(32), claim = rugClaim(MINT);
    const id = Buffer.alloc(8); id.writeBigUInt64LE(982n);
    const p = Buffer.alloc(2); p.writeUInt16LE(2500);
    const expected = createHash('sha256').update(Buffer.concat([id, p, Buffer.from(salt, 'hex'), Buffer.from(claim)])).digest('hex');
    expect(commitmentHex(982, 2500, salt, claim)).toBe(expected);
    expect(claim).toBe(`sentinel.rug/v3:solana:${MINT}@86400`);
    expect(Buffer.byteLength(claim)).toBeLessThanOrEqual(96);
    expect(() => commitmentHex(982, 10_001, salt, claim)).toThrow();
  });

  it('reads the batch sequence numbers from the Committed events of the transaction', () => {
    const ev = (tag: number, seq: number) => { const b = Buffer.alloc(9); b[0] = tag; b.writeBigUInt64LE(BigInt(seq), 1); return tag === 1 ? b.toString('hex') : ContractEvent.fromHexString(b.toString('hex')); };
    const summary = { events: [{ tag: 'Updated', address: { index: 1n, subindex: 0n }, events: [ev(0, 7), ev(1, 7), ev(0, 8)] }, { tag: 'Updated', address: { index: 2n, subindex: 0n }, events: [ev(0, 99)] }] };
    expect(committedSeqs(summary as never, { index: 1, subindex: 0 })).toEqual([7, 8]);
  });

  it('derives Brier with forfeits at the worst score, and skill against the base rate', () => {
    // two scored forecasts (0.04 and 0.81 Brier), one yes, one forfeited
    const s = { committed: 3, revealed: 2, resolved: 2, scored: 2, forfeited: 1, brierSum: 4_000_000 + 81_000_000 + WORST_BRIER, yes: 1, probabilitySum: 9_000 };
    const d = deriveScore(s);
    expect(d.brier).toBeCloseTo((0.04 + 0.81 + 1) / 3, 4);
    expect(d.baseRate).toBe(0.5);
    expect(d.skill).toBeCloseTo(1 - ((0.04 + 0.81 + 1) / 3) / 0.25, 4);
    expect(deriveScore({ ...s, scored: 0, forfeited: 0, brierSum: 0, yes: 0, probabilitySum: 0 })).toEqual({ brier: null, baseRate: null, skill: null, meanForecast: null });
  });
});

describe('OutcomeLedger', () => {
  it('commits open forecasts for judge and specialists and a sealed one for the gateway, resolves at 24 h, then reveals', async () => {
    const chain = new FakeChain();
    const D = 'd'.repeat(64);
    const v = verdict(D, 0.12);
    let clock = T0 + 5;
    const dataDir = mkdtempSync(join(tmpdir(), 'ledger-'));
    const mk = () => new OutcomeLedger({ chain, operator, agents: { gateway: 981, judge: 982, holders: 983, market: 988 }, network: 'testnet', lookup: d => (d === D ? v : null), quickProbability: async () => 0.3, dataDir, now: () => clock });
    const ledger = mk();
    const e = await ledger.onVerdict(v);
    expect(e?.commitTx).toBeTruthy();
    expect(chain.calls).toEqual(['commit:4']);
    expect(Object.keys(e!.seqs).sort()).toEqual(['gateway', 'holders', 'judge', 'market']);
    // The judge seals the verdict's probability; the gateway's stays hidden on chain until the outcome.
    expect(chain.fcs[e!.seqs.judge!]!.probability).toBe(0.12);
    expect(chain.fcs[e!.seqs.gateway!]!.probability).toBeNull();
    expect(chain.fcs[e!.seqs.gateway!]!.claim).toBe(rugClaim(MINT));
    // A second call for the same verdict commits nothing.
    await ledger.onVerdict(v);
    expect(chain.calls).toEqual(['commit:4']);
    // Not graded yet: nothing to do.
    await ledger.tick();
    expect(chain.calls).toEqual(['commit:4']);
    // Graded rugged at 24 h: one resolve for all four, then the gateway reveals; a restart keeps the salt.
    clock = T0 + 86_400 + 60;
    v.outcomes = [{ horizon: 86_400, rugged: true, labels: ['tvl_rug'], rule: 3, liquidityBps: 10, priceBps: 100, at: clock, concordiumTx: null } as never];
    await mk().tick();
    expect(chain.calls).toEqual(['commit:4', 'resolve:4', 'reveal:1']);
    expect(chain.fcs.every(f => f.status === 'scored')).toBe(true);
    expect((await chain.agent(981)).brierSum).toBe((3000 - 10_000) ** 2);
    const report = await mk().report();
    expect(report.totals).toMatchObject({ forecasts: 4, scored: 4, forfeited: 0, agents: 4 });
    expect(report.agents.find(a => a.agentId === 982)).toMatchObject({ name: 'judge', scored: 1, brier: 0.7744 });
    expect(report.recent[0]).toMatchObject({ status: 'scored', outcome: true });
  });

  it('does not forecast tokens with nothing at stake, and keeps going when the chain fails', async () => {
    const chain = new FakeChain();
    const ledger = new OutcomeLedger({ chain, operator, agents: { judge: 982 }, network: 'testnet', lookup: () => null, now: () => T0 });
    expect(await ledger.onVerdict(verdict('e'.repeat(64), 0.1, 0))).toBeNull();
    vi.spyOn(chain, 'commit').mockRejectedValueOnce(new Error('node down'));
    const e = await ledger.onVerdict(verdict('f'.repeat(64), 0.1));
    expect(e).toMatchObject({ commitTx: null, error: 'commit: node down' });
  });
});

describe('CoverBook', () => {
  const D = 'c'.repeat(64);
  const setup = (p = 0.1, at = T0) => {
    const v = verdict(D, p, 50_000, at);
    let clock = at + 60;
    const transfer = vi.fn(async () => ({ hash: TX(77) }));
    const anchor = vi.fn(async () => ({ hash: TX(55) }));
    const book = new CoverBook({ network: 'testnet', pool: null, client: null, lookup: d => (d === D ? v : null), transfer, anchor, now: () => clock });
    return { v, book, transfer, anchor, tick: (s: number) => { clock = at + s; } };
  };

  it('prices cover from the sealed probability and refuses what it should not insure', () => {
    expect(parseCcd('2.5')).toBe(2_500_000n);
    expect(parseCcd('0')).toBeNull();
    expect(parseCcd('1.1234567')).toBeNull();
    // 5 CCD at 10% with a 25% load: 0.625 CCD
    expect(premiumFor(5_000_000n, 0.1, DEFAULT_COVER_TERMS)).toBe(625_000n);
    // never under the minimum premium
    expect(premiumFor(1_000_000n, 0.001, DEFAULT_COVER_TERMS)).toBe(50_000n);
    const { book, tick } = setup(0.1);
    expect(book.quote(D, 5_000_000n)).toMatchObject({ insurable: true, premium: '625000', probability: 0.1, validUntil: T0 + 300 });
    expect(book.quote(D, 50_000_000n)).toMatchObject({ insurable: false });
    expect(book.quote('x', 1n).reason).toMatch(/64 hex/);
    tick(301);
    expect(book.quote(D, 5_000_000n).reason).toMatch(/within 5 min/);
    expect(setup(0.6).book.quote(D, 1_000_000n).reason).toMatch(/not insurable/);
  });

  it('holds cap room for payments being settled, so concurrent buyers cannot overfill a token', () => {
    const { book } = setup(0.1);
    // per-mint cap 30 CCD, per policy 10: three reservations fill it, the fourth is refused
    for (const k of ['a', 'b', 'c']) expect(book.reserve(k, D, 10_000_000n, null).insurable).toBe(true);
    expect(book.reserve('d', D, 10_000_000n, null).reason).toMatch(/full/);
    book.release('a');
    expect(book.reserve('e', D, 10_000_000n, PAYER).insurable).toBe(true);
    expect(book.reserve('f', D, 1_000_000n, PAYER).insurable).toBe(false);
  });

  it('pays the payout when the token rugs, expires when it lives, and keeps an honest book', async () => {
    const { v, book, transfer, anchor } = setup(0.2);
    const p = book.issue({ digest: D, payout: 5_000_000n, premium: 1_250_000n, payer: PAYER, paymentTx: TX(1) });
    expect(p).toMatchObject({ status: 'open', probability: 0.2, payout: '5000000' });
    expect(book.issue({ digest: D, payout: 5_000_000n, premium: 1_250_000n, payer: PAYER, paymentTx: TX(1) })).toBeNull();
    await vi.waitFor(() => expect(book.get(TX(1))?.anchorTx).toBe(TX(55)));
    expect(anchor).toHaveBeenCalledWith(CoverBook.policyHash(p!));
    expect(book.report().book).toMatchObject({ policies: 1, open: 1, openExposure: '5000000' });
    expect(await book.tick()).toEqual([]);
    v.outcomes = [{ horizon: 86_400, rugged: true, labels: ['tvl_rug'] } as never];
    const [closed] = await book.tick();
    expect(closed).toMatchObject({ status: 'paid', payoutTx: TX(77) });
    expect(transfer).toHaveBeenCalledWith(PAYER, 5_000_000n, `sentinel cover ${TX(1).slice(0, 16)} ${D}`);
    expect(await book.tick()).toEqual([]);
    const r = book.report().book;
    // priced at P=0.2: expected loss 1 CCD on a 5 CCD payout; it rugged, so 5 CCD was paid
    expect(r).toMatchObject({ paid: 1, premiums: '1250000', expectedLoss: '1000000', realizedLoss: '5000000', calibration: 5, lossRatio: 4, openExposure: '0' });
  });
});
