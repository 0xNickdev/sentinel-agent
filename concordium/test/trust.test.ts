import { describe, expect, it } from 'vitest';
import type { Forecast } from '../src/outcomes.js';
import { buildEdges, decide, maxFlow, paidTrust, trackRecord, trapSignals, wilson, type Payment } from '../src/trust.js';

const fc = (seq: number, agentId: number, p: number | null, outcome: boolean | null, status: Forecast['status'] = 'scored'): Forecast => ({
  seq, agentId, committer: 'c', claim: 'x', commitment: '', evidence: '', probability: p, resolver: 'r',
  resolvesAt: 1000 + seq, revealBy: 2000, committedAt: 100, outcome, outcomeEvidence: '', resolvedAt: outcome == null ? null : 1100, status,
  brier: p == null || outcome == null ? null : (p - (outcome ? 1 : 0)) ** 2,
});
const pay = (from: string, to: string, amount = 1, at = 0, unit = 'CCD'): Payment => ({ from, to, amount, unit, sponsored: true, tx: `${from}${to}${at}`, at });

describe('wilson', () => {
  it('matches the textbook interval', () => {
    const w = wilson(8, 10)!;
    expect(w.lo).toBeCloseTo(0.4902, 3);
    expect(w.hi).toBeCloseTo(0.9433, 3);
    expect(wilson(0, 0)).toBeNull();
  });
});

describe('trackRecord', () => {
  it('scores only this agent, counts forfeits as worst, reports skill and calibration', () => {
    const fs = [fc(0, 7, 0.9, true), fc(1, 7, 0.1, false), fc(2, 7, 0.8, false), fc(3, 7, null, null, 'forfeited'), fc(4, 7, 0.5, null, 'open'), fc(5, 9, 0.9, true)];
    const r = trackRecord(7, fs, '<13060,0>');
    expect(r.format).toBe('sentinel.trackrecord/v1');
    expect(r.n).toBe(4);
    expect(r.scored).toBe(3);
    expect(r.forfeited).toBe(1);
    expect(r.open).toBe(1);
    // (0.01 + 0.01 + 0.64 + 1) / 4
    expect(r.brier).toBeCloseTo(0.415, 4);
    expect(r.baseRate).toBeCloseTo(1 / 3, 4);
    expect(r.skill).toBeCloseTo(1 - 0.415 / (2 / 9), 3);
    expect(r.hitRate.value).toBeCloseTo(2 / 3, 4);
    expect(r.calibration.reduce((s, b) => s + b.n, 0)).toBe(3);
    expect(r.source).toEqual({ contract: '<13060,0>', firstSeq: 0, lastSeq: 4 });
  });
  it('is empty but well formed for an unknown agent', () => {
    const r = trackRecord(1, [], 'c');
    expect(r.n).toBe(0);
    expect(r.brier).toBeNull();
    expect(r.hitRate.value).toBeNull();
  });
});

describe('maxFlow and paidTrust', () => {
  it('computes a classic max-flow', () => {
    const edges = buildEdges([pay('s', 'a', 3), pay('s', 'b', 2), pay('a', 't', 2), pay('b', 't', 3), pay('a', 'b', 1)]);
    // weights are amount / median (2) capped at 5
    // s→a 1.5, s→b 1, a→t 1, b→t 1.5, a→b 0.5: the cut out of s is 2.5
    expect(maxFlow(edges, ['s'], 't')).toBeCloseTo(2.5, 6);
  });
  it('gives a self-paying Sybil ring no trust, however much it pays itself', () => {
    const honest = [pay('seed', 'svc', 1), pay('seed2', 'svc', 1)];
    const ring = Array.from({ length: 50 }, (_, i) => pay(`sybil${i % 5}`, 'scam', 1, i));
    const edges = buildEdges([...honest, ...ring]);
    const scam = paidTrust(edges, ['seed', 'seed2'], ['scam']);
    expect(scam.flow).toBe(0);
    expect(scam.inbound).toBeGreaterThan(0);
    expect(scam.reachableShare).toBe(0);
    const svc = paidTrust(edges, ['seed', 'seed2'], ['svc']);
    expect(svc.reachableShare).toBe(1);
    expect(svc.payers).toBe(2);
  });
  it('caps a single large payment', () => {
    const e = buildEdges([pay('a', 'b', 1), pay('c', 'd', 1), pay('x', 'y', 1000)]);
    expect(e.find(x => x.from === 'x')!.capacity).toBe(5);
  });
  it('treats a seed that is the payee as no seed', () => {
    const t = paidTrust(buildEdges([pay('me', 'other', 1)]), ['me'], ['me']);
    expect(t.seeds).toBe(0);
    expect(t.flow).toBe(0);
  });
});

describe('trapSignals', () => {
  it('flags repeat charges and above-quote payments', () => {
    const ps = [pay('b', 's', 1, 0), pay('b', 's', 1, 10), pay('b', 's', 1, 300), pay('c', 's', 1, 500), pay('d', 's', 1, 900), pay('e', 's', 10, 1000), pay('s', 'b', 5, 40)];
    expect(trapSignals(ps, ['s'])).toEqual({ repeatCharges: 1, aboveQuote: 1, inbound: 6, payers: 4, repeatPayers: 1, abovePayers: 1 });
  });
});

describe('decide', () => {
  const good = trackRecord(7, Array.from({ length: 30 }, (_, i) => fc(i, 7, i % 2 ? 0.9 : 0.1, i % 2 === 1)), 'c');
  it('refuses unregistered and revoked agents', () => {
    expect(decide({ registered: false, active: false, badgeValid: null, cardMatches: null, record: null, trust: null, traps: null }).decision).toBe('do_not_pay');
    expect(decide({ registered: true, active: false, badgeValid: true, cardMatches: true, record: good, trust: null, traps: null }).decision).toBe('do_not_pay');
  });
  it('asks for a bond when identity is fine but nothing is proven', () => {
    const d = decide({ registered: true, active: true, badgeValid: true, cardMatches: true, record: null, trust: null, traps: null });
    expect(d.decision).toBe('pay_with_bond');
    expect(d.bondShare).toBeGreaterThan(0);
    expect(d.spendCapMultiple).toBe(1);
  });
  it('pays a proven, well-connected agent', () => {
    const trust = { flow: 5, inbound: 5, reachableShare: 1, payers: 5, seeds: 5 };
    const d = decide({ registered: true, active: true, badgeValid: true, cardMatches: true, record: good, trust, traps: { repeatCharges: 0, aboveQuote: 0, inbound: 10 } });
    expect(d.decision).toBe('pay');
    expect(d.score).toBe(99);
    expect(d.bondShare).toBe(0);
  });
  it('lets traps pull a good agent down', () => {
    const trust = { flow: 5, inbound: 5, reachableShare: 1, payers: 5, seeds: 5 };
    const d = decide({ registered: true, active: true, badgeValid: true, cardMatches: true, record: good, trust, traps: { repeatCharges: 3, aboveQuote: 2, inbound: 10, payers: 10, repeatPayers: 3, abovePayers: 2 } });
    // repeat payers 3/10 → 30·0.6 = 18; above payers 2/10 → 20·0.8 = 16
    expect(d.score).toBe(65);
    expect(d.decision).toBe('pay_with_bond');
    expect(d.reasons.some(r => r.includes('repeat the same payer'))).toBe(true);
  });
});

describe('decide: a record with one-sided outcomes', () => {
  it('says the skill is not measurable instead of claiming no record', () => {
    const d = decide({ registered: true, active: true, badgeValid: true, cardMatches: true, record: { n: 5, skill: null, forfeited: 0 } as never, trust: null, traps: null });
    expect(d.components.record).toBe(0);
    expect(d.reasons.some(r => r.includes('5 graded forecasts, all with the same outcome'))).toBe(true);
    expect(d.reasons).not.toContain('no graded track record yet');
  });
});

describe('trapSignals: one spamming account', () => {
  it('cannot drag the usual price down or outvote real payers', () => {
    const real = Array.from({ length: 6 }, (_, i) => pay(`p${i}`, 's', 100, i * 1000));
    const spam = Array.from({ length: 40 }, (_, i) => pay('x', 's', i % 2 ? 0 : 0.001, 10_000 + i));
    const t = trapSignals([...real, ...spam], ['s']);
    expect(t.aboveQuote).toBe(0); // the real 100s are not "far above" a dust median
    expect(t.payers).toBe(6); // zero and dust transfers are not payments
    const d = decide({ registered: true, active: true, badgeValid: true, cardMatches: true, record: null, trust: null, traps: t });
    expect(d.components.penalties).toBe(0);
  });
});

describe('trackRecord: only calls made ahead of the outcome, resolved by someone else', () => {
  it('drops self-resolved forecasts and claims about a moment already past at commit', () => {
    const base = fc(0, 9, 0.98, true);
    const past = { ...base, seq: 1, claim: 'price.above/v1:coinbase:BTC-USD:1@1700000000', committedAt: 1700005000, resolvesAt: 1700005100 };
    const selfResolved = { ...base, seq: 2, resolver: 'c' };
    const owner = { ...base, seq: 3, resolver: 'owner' };
    const fine = { ...base, seq: 4, claim: 'price.above/v1:coinbase:BTC-USD:1@1700000900', committedAt: 1700000000, resolvesAt: 1700000930 };
    const r = trackRecord(9, [past, selfResolved, owner, fine], 'c', 5, { selfAccounts: ['owner'] });
    expect(r.n).toBe(1);
    expect(r.excluded).toEqual({ selfResolved: 2, notAhead: 1 });
  });
  it('still counts a forfeit whoever was to resolve it', () => {
    const r = trackRecord(9, [{ ...fc(0, 9, null, null, 'forfeited'), resolver: 'c' }], 'c');
    expect(r.forfeited).toBe(1);
    expect(r.brier).toBe(1);
  });
  it('bins a probability on a bin edge into the upper bin', () => {
    const r = trackRecord(9, [fc(0, 9, 0.6, true)], 'c');
    expect(r.calibration[3]!.n).toBe(1);
    expect(r.calibration[2]!.n).toBe(0);
  });
});
