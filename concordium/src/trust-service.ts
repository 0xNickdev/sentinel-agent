// Assemble everything `should_i_pay` needs for one registered agent, with caches sized to how fast each
// source changes: the registry (30 min), sealed forecasts (2 min), badges (10 min), the payment graph and
// the audit (files written by scripts/payment-graph.ts and scripts/registry-audit.ts, refreshed in place).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectPaymentGraph, type PaymentGraph } from './paygraph.js';
import type { Forecast, OutcomeChain } from './outcomes.js';
import { quantumReadiness, type QuantumReadiness } from './pqkey.js';
import { callRegistryTool, type Network } from './registry.js';
import { listAllAgents, type AuditSummary, type RegistryAgent } from './registry-audit.js';
import type { StoredVerdict } from './service.js';
import { buildEdges, decide, paidTrust, trackRecord, trapSignals, type Edge, type PaidTrust, type ShouldIPay, type TrackRecord, type TrapSignals } from './trust.js';

export interface TrustServiceOptions {
  network: Exclude<Network, 'devnet'>;
  cardsDir: string;
  /** writable directory for refreshed files (the image's cards dir is read-only in production); read first when present */
  stateDir?: string;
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
  /** flow traced from the `buyer` account alone: shown to the buyer, never part of the score */
  paidTrustFromBuyer: PaidTrust | null;
  traps: TrapSignals | null;
  /** does it sign its answers with a post-quantum key: read from its card and /.well-known/agent-keys.json, not scored */
  quantum: QuantumReadiness;
  decision: ShouldIPay;
  price: { microCcd: number | null; spendCapMicroCcd: number | null; bondMicroCcd: number | null };
  evidence: { graphAt: string | null; graphPayments: number; graphTruncatedAccounts: number; seeds: number; buyer: string | null; auditAt: string | null; forecastsSource: string };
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
  private forecastsLoading: Promise<Forecast[]> | null = null;
  private readonly misses = new Map<number, number>();
  private readonly badges = new Map<string, Map<number, BadgeEntry>>();
  private graph: PaymentGraph | null = null;
  private edges: Edge[] = [];
  private seedOwners: string[] = [];
  private audit: AuditSummary | null = null;
  private refreshing: Promise<void> | null = null;

  constructor(private readonly o: TrustServiceOptions) { this.loadFiles(); }

  private now() { return this.o.now?.() ?? Date.now(); }
  /** The refreshed copy in stateDir when there is one, else the copy shipped in cards/. */
  private file(kind: 'payment-graph' | 'registry-audit') {
    const name = `${kind}-${this.o.network}.json`;
    if (this.o.stateDir && existsSync(join(this.o.stateDir, name))) return join(this.o.stateDir, name);
    return join(this.o.cardsDir, name);
  }
  private writeTarget(kind: 'payment-graph') { return join(this.o.stateDir ?? this.o.cardsDir, `${kind}-${this.o.network}.json`); }

  /** (Re)load the graph and the audit written by the scripts; seeds = owners holding a valid badge. */
  loadFiles(): void {
    // A damaged file must not stop the server: the service answers without that input and says so.
    try {
      const g = this.file('payment-graph');
      if (existsSync(g)) { this.graph = JSON.parse(readFileSync(g, 'utf8')) as PaymentGraph; this.edges = buildEdges(this.graph.payments); }
    } catch (e) { this.o.log?.(`trust · payment graph unreadable: ${e instanceof Error ? e.message : e}`); }
    try { this.loadAudit(); } catch (e) { this.o.log?.(`trust · registry audit unreadable: ${e instanceof Error ? e.message : e}`); }
  }

  private loadAudit(): void {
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
        this.agents = new Map(agents.map(a => [a.token_id, a])); this.agentsAt = this.now();
        const g = await collectPaymentGraph(this.o.network, agents, { ...(this.o.fetch ? { fetch: this.o.fetch } : {}), ...(this.o.log ? { log: this.o.log } : {}) });
        // An outage of the wallet proxy reads as accounts with no history: keep the last good graph instead.
        if ((g.failed ?? 0) > Math.max(5, g.accounts * 0.05) || (this.graph && g.payments.length < this.graph.payments.length * 0.5)) {
          this.o.log?.(`trust · graph refresh discarded: ${g.failed ?? 0} of ${g.accounts} histories failed, ${g.payments.length} payments vs ${this.graph?.payments.length ?? 0} before`);
          return;
        }
        const target = this.writeTarget('payment-graph'), tmp = `${target}.tmp`;
        writeFileSync(tmp, JSON.stringify(g) + '\n');
        renameSync(tmp, target);
        this.graph = g; this.edges = buildEdges(g.payments);
        this.o.log?.(`trust · payment graph refreshed: ${g.payments.length} payments, ${this.edges.length} edges`);
      } catch (e) { this.o.log?.(`trust · graph refresh failed: ${e instanceof Error ? e.message : e}`); }
      finally { this.refreshing = null; }
    })();
    return this.refreshing;
  }

  private readonly agentAt = new Map<number, number>();

  /** The registry entry, fresh within 30 min; a stale one if the registry is unreachable; unknown ids cached for 5 min. */
  private async agent(tokenId: number): Promise<RegistryAgent | null> {
    const t = this.now();
    const known = this.agents.get(tokenId);
    if (known && t - Math.max(this.agentsAt, this.agentAt.get(tokenId) ?? 0) <= 30 * 60_000) return known;
    if (!known && t - (this.misses.get(tokenId) ?? -Infinity) <= 5 * 60_000) return null;
    try {
      const one = await callRegistryTool<RegistryAgent | null>('agent_of', { token_id: tokenId, network: this.o.network }, this.o.fetch ? { fetch: this.o.fetch } : {});
      if (one) { this.agents.set(tokenId, one); this.agentAt.set(tokenId, t); this.misses.delete(tokenId); }
      else { this.agents.delete(tokenId); if (this.misses.size > 10_000) this.misses.clear(); this.misses.set(tokenId, t); }
      return one;
    } catch (e) {
      if (known) { this.o.log?.(`trust · registry unreachable, serving cached #${tokenId}: ${e instanceof Error ? e.message : e}`); return known; }
      throw e;
    }
  }

  /** Every forecast in the outcome registry, re-read at most every 2 min by one reader; the last good copy on failure. */
  private async allForecasts(): Promise<Forecast[]> {
    const outcomes = this.o.outcomes;
    if (!outcomes) return [];
    if (this.now() - this.forecastsAt <= 2 * 60_000) return this.forecasts;
    this.forecastsLoading ??= (async () => {
      try {
        const total = await outcomes.count();
        const out: Forecast[] = [];
        for (let from = 0; from < total; from += 50) out.push(...await outcomes.forecasts(from, 50));
        this.forecasts = out; this.forecastsAt = this.now();
      } catch (e) {
        if (!this.forecastsAt) throw e;
        this.o.log?.(`trust · forecasts unavailable, using the copy from ${new Date(this.forecastsAt).toISOString()}: ${e instanceof Error ? e.message : e}`);
      } finally { this.forecastsLoading = null; }
      return this.forecasts;
    })();
    return this.forecastsLoading;
  }

  private readonly pq = new Map<number, { r: QuantumReadiness; uri: string | null; at: number }>();
  /** Post-quantum readiness, re-read at most every 10 min per agent (or when its card URI changes). */
  private async quantum(tokenId: number, uri: string | null): Promise<QuantumReadiness> {
    const c = this.pq.get(tokenId);
    if (c && c.uri === uri && this.now() - c.at < 10 * 60_000) return c.r;
    const r = await quantumReadiness(tokenId, uri, this.o.fetch ? { fetch: this.o.fetch } : {});
    if (this.pq.size > 5_000) this.pq.clear();
    this.pq.set(tokenId, { r, uri, at: this.now() });
    return r;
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
    const onChain = await this.allForecasts(), extra = this.o.extraForecasts?.() ?? [];
    const ids = [...new Set([...onChain, ...extra].map(f => f.agentId))];
    return ids.map(id => this.recordOf(id, onChain, extra))
      .filter((r): r is TrackRecord => !!r && r.n > 0)
      .sort((a, b) => (Math.min(1, b.n / 25) * (b.skill ?? -1)) - (Math.min(1, a.n / 25) * (a.skill ?? -1)))
      .slice(0, limit);
  }

  /**
   * On-chain forecasts count only when resolved by someone other than the agent's own accounts and made
   * ahead of the outcome. Sentinel's own verdicts (extra) are graded by its published outcome rule against
   * chain data rather than by a counterparty; they are listed as their own source so a caller can weigh them.
   */
  private onChainRecord(id: number, fs: Forecast[], selfAccounts: string[] = []): TrackRecord | null {
    return fs.some(f => f.agentId === id) ? trackRecord(id, fs, this.o.outcomeContractLabel ?? 'outcome_registry', 5, { selfAccounts }) : null;
  }
  private extraRecord(id: number, fs: Forecast[]): TrackRecord | null {
    return fs.some(f => f.agentId === id) ? trackRecord(id, fs, this.o.extraSourceLabel ?? 'sealed elsewhere', 5, { independentOnly: false }) : null;
  }
  private recordOf(id: number, onChain: Forecast[], extra: Forecast[]): TrackRecord | null {
    const a = this.agents.get(id);
    const self = a ? [a.owner_account, a.agent_wallet].filter((x): x is string => !!x) : [];
    return [this.onChainRecord(id, onChain, self), this.extraRecord(id, extra)].filter((r): r is TrackRecord => !!r).sort((x, y) => y.n - x.n)[0] ?? null;
  }

  async assess(tokenId: number, opts: { buyer?: string; priceMicroCcd?: number } = {}): Promise<Assessment> {
    const a = await this.agent(tokenId);
    const accounts = a ? [...new Set([a.owner_account, a.agent_wallet].filter((x): x is string => !!x))] : [];
    const [badge, forecasts, quantum] = await Promise.all([
      a && a.status === 'Active' ? this.badge(a.owner_account, tokenId) : Promise.resolve<BadgeEntry>({ valid: null, cardMatches: null, issues: [], at: this.now() }),
      this.allForecasts().catch(e => { this.o.log?.(`trust · forecasts unavailable: ${e instanceof Error ? e.message : e}`); return [] as Forecast[]; }),
      a ? this.quantum(tokenId, a.agent_uri) : Promise.resolve<QuantumReadiness>({ ready: null, alg: null, source: null, bindingTx: null, hybrid: false, scored: false, reason: 'not registered' }),
    ]);
    const onChain = this.onChainRecord(tokenId, forecasts, accounts);
    const elsewhere = this.extraRecord(tokenId, this.o.extraForecasts?.() ?? []);
    // Use whichever record has more graded calls; both are sealed before the outcome.
    const record = [onChain, elsewhere].filter((r): r is TrackRecord => !!r).sort((x, y) => y.n - x.n)[0] ?? null;
    // The decision is seeded only by owners holding a valid badge. `buyer` comes from the query string, so anyone
    // can put any account there (a seller could share a link seeded by its own sybil); flow from the buyer is
    // reported beside the decision for the buyer's own judgement and never changes the score.
    const seeds = this.seedOwners;
    const trust = a && this.graph ? paidTrust(this.edges, seeds, accounts) : null;
    const fromBuyer = a && this.graph && opts.buyer ? paidTrust(this.edges, [opts.buyer], accounts) : null;
    const traps = a && this.graph ? trapSignals(this.graph.payments, accounts) : null;
    const decided = decide({ registered: !!a, active: a?.status === 'Active', badgeValid: badge.valid, cardMatches: badge.cardMatches, record, trust, traps });
    // Reported beside the score, never in it: Q-day has not come, and a buyer weighs it against how long it keeps the answer.
    const decision = a && a.status === 'Active' ? { ...decided, reasons: [...decided.reasons, quantum.reason] } : decided;
    const price = opts.priceMicroCcd ?? null;
    const body = {
      format: 'sentinel.should-i-pay/v1' as const,
      network: this.o.network,
      agent: { tokenId, registered: !!a, status: a?.status ?? null, owner: a?.owner_account ?? null, wallet: a?.agent_wallet ?? null, uri: a?.agent_uri ?? null },
      badge: { valid: badge.valid, cardMatches: badge.cardMatches, issues: badge.issues },
      trackRecord: onChain, sealedElsewhere: elsewhere,
      paidTrust: trust, paidTrustFromBuyer: fromBuyer, traps, quantum, decision,
      price: { microCcd: price, spendCapMicroCcd: price == null ? null : price * decision.spendCapMultiple, bondMicroCcd: price == null ? null : Math.round(price * decision.bondShare) },
      evidence: { graphAt: this.graph?.at ?? null, graphPayments: this.graph?.payments.length ?? 0, graphTruncatedAccounts: this.graph?.truncated ?? 0, seeds: seeds.length, buyer: opts.buyer ?? null, auditAt: this.audit?.at ?? null, forecastsSource: this.o.outcomeContractLabel ?? 'outcome_registry' },
      at: new Date(this.now()).toISOString(),
    };
    return { ...body, digest: canonicalDigest(body) };
  }
}
