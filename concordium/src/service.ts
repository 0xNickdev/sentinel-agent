// One verdict service behind every surface (x402 route, MCP tool, A2A task):
// snapshot cache → engine → swarm → optional audit record → local store.
// Streams swarm events to whoever is listening for the request.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLLM, CONSENSUS, detectVetoes, judgeToken, keysFromEnv, scoreToBand, signVerdict, signVerdictClassical, type AttestationKeys, type LLM, type SwarmEvent, type SwarmOptions, type Verdict } from '@sentinel/agents';
import { SolanaAdapter, analyze, type CreatorProof, type LaunchEvent, type LaunchFeed, type Outcome, type TokenSnapshot } from '@sentinel/engine';
import type { AuditClient } from './audit.js';
import type { Account } from './chain.js';
import { explorerTx } from './chain.js';
import type { Network } from './registry.js';
import { learnedCalibration, learnedWeights } from './track.js';

export interface VerdictServiceOptions {
  rpcUrl: string;
  /** new swarm runs per hour on the unpaid doors (site stream, A2A); default 20 */
  freeRunsPerHour?: number;
  /** the unpaid door serves a verdict on the same mint for this long before the swarm runs again (default 24 h) */
  freeCacheS?: number;
  /** a second RPC tried when the first refuses (401/403/429): keeps verdicts flowing when a provider key runs out */
  fallbackRpcUrl?: string | null;
  /** pause before the primary RPC is tried again when the fallback fails too (rate limits clear in seconds); default 20 s */
  rpcRetryMs?: number;
  llm?: LLM;
  /** `agents` maps each agent name (judge, holders, …) to its Agent Registry token id, for the ids printed on findings */
  audit?: { client: AuditClient; submitter: Account; agentIds: number[]; agents?: Record<string, number>; network: Network } | null;
  /** directory for verdicts.jsonl and snapshot cache; memory-only when omitted */
  dataDir?: string | null;
  /** ML-DSA-65 keys for verdict signatures; from SENTINEL_PQ_SEED (ephemeral in dev) when omitted */
  keys?: AttestationKeys;
  /** real-time pump.fun launch feed (Geyser); omitted when no gRPC credentials */
  launchFeed?: LaunchFeed | null;
  /** creator wallets bound to a Concordium ID proof; attached to the snapshot at verdict time */
  creatorProofs?: { get(wallet: string | null | undefined): CreatorProof | null } | null;
  log?: (m: string) => void;
}

/** An outcome grade attached to a stored verdict, with the chain anchor of the grade when it was recorded. */
export interface StoredOutcome extends Outcome { concordiumTx: string | null }

/** A sub-second-to-seconds read with no models: contract, holders, liquidity and market rules only. */
export interface QuickVerdict {
  tier: 'fast';
  mint: string;
  /** SAFE / CAUTION / DANGER from the engine's rules; RUGGED is only ever called by the full swarm */
  verdict: 'SAFE' | 'CAUTION' | 'DANGER';
  riskScore: number;
  flags: Array<{ code: string; severity: string; message: string }>;
  /** flags that floor the verdict at DANGER (live mint/freeze authority, drained liquidity, …) */
  vetoes: string[];
  checked: string[];
  notChecked: string[];
  market: { symbol: string | null; liquidityUsd: number; fdvUsd: number | null; volume24hUsd: number } | null;
  ms: number;
  at: number;
  cached: boolean;
  /** the last full swarm verdict on this mint, if any */
  full: { verdict: string; riskScore: number; at: number; digest: string; concordiumTx: string | null } | null;
}

export interface StoredVerdict extends Verdict {
  stored: { at: number; auditSeq: number | null; auditExplorer: string | null };
  /** how the token turned out at each horizon; filled in by the resolver, oldest horizon first */
  outcomes?: StoredOutcome[];
}

const SNAPSHOT_TTL_S = 600;

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isMint = (s: string) => MINT_RE.test(s);

export class FreeBudgetError extends Error {}

export class VerdictService {
  private readonly snapshots = new Map<string, TokenSnapshot>();
  private readonly seeded = new Set<string>();
  private readonly byDigest = new Map<string, StoredVerdict>();
  private readonly byMint = new Map<string, StoredVerdict>();
  private readonly adapter: SolanaAdapter;
  private readonly fallback: SolanaAdapter | null;
  private readonly llm: LLM;
  private readonly file: string | null;
  private readonly outcomesFile: string | null;
  readonly keys: AttestationKeys & { ephemeral: boolean };
  private readonly launchRing: LaunchEvent[] = [];
  private readonly launchListeners = new Set<(ev: LaunchEvent) => void>();
  /** true when a LaunchFeed is attached (even while it is reconnecting) */
  readonly launchFeedEnabled: boolean;

  constructor(private readonly o: VerdictServiceOptions) {
    this.keys = o.keys ? { ...o.keys, ephemeral: false } : keysFromEnv();
    if (this.keys.ephemeral) o.log?.('attest · SENTINEL_PQ_SEED not set: using an ephemeral ML-DSA-65 key (signatures valid for this process only)');
    this.adapter = new SolanaAdapter({ rpcUrl: o.rpcUrl, log: m => o.log?.(`engine · ${m}`) });
    this.fallback = o.fallbackRpcUrl && o.fallbackRpcUrl !== o.rpcUrl ? new SolanaAdapter({ rpcUrl: o.fallbackRpcUrl, log: m => o.log?.(`engine (fallback rpc) · ${m}`) }) : null;
    this.llm = o.llm ?? createLLM();
    this.file = o.dataDir ? join(o.dataDir, 'verdicts.jsonl') : null;
    this.outcomesFile = o.dataDir ? join(o.dataDir, 'outcomes.jsonl') : null;
    if (o.dataDir) {
      mkdirSync(o.dataDir, { recursive: true });
      if (this.file && existsSync(this.file)) for (const line of readFileSync(this.file, 'utf8').split('\n')) if (line.trim()) { try { this.remember(JSON.parse(line) as StoredVerdict, false); } catch { o.log?.('verdicts · skipped an unreadable line (a write cut short?)'); } }
      // Grades live in their own append-only log: a verdict is sealed when written and never rewritten.
      if (this.outcomesFile && existsSync(this.outcomesFile)) for (const line of readFileSync(this.outcomesFile, 'utf8').split('\n')) if (line.trim()) { try { const g = JSON.parse(line) as { digest: string; outcome: StoredOutcome }; this.attachOutcome(g.digest, g.outcome, false); } catch { o.log?.('outcomes · skipped an unreadable line (a write cut short?)'); } }
    }
    this.launchFeedEnabled = Boolean(o.launchFeed);
    if (o.launchFeed) {
      // The feed owns its reconnects; we only keep the last 50 and fan out. A failing feed never takes the server down.
      o.launchFeed.on('launch', ev => {
        this.launchRing.unshift(ev);
        if (this.launchRing.length > 50) this.launchRing.length = 50;
        o.log?.(`launch · ${ev.symbol || '?'} · ${ev.mint} · by ${ev.creator.slice(0, 6)}`);
        for (const l of this.launchListeners) { try { l(ev); } catch { /* listener gone */ } }
      });
      o.launchFeed.on('error', e => o.log?.(`launch · feed error: ${e.message}`));
      try { o.launchFeed.start(); } catch (e) { o.log?.(`launch · feed failed to start: ${e instanceof Error ? e.message : String(e)}`); }
    }
  }

  private readonly quickCache = new Map<string, QuickVerdict>();

  /** Fast tier: engine rules on a light snapshot, no LLM, cached 60 s. The launch, funding, creator and flow lanes are not read. */
  async quick(mint: string): Promise<QuickVerdict> {
    if (!isMint(mint)) throw new Error(`not a Solana mint: ${mint}`);
    const hit = this.quickCache.get(mint);
    if (hit && Date.now() / 1000 - hit.at < 60) return { ...hit, cached: true };
    const t0 = Date.now();
    let snap: TokenSnapshot;
    try { snap = await this.adapter.quickSnapshot(mint); }
    catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!this.fallback || !/\b(401|403|429)\b|Forbidden|Unauthorized|Too Many/i.test(msg)) throw e;
      snap = await this.fallback.quickSnapshot(mint);
    }
    const ev = analyze(snap);
    const vetoes = detectVetoes(ev).map(v => v.code);
    const flags = ev.flags.map(f => ({ code: f.code, severity: f.severity, message: f.message }));
    // No pools means the liquidity rules had nothing to read: absence of evidence is never SAFE.
    if (!snap.market) flags.push({ code: 'no_market', severity: 'warn', message: 'No trading pools found: liquidity and market shape could not be checked.' });
    const noHolders = snap.unavailable?.includes('holders') ?? false;
    if (noHolders) flags.push({ code: 'holders_unavailable', severity: 'info', message: 'The RPC refused the holder query for this mint; concentration was not checked.' });
    let riskScore = 100 - ev.baselineScore;
    if (!snap.market) riskScore = Math.max(riskScore, CONSENSUS.cautionFrom);
    const band = vetoes.length ? 'DANGER' : scoreToBand(riskScore);
    const prev = this.byMint.get(mint);
    const q: QuickVerdict = {
      tier: 'fast', mint, verdict: band === 'RUGGED' ? 'DANGER' : band, riskScore, vetoes,
      flags,
      checked: ['mint and freeze authority', 'Token-2022 extensions', 'metadata mutability', ...(noHolders ? [] : ['holder concentration', 'burned and locked supply']), ...(snap.market ? ['liquidity and pools', 'market shape'] : [])],
      notChecked: [...(noHolders ? ['holder concentration'] : []), ...(snap.market ? [] : ['liquidity and pools']), 'snipers and bundles', 'funding graph', 'creator behaviour and history', 'money flow after sells', 'agent reasoning'],
      market: snap.market ? { symbol: snap.market.symbol ?? null, liquidityUsd: snap.market.liquidityUsd, fdvUsd: snap.market.fdvUsd ?? null, volume24hUsd: snap.market.volume24hUsd } : null,
      ms: Date.now() - t0, at: Math.floor(Date.now() / 1000), cached: false,
      full: prev ? { verdict: prev.verdict, riskScore: prev.riskScore, at: prev.stored.at, digest: prev.attestation.digest, concordiumTx: prev.attestation.concordiumTx } : null,
    };
    this.quickCache.set(mint, q);
    if (this.quickCache.size > 500) this.quickCache.delete(this.quickCache.keys().next().value!);
    return q;
  }

  /** Newest first, at most 50. */
  launches(limit = 50): LaunchEvent[] { return this.launchRing.slice(0, limit); }

  /** Subscribe to new launches; returns an unsubscribe. */
  onLaunch(l: (ev: LaunchEvent) => void): () => void { this.launchListeners.add(l); return () => this.launchListeners.delete(l); }

  /** Pre-seed a snapshot (demo cache, tests). */
  seed(snapshot: TokenSnapshot) { this.snapshots.set(snapshot.mint, snapshot); this.seeded.add(snapshot.mint); }

  /** Chain data for a mint. A read is reused for ten minutes; after that the token is read again, so a second verdict on the same token sees what happened since the first. Seeded snapshots never expire. */
  async snapshot(mint: string): Promise<TokenSnapshot> {
    const cached = this.snapshots.get(mint);
    if (cached && (this.seeded.has(mint) || Date.now() / 1000 - cached.at < SNAPSHOT_TTL_S)) return cached;
    let s: TokenSnapshot;
    try {
      s = await this.adapter.snapshot(mint);
    } catch (e) {
      // A provider that refuses (expired key, exhausted credits, rate limit) should not take verdicts down with it.
      const msg = e instanceof Error ? e.message : String(e);
      if (!this.fallback || !/\b(401|403|429)\b|Forbidden|Unauthorized|Too Many/i.test(msg)) throw e;
      this.o.log?.(`engine · primary rpc refused (${msg.slice(0, 60)}); retrying on the fallback rpc`);
      try { s = await this.fallback.snapshot(mint); }
      catch (e2) {
        // The fallback may refuse a call the primary serves (Shyft blocks getTokenLargestAccounts on large mints), and a
        // rate limit clears in seconds: wait, then give the primary one more try before the verdict fails.
        const wait = this.o.rpcRetryMs ?? 20_000;
        this.o.log?.(`engine · fallback rpc failed (${(e2 instanceof Error ? e2.message : String(e2)).slice(0, 60)}); retrying the primary in ${Math.round(wait / 1000)} s`);
        await new Promise(r => setTimeout(r, wait));
        s = await this.adapter.snapshot(mint);
      }
    }
    this.snapshots.set(mint, s);
    return s;
  }

  private freeRunsAt: number[] = [];
  private freeInFlight = 0;
  private readonly freeByMint = new Map<string, Promise<StoredVerdict>>();

  /**
   * The unpaid door (the site's live stream, A2A): a verdict younger than freeCacheS (default 24 h) is served as is,
   * so a token is paid for once however many visitors open it; `fresh` is never honoured, the same mint runs once however many ask, and new swarm runs draw on a shared budget
   * (SENTINEL_FREE_RUNS_PER_HOUR, default 20; at most 2 at a time). Past the budget only the paid door runs.
   */
  async freeVerdict(mint: string, onEvent?: (ev: SwarmEvent) => void): Promise<StoredVerdict> {
    if (!isMint(mint)) throw new Error(`not a Solana mint: ${mint}`);
    const prev = this.byMint.get(mint);
    if (prev && Date.now() / 1000 - prev.stored.at < (this.o.freeCacheS ?? 86_400)) { onEvent?.({ type: 'verdict', verdict: prev }); return prev; }
    const running = this.freeByMint.get(mint);
    if (running) return running;
    const perHour = this.o.freeRunsPerHour ?? 20;
    const now = Date.now();
    this.freeRunsAt = this.freeRunsAt.filter(t => now - t < 3600_000);
    if (this.freeRunsAt.length >= perHour || this.freeInFlight >= 2) {
      throw new FreeBudgetError('the free swarm budget is used up for now; a cached verdict is served when one exists, or pay for a fresh one at POST /x402/verdict');
    }
    this.freeRunsAt.push(now); this.freeInFlight++;
    const p = this.verdict(mint, onEvent).finally(() => { this.freeInFlight--; this.freeByMint.delete(mint); });
    this.freeByMint.set(mint, p);
    return p;
  }

  /** Run the swarm. `onEvent` receives the live stream; the result is stored and, when configured, anchored on Concordium. */
  async verdict(mint: string, onEvent?: (ev: SwarmEvent) => void, opts: { snapshot?: TokenSnapshot; fresh?: boolean } = {}): Promise<StoredVerdict> {
    if (!isMint(mint)) throw new Error(`not a Solana mint: ${mint}`);
    if (!opts.fresh) { const prev = this.byMint.get(mint); if (prev && Date.now() / 1000 - prev.stored.at < 300) { onEvent?.({ type: 'verdict', verdict: prev }); return prev; } }
    const base = opts.snapshot ?? (await this.snapshot(mint));
    // A proof can arrive after the snapshot was cached, so it is looked up per verdict, never cached with the chain data.
    const proof = this.o.creatorProofs?.get(base.creator) ?? null;
    const snapshot = proof ? { ...base, creatorProof: { wallet: proof.wallet, claims: proof.claims, verifiedAt: proof.verifiedAt, requestTx: proof.requestTx, auditTx: proof.auditTx } } : base;
    const v = await judgeToken(snapshot, { llm: this.llm, ...this.trackWeights(), ...this.trackCalibration(), ...(this.o.audit?.agents ? { registry: Object.fromEntries(Object.entries(this.o.audit.agents).map(([name, id]) => [name, String(id)])) } : {}) }, onEvent);
    let auditSeq: number | null = null, auditExplorer: string | null = null;
    if (this.o.audit) {
      try {
        const r = await this.o.audit.client.record(this.o.audit.submitter, v, this.o.audit.agentIds);
        v.attestation.concordiumTx = r.txHash;
        auditSeq = r.seq; auditExplorer = r.explorer;
        this.o.log?.(`audit · seq ${r.seq} · ${r.explorer}`);
      } catch (e) {
        this.o.log?.(`audit · failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    v.attestation.signature = signVerdict(this.keys, v);
    if (this.keys.classical) v.attestation.classicalSignature = signVerdictClassical(this.keys.classical, v);
    const stored: StoredVerdict = { ...v, stored: { at: Math.floor(Date.now() / 1000), auditSeq, auditExplorer } };
    this.remember(stored, true);
    for (const l of this.storedListeners) { try { l(stored); } catch (e) { this.o.log?.(`verdict listener failed: ${e instanceof Error ? e.message : String(e)}`); } }
    return stored;
  }

  private readonly storedListeners = new Set<(v: StoredVerdict) => void>();
  /** Called once for every new verdict, after it is stored and anchored. Returns an unsubscribe. */
  onVerdictStored(l: (v: StoredVerdict) => void): () => void { this.storedListeners.add(l); return () => this.storedListeners.delete(l); }

  private remember(v: StoredVerdict, persist: boolean) {
    this.byDigest.set(v.attestation.digest, v);
    this.byMint.set(v.mint, v);
    if (persist && this.file) appendFileSync(this.file, JSON.stringify(v) + '\n');
  }

  /** Every stored verdict, newest first. */
  all(): StoredVerdict[] { return [...this.byDigest.values()].sort((a, b) => b.stored.at - a.stored.at); }

  /** Reliability weights for the next verdict, learned from the graded track; SENTINEL_TRACK_WEIGHTS=0 keeps the static priors. */
  private trackWeights(): Pick<SwarmOptions, 'weights'> {
    if (process.env.SENTINEL_TRACK_WEIGHTS === '0') return {};
    const { byAgent, source } = learnedWeights(this.all());
    return source.source === 'track' ? { weights: { byAgent, source } } : {};
  }

  /** The score-to-probability map for the next verdict, fitted on the graded track; SENTINEL_CALIBRATION=0 seals the raw score / 100. */
  private trackCalibration(): Pick<SwarmOptions, 'calibration'> {
    if (process.env.SENTINEL_CALIBRATION === '0') return {};
    const c = learnedCalibration(this.all());
    return c ? { calibration: c } : {};
  }

  /** Attach an outcome grade to a verdict (one per horizon) and persist it. Returns false when the digest is unknown or the horizon is already graded. */
  attachOutcome(digest: string, outcome: StoredOutcome, persist = true): boolean {
    const v = this.byDigest.get(digest);
    if (!v) return false;
    v.outcomes ??= [];
    if (v.outcomes.some(o => o.horizon === outcome.horizon)) return false;
    v.outcomes.push(outcome);
    v.outcomes.sort((a, b) => a.horizon - b.horizon);
    if (persist && this.outcomesFile) appendFileSync(this.outcomesFile, JSON.stringify({ digest, outcome }) + '\n');
    return true;
  }

  lookup(q: { digest?: string; mint?: string }): StoredVerdict | null {
    if (q.digest) return this.byDigest.get(q.digest) ?? null;
    if (q.mint) return this.byMint.get(q.mint) ?? null;
    return null;
  }

  recent(limit = 20): StoredVerdict[] {
    return [...this.byDigest.values()].sort((a, b) => b.stored.at - a.stored.at).slice(0, limit);
  }

  auditLink(v: StoredVerdict): string | null {
    return v.attestation.concordiumTx && this.o.audit ? explorerTx(this.o.audit.network, v.attestation.concordiumTx) : v.stored.auditExplorer;
  }
}
