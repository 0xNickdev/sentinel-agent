// Assemble everything `should_i_pay` needs for one registered agent, with caches sized to how fast each
// source changes: the registry (30 min), sealed forecasts (2 min), badges (10 min), the payment graph and
// the audit (files written by scripts/payment-graph.ts and scripts/registry-audit.ts, refreshed in place).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectPaymentGraph, type PaymentGraph } from './paygraph.js';
import type { Forecast, OutcomeChain } from './outcomes.js';
import { callRegistryTool, type Network } from './registry.js';
import { listAllAgents, type AuditSummary, type RegistryAgent } from './registry-audit.js';
import type { StoredVerdict } from './service.js';
import { buildEdges, decide, paidTrust, trackRecord, trapSignals, type Edge, type PaidTrust, type ShouldIPay, type TrackRecord, type TrapSignals } from './trust.js';

export interface TrustServiceOptions {
  network: Exclude<Network, 'devnet'>;
  cardsDir: string;
  /** the outcome_registry contract, read-only use */
  outcomes?: OutcomeChain | null;
  outcomeContractLabel?: string;
  /** forecasts sealed elsewhere on Concordium, e.g. Sentinel's own verdicts anchored in its audit contract */
  extraForecasts?: () => Forecast[];
  extraSourceLabel?: string;
  fetch?: typeof fetch;
  log?: (m: string) => void;
  now?: () => number;
}

export interface Assessment {
  format: 'sentinel.should-i-pay/v1';
  network: Network;
  agent: { tokenId: number; registered: boolean; status: string | null; owner: string | null; wallet: string | null; uri: string | null };
  badge: { valid: boolean | null; cardMatches: boolean | null; issues: string[] };
  trackRecord: TrackRecord | null;
  /** the same record from Sentinel-sealed forecasts outside the outcome registry, when there are any */
  sealedElsewhere: TrackRecord | null;
  paidTrust: PaidTrust | null;
  traps: TrapSignals | null;
  decision: ShouldIPay;
  price: { microCcd: number | null; spendCapMicroCcd: number | null; bondMicroCcd: number | null };
  evidence: { graphAt: string | null; graphPayments: number; seeds: number; buyerSeeded: boolean; auditAt: string | null; forecastsSource: string };
  at: string;
  /** sha256 over the canonical JSON of everything above: anchor it to make the answer an Art. 12 record */
  digest: string;
}

/** The badge checker reports issues as strings or as objects with a code and a message. */
export function issueText(i: unknown): string {
  if (typeof i === 'string') return i;
  if (i && typeof i === 'object') { const o = i as Record<string, unknown>; const t = [o.code, o.message ?? o.detail].filter(x => typeof x === 'string').join(': '); if (t) return t; }
  return JSON.stringify(i);
}

interface BadgeEntry { valid: boolean | null; cardMatches: boolean | null; issues: string[]; at: number }

export function canonicalDigest(value: unknown): string {
  const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().map(k => [k, canon((v as Record<string, unknown>)[k])])) : v;
  return createHash('sha256').update(JSON.stringify(canon(value))).digest('hex');
}

/**
 * Sentinel's own verdicts as sealed forecasts. Each verdict's digest was anchored in the audit contract
 * when it was made, before its outcome, so these are sealed-before-outcome calls and may be scored. The
 * judge forecasts riskScore/100; each specialist forecasts its own riskScore/100 under its registry id.
 * Only grades made under `rule` at `horizon` that had something at stake are counted.
 */
export function sealedVerdictForecasts(verdicts: StoredVerdict[], judgeId: number, horizon: number, rule: number): Forecast[] {
  const out: Forecast[] = [];
  for (const v of verdicts) {
    if (v.stored.auditSeq == null) continue;
    const o = (v.outcomes ?? []).find(x => x.horizon === horizon && (x.rule ?? 1) === rule && !x.void);
    if (!o) continue;
    const base = { committer: 'sentinel', claim: `sentinel.rug/v${rule}:solana:${v.mint}@${horizon}`, commitment: v.attestation.digest, evidence: '', resolver: 'sentinel', resolvesAt: v.stored.at + horizon, revealBy: v.stored.at + horizon, committedAt: v.stored.at, outcome: o.rugged, outcomeEvidence: '', resolvedAt: o.at, status: 'scored' as const };
    const add = (agentId: number, risk: number) => { const p = Math.max(0, Math.min(1, risk / 100)); out.push({ ...base, seq: v.stored.auditSeq!, agentId, probability: p, brier: (p - (o.rugged ? 1 : 0)) ** 2 }); };
    add(judgeId, v.riskScore);
    for (const f of v.findings) if (typeof f.agentRegistryId === 'number') add(f.agentRegistryId, f.riskScore);
  }
  return out;
}

export class TrustService {
  private agents: Map<number, RegistryAgent> = new Map();
  private agentsAt = 0;
  private forecasts: Forecast[] = [];
  private forecastsAt = 0;
  private readonly badges = new Map<string, Map<number, BadgeEntry>>();
  private graph: PaymentGraph | null = null;
  private edges: Edge[] = [];
  private seedOwners: string[] = [];
  private audit: AuditSummary | null = null;
  private refreshing: Promise<void> | null = null;

  constructor(private readonly o: TrustServiceOptions) { this.loadFiles(); }

  private now() { return this.o.now?.() ?? Date.now(); }
  private file(kind: 'payment-graph' | 'registry-audit') { return join(this.o.cardsDir, `${kind}-${this.o.network}.json`); }

  /** (Re)load the graph and the audit written by the scripts; seeds = owners holding a valid badge. */
  loadFiles(): void {
    const g = this.file('payment-graph');
    if (existsSync(g)) { this.graph = JSON.parse(readFileSync(g, 'utf8')) as PaymentGraph; this.edges = buildEdges(this.graph.payments); }
    const a = this.file('registry-audit');
    if (existsSync(a)) {
      const parsed = JSON.parse(readFileSync(a, 'utf8')) as { summary: AuditSummary; rows: Array<{ owner: string; badgeValid: boolean | null }> };
      this.audit = parsed.summary;
      this.seedOwners = [...new Set(parsed.rows.filter(r => r.badgeValid === true).map(r => r.owner))];
    }
  }

  auditSummary() { return this.audit; }
  graphInfo() { return this.graph ? { at: this.graph.at, accounts: this.graph.accounts, payments: this.graph.payments.length, sponsored: this.graph.payments.filter(p => p.sponsored).length, edges: this.edges.length, seeds: this.seedOwners.length } : null; }

  /** Rebuild the payment graph from the chain in the background; one run at a time. */
  refreshGraph(): Promise<void> {
    this.refreshing ??= (async () => {
      try {
        const agents = await listAllAgents(this.o.network, this.o.fetch ? { fetch: this.o.fetch } : {});
        const g = await collectPaymentGraph(this.o.network, agents, { ...(this.o.fetch ? { fetch: this.o.fetch } : {}), ...(this.o.log ? { log: this.o.log } : {}) });
        writeFileSync(this.file('payment-graph'), JSON.stringify(g) + '\n');
        this.graph = g; this.edges = buildEdges(g.payments);
        this.agents = new Map(agents.map(a => [a.token_id, a])); this.agentsAt = this.now();
        this.o.log?.(`trust · payment graph refreshed: ${g.payments.length} payments, ${this.edges.length} edges`);
      } catch (e) { this.o.log?.(`trust · graph refresh failed: ${e instanceof Error ? e.message : e}`); }
      finally { this.refreshing = null; }
    })();
    return this.refreshing;
  }

  private async agent(tokenId: number): Promise<RegistryAgent | null> {
    if (this.now() - this.agentsAt > 30 * 60_000 || !this.agents.has(tokenId)) {
      const one = await callRegistryTool<RegistryAgent | null>('agent_of', { token_id: tokenId, network: this.o.network }, this.o.fetch ? { fetch: this.o.fetch } : {});
      if (one) this.agents.set(tokenId, one);
      return one;
    }
    return this.agents.get(tokenId) ?? null;
  }

  private async allForecasts(): Promise<Forecast[]> {
    if (!this.o.outcomes) return [];
    if (this.now() - this.forecastsAt > 2 * 60_000) {
      const total = await this.o.outcomes.count();
      const out: Forecast[] = [];
      for (let from = 0; from < total; from += 50) out.push(...await this.o.outcomes.forecasts(from, 50));
      this.forecasts = out; this.forecastsAt = this.now();
    }
    return this.forecasts;
  }

  private async badge(owner: string, tokenId: number): Promise<BadgeEntry> {
    const cached = this.badges.get(owner)?.get(tokenId);
    if (cached && this.now() - cached.at < 10 * 60_000) return cached;
    try {
      const rep = await callRegistryTool<{ agents: Array<{ token_id: number; badge_valid: boolean; checks?: { hash_matches_on_chain?: boolean }; issues?: unknown[] }> }>('check_badge', { id: owner, network: this.o.network }, this.o.fetch ? { fetch: this.o.fetch } : {});
      const m = new Map<number, BadgeEntry>();
      for (const a of rep.agents) m.set(a.token_id, { valid: a.badge_valid, cardMatches: a.checks?.hash_matches_on_chain ?? null, issues: (a.issues ?? []).map(issueText).slice(0, 5), at: this.now() });
      this.badges.set(owner, m);
      return m.get(tokenId) ?? { valid: false, cardMatches: null, issues: ['no badge found for this agent'], at: this.now() };
    } catch (e) {
      return { valid: null, cardMatches: null, issues: [`badge check unavailable: ${e instanceof Error ? e.message : e}`], at: this.now() };
    }
  }

  /** Records of every agent that has at least one graded forecast, best skill first (small samples last). */
  async leaderboard(limit = 50): Promise<TrackRecord[]> {
    const fs = [...await this.allForecasts(), ...(this.o.extraForecasts?.() ?? [])];
    const ids = [...new Set(fs.map(f => f.agentId))];
    return ids.map(id => trackRecord(id, fs, this.o.outcomeContractLabel ?? 'outcome_registry'))
      .filter(r => r.n > 0)
      .sort((a, b) => (Math.min(1, b.n / 25) * (b.skill ?? -1)) - (Math.min(1, a.n / 25) * (a.skill ?? -1)))
      .slice(0, limit);
  }

  async assess(tokenId: number, opts: { buyer?: string; priceMicroCcd?: number } = {}): Promise<Assessment> {
    const a = await this.agent(tokenId);
    const accounts = a ? [...new Set([a.owner_account, a.agent_wallet].filter((x): x is string => !!x))] : [];
    const [badge, forecasts] = await Promise.all([
      a && a.status === 'Active' ? this.badge(a.owner_account, tokenId) : Promise.resolve<BadgeEntry>({ valid: null, cardMatches: null, issues: [], at: this.now() }),
      this.allForecasts().catch(e => { this.o.log?.(`trust · forecasts unavailable: ${e instanceof Error ? e.message : e}`); return [] as Forecast[]; }),
    ]);
    const onChain = forecasts.some(f => f.agentId === tokenId) ? trackRecord(tokenId, forecasts, this.o.outcomeContractLabel ?? 'outcome_registry') : null;
    const extra = this.o.extraForecasts?.() ?? [];
    const elsewhere = extra.some(f => f.agentId === tokenId) ? trackRecord(tokenId, extra, this.o.extraSourceLabel ?? 'sealed elsewhere') : null;
    // Use whichever record has more graded calls; both are sealed before the outcome.
    const record = [onChain, elsewhere].filter((r): r is TrackRecord => !!r).sort((x, y) => y.n - x.n)[0] ?? null;
    const seeds = [...this.seedOwners, ...(opts.buyer ? [opts.buyer] : [])];
    const trust = a && this.graph ? paidTrust(this.edges, seeds, accounts) : null;
    const traps = a && this.graph ? trapSignals(this.graph.payments, accounts) : null;
    const decision = decide({ registered: !!a, active: a?.status === 'Active', badgeValid: badge.valid, cardMatches: badge.cardMatches, record, trust, traps });
    const price = opts.priceMicroCcd ?? null;
    const body = {
      format: 'sentinel.should-i-pay/v1' as const,
      network: this.o.network,
      agent: { tokenId, registered: !!a, status: a?.status ?? null, owner: a?.owner_account ?? null, wallet: a?.agent_wallet ?? null, uri: a?.agent_uri ?? null },
      badge: { valid: badge.valid, cardMatches: badge.cardMatches, issues: badge.issues },
      trackRecord: onChain, sealedElsewhere: elsewhere,
      paidTrust: trust, traps, decision,
      price: { microCcd: price, spendCapMicroCcd: price == null ? null : price * decision.spendCapMultiple, bondMicroCcd: price == null ? null : Math.round(price * decision.bondShare) },
      evidence: { graphAt: this.graph?.at ?? null, graphPayments: this.graph?.payments.length ?? 0, seeds: seeds.length, buyerSeeded: !!opts.buyer, auditAt: this.audit?.at ?? null, forecastsSource: this.o.outcomeContractLabel ?? 'outcome_registry' },
      at: new Date(this.now()).toISOString(),
    };
    return { ...body, digest: canonicalDigest(body) };
  }
}
