import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Forecast, OutcomeChain } from '../src/outcomes.js';
import type { StoredVerdict } from '../src/service.js';
import { canonicalDigest, issueText, sealedVerdictForecasts, TrustService } from '../src/trust-service.js';

/** A fake hosted registry MCP: answers agent_of and check_badge from tables. */
function registryFetch(agents: Record<number, unknown>, badges: Record<string, unknown>): typeof fetch {
  return (async (_url: string, init: { body: string }) => {
    const { params } = JSON.parse(init.body) as { params: { name: string; arguments: Record<string, unknown> } };
    const result = params.name === 'agent_of' ? agents[Number(params.arguments.token_id)] ?? null : params.name === 'check_badge' ? badges[String(params.arguments.id)] : null;
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } }), { status: 200 });
  }) as unknown as typeof fetch;
}

const agent = (id: number, owner: string, status = 'Active') => ({ token_id: id, owner_account: owner, agent_uri: 'https://a.io/card', metadata_hash_hex: 'h', agent_wallet: null, status, registered_at: null });
const fc = (seq: number, agentId: number, p: number, outcome: boolean): Forecast => ({ seq, agentId, committer: 'c', claim: 'x', commitment: '', evidence: '', probability: p, resolver: 'r', resolvesAt: 10, revealBy: 20, committedAt: 0, outcome, outcomeEvidence: '', resolvedAt: 11, status: 'scored', brier: (p - (outcome ? 1 : 0)) ** 2 });

function chain(fs: Forecast[]): OutcomeChain {
  return { count: async () => fs.length, forecasts: async (from: number, limit: number) => fs.slice(from, from + limit) } as unknown as OutcomeChain;
}

function cardsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trust-'));
  const pay = (from: string, to: string, at: number) => ({ from, to, amount: 1_000_000, unit: 'microCCD', sponsored: true, tx: `${from}-${to}-${at}`, at });
  writeFileSync(join(dir, 'payment-graph-testnet.json'), JSON.stringify({ network: 'testnet', at: 't', accounts: 4, agentsByAccount: {}, payments: [pay('SEED', 'GOOD', 0), pay('SEED2', 'GOOD', 100), pay('SYB1', 'SCAM', 0), pay('SYB2', 'SCAM', 500)] }));
  writeFileSync(join(dir, 'registry-audit-testnet.json'), JSON.stringify({ summary: { at: 'a' }, rows: [{ owner: 'SEED', badgeValid: true }, { owner: 'SEED2', badgeValid: true }, { owner: 'SYB1', badgeValid: false }] }));
  return dir;
}

describe('canonicalDigest', () => {
  it('ignores key order', () => {
    expect(canonicalDigest({ a: 1, b: { c: [1, 2], d: null } })).toBe(canonicalDigest({ b: { d: null, c: [1, 2] }, a: 1 }));
    expect(canonicalDigest({ a: 1 })).not.toBe(canonicalDigest({ a: 2 }));
  });
});

describe('issueText', () => {
  it('reads strings and code/message objects', () => {
    expect(issueText('x')).toBe('x');
    expect(issueText({ code: 'no_badge', message: 'card carries no badge' })).toBe('no_badge: card carries no badge');
    expect(issueText({ other: 1 })).toBe('{"other":1}');
  });
});

describe('sealedVerdictForecasts', () => {
  const v = (seq: number | null, risk: number, outcomes: StoredVerdict['outcomes']) => ({
    mint: 'M', riskScore: risk, attestation: { digest: 'd' }, stored: { at: 1000, auditSeq: seq, auditExplorer: null },
    findings: [{ agentRegistryId: 984, riskScore: 90 }, { agentRegistryId: undefined, riskScore: 10 }], outcomes,
  }) as unknown as StoredVerdict;
  it('scores anchored verdicts at one horizon under one rule, judge and specialists', () => {
    const fs = sealedVerdictForecasts([
      v(1, 80, [{ horizon: 86400, at: 2000, rule: 3, labels: [], rugged: true, liquidityBps: 0, priceBps: 0, concordiumTx: null }]),
      v(2, 20, [{ horizon: 86400, at: 2000, rule: 2, labels: [], rugged: false, liquidityBps: 0, priceBps: 0, concordiumTx: null }]),
      v(3, 20, [{ horizon: 86400, at: 2000, rule: 3, void: true, labels: [], rugged: false, liquidityBps: 0, priceBps: 0, concordiumTx: null }]),
      v(null, 20, [{ horizon: 86400, at: 2000, rule: 3, labels: [], rugged: false, liquidityBps: 0, priceBps: 0, concordiumTx: null }]),
    ], 982, 86400, 3);
    expect(fs.map(f => [f.agentId, f.probability, f.outcome])).toEqual([[982, 0.8, true], [984, 0.9, true]]);
    expect(fs[0]!.committedAt).toBe(1000);
    expect(fs[0]!.resolvesAt).toBe(87400);
  });
});

describe('TrustService.assess', () => {
  const agents = { 1: agent(1, 'GOOD'), 2: agent(2, 'SCAM'), 3: agent(3, 'GONE', 'Revoked') };
  const badges = { GOOD: { agents: [{ token_id: 1, badge_valid: true, checks: { hash_matches_on_chain: true }, issues: [] }] }, SCAM: { agents: [{ token_id: 2, badge_valid: false, checks: { hash_matches_on_chain: true }, issues: [{ code: 'no_badge', message: 'no badge' }] }] } };
  const record = Array.from({ length: 30 }, (_, i) => fc(i, 1, i % 2 ? 0.9 : 0.1, i % 2 === 1));
  const svc = () => new TrustService({ network: 'testnet', cardsDir: cardsDir(), outcomes: chain(record), fetch: registryFetch(agents, badges), now: () => 1_800_000_000_000 });

  it('pays a proven agent whose income traces back to badge holders', async () => {
    const r = await svc().assess(1, { priceMicroCcd: 1_000_000 });
    expect(r.format).toBe('sentinel.should-i-pay/v1');
    expect(r.trackRecord?.n).toBe(30);
    expect(r.paidTrust?.reachableShare).toBe(1);
    expect(r.decision.decision).toBe('pay');
    expect(r.price.bondMicroCcd).toBe(0);
    expect(r.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives a self-funded agent with no badge and no record no paid trust', async () => {
    const r = await svc().assess(2, { priceMicroCcd: 1_000_000 });
    expect(r.paidTrust?.flow).toBe(0);
    expect(r.paidTrust?.inbound).toBeGreaterThan(0);
    expect(r.badge.issues).toEqual(['no_badge: no badge']);
    expect(r.decision.decision).not.toBe('pay');
    expect(r.price.bondMicroCcd).toBeGreaterThan(0);
  });

  it('reports flow from the buyer but never scores it (a seller could name its own sybil)', async () => {
    const plain = await svc().assess(2);
    const r = await svc().assess(2, { buyer: 'SYB1' });
    expect(r.evidence.buyer).toBe('SYB1');
    expect(r.paidTrustFromBuyer?.flow).toBeGreaterThan(0);
    expect(r.paidTrust).toEqual(plain.paidTrust);
    expect(r.decision.score).toBe(plain.decision.score);
  });

  it('refuses revoked and unknown agents', async () => {
    expect((await svc().assess(3)).decision.decision).toBe('do_not_pay');
    expect((await svc().assess(42)).agent.registered).toBe(false);
  });

  it('ranks graded agents', async () => {
    const top = await svc().leaderboard();
    expect(top.map(r => r.agentId)).toEqual([1]);
  });
});
