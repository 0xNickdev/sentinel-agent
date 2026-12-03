// Proof-of-Outcome: the outcome_registry contract and Sentinel's own use of it.
//
// The contract is a public primitive: any agent in the Concordium Agent Registry can seal forecasts there
// (its registry owner, or an operator the owner authorised, checked on chain against CIS-8004), have them
// resolved by the account it named, and earn a Brier record the contract computes itself. A forecast kept
// sealed and never revealed is forfeited at the worst score, so nobody can keep the good calls and hide
// the bad ones.
//
// Sentinel is its first tenant. For every verdict on a token with something at stake it commits, in one
// transaction, an open forecast per agent that spoke (the judge's sealed probability, each specialist's
// score) and a sealed one for the gateway's free tier (rules only, no models), whose probability stays
// hidden until the outcome is in. At the guarantee horizon the resolver posts the outcome for all of them
// and the gateway reveals.
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContractAddress, ContractEvent, ContractName, EntrypointName, Parameter, ReceiveName, ReturnValue, deserializeReceiveReturnValue, serializeInitContractParameters, serializeUpdateContractParameters } from '@concordium/web-sdk';
import type { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { HORIZONS, OUTCOME_RULE, hasStake } from '@sentinel/engine';
import { toArrayBuffer } from './audit.js';
import { explorerContract, explorerTx, updateContract, type Account, type TxResult } from './chain.js';
import type { Network } from './registry.js';
import type { StoredOutcome, StoredVerdict } from './service.js';
import { marketThen } from './track.js';

export const OUTCOME_CONTRACT = 'outcome_registry';
const here = dirname(fileURLToPath(import.meta.url));
export const OUTCOME_SCHEMA_FILE = join(here, '..', 'outcome-contract', 'schema.bin');
export const OUTCOME_WASM_FILE = join(here, '..', 'outcome-contract', 'outcome_registry.wasm.v1');
let schemaCache: ArrayBuffer | null = null;
const schema = (): ArrayBuffer => (schemaCache ??= toArrayBuffer(readFileSync(OUTCOME_SCHEMA_FILE)));

export const WORST_BRIER = 100_000_000;
export const ZERO_HASH = '0'.repeat(64);

// ── Wire helpers (shared with any client: the same bytes the contract hashes) ─────────────
/** sha256(agent_id u64 LE ‖ probability_bps u16 LE ‖ salt[32] ‖ claim UTF-8), hex. */
export function commitmentHex(agentId: number, probabilityBps: number, saltHex: string, claim: string): string {
  if (!Number.isInteger(probabilityBps) || probabilityBps < 0 || probabilityBps > 10_000) throw new Error(`probability_bps out of range: ${probabilityBps}`);
  const salt = Buffer.from(saltHex, 'hex');
  if (salt.length !== 32) throw new Error('salt must be 32 bytes');
  const id = Buffer.alloc(8); id.writeBigUInt64LE(BigInt(agentId));
  const p = Buffer.alloc(2); p.writeUInt16LE(probabilityBps);
  return createHash('sha256').update(Buffer.concat([id, p, salt, Buffer.from(claim, 'utf8')])).digest('hex');
}

export const toProbabilityBps = (p: number) => Math.max(0, Math.min(10_000, Math.round(p * 10_000)));
export const newSalt = () => randomBytes(32).toString('hex');

/** Sentinel's claim for a verdict: P(the token is graded rugged at the horizon, under the published labelling rule). */
export const rugClaim = (mint: string, horizon: number = HORIZONS.d1, rule: number = OUTCOME_RULE) => `sentinel.rug/v${rule}:solana:${mint}@${horizon}`;

const hexBytes = (hex: string) => Array.from(Buffer.from(hex, 'hex'));
const bytesHex = (b: Array<number | bigint>) => Buffer.from(b.map(Number)).toString('hex');
const opt = <T>(v: T | null | undefined) => (v == null ? { None: [] } : { Some: [v] });
const unopt = <T>(v: { Some?: [T]; None?: [] } | null | undefined): T | null => (v && 'Some' in v && v.Some ? v.Some[0] : null);

export interface CommitItem {
  agentId: number;
  claim: string;
  commitment: string;
  evidence?: string;
  resolver: string;
  resolvesAt: number;
  revealWindow: number;
  /** present: an open forecast, revealed in the same transaction */
  reveal?: { probabilityBps: number; salt: string } | null;
}

export type ForecastStatus = 'open' | 'revealed' | 'scored' | 'forfeited';

export interface Forecast {
  seq: number;
  agentId: number;
  committer: string;
  claim: string;
  commitment: string;
  evidence: string;
  /** 0..1 once revealed */
  probability: number | null;
  resolver: string;
  resolvesAt: number;
  revealBy: number;
  committedAt: number;
  outcome: boolean | null;
  outcomeEvidence: string;
  resolvedAt: number | null;
  status: ForecastStatus;
  /** 0..1 once scored or forfeited */
  brier: number | null;
}

export interface AgentScore { committed: number; revealed: number; resolved: number; scored: number; forfeited: number; brierSum: number; yes: number; probabilitySum: number }

/** brier over scored + forfeited (a forfeit counts as 1), base rate over scored, skill against always forecasting the base rate. */
export function deriveScore(s: AgentScore) {
  const n = s.scored + s.forfeited;
  const brier = n ? s.brierSum / n / WORST_BRIER : null;
  const baseRate = s.scored ? s.yes / s.scored : null;
  const ref = baseRate != null ? baseRate * (1 - baseRate) : null;
  const skill = brier != null && ref != null && ref > 0 ? 1 - brier / ref : null;
  const meanForecast = s.scored ? s.probabilitySum / s.scored / 10_000 : null;
  const r = (x: number | null) => (x == null ? null : Math.round(x * 10_000) / 10_000);
  return { brier: r(brier), baseRate: r(baseRate), skill: r(skill), meanForecast: r(meanForecast) };
}

interface RawForecast {
  agent_id: string | number; committer: string; claim: string; commitment: Array<number | bigint>; evidence: Array<number | bigint>;
  probability_bps: { Some?: [number]; None?: [] }; resolver: string; resolves_at: string | number; reveal_by: string | number; committed_at: string | number;
  outcome: { Some?: [boolean]; None?: [] }; outcome_evidence: Array<number | bigint>; resolved_at: { Some?: [string | number]; None?: [] };
  status: Record<string, []>; brier: { Some?: [string | number]; None?: [] };
}

export function parseForecast(seq: number, f: RawForecast): Forecast {
  const p = unopt(f.probability_bps), b = unopt(f.brier), ra = unopt(f.resolved_at);
  return {
    seq, agentId: Number(f.agent_id), committer: String(f.committer), claim: f.claim, commitment: bytesHex(f.commitment), evidence: bytesHex(f.evidence),
    probability: p == null ? null : Number(p) / 10_000, resolver: String(f.resolver), resolvesAt: Number(f.resolves_at), revealBy: Number(f.reveal_by), committedAt: Number(f.committed_at),
    outcome: unopt(f.outcome), outcomeEvidence: bytesHex(f.outcome_evidence), resolvedAt: ra == null ? null : Number(ra),
    status: Object.keys(f.status)[0]!.toLowerCase() as ForecastStatus, brier: b == null ? null : Number(b) / WORST_BRIER,
  };
}

/** The `Committed` events of one transaction, in order: the sequence numbers the contract gave the batch. Event tag 0 is Committed, then seq u64 LE. */
export function committedSeqs(summary: TxResult['summary'], contract: { index: number; subindex: number }): number[] {
  const out: number[] = [];
  const evs = (summary as unknown as { events?: Array<{ tag?: string; address?: { index: bigint | number; subindex: bigint | number }; events?: Array<string | ContractEvent.Type> }> }).events ?? [];
  for (const e of evs) {
    if (!e.events || !e.address || Number(e.address.index) !== contract.index || Number(e.address.subindex) !== contract.subindex) continue;
    for (const ev of e.events) {
      // web-sdk 12 hands events over as ContractEvent values; older summaries carried hex strings.
      const b = typeof ev === 'string' ? Buffer.from(ev, 'hex') : Buffer.from(ContractEvent.toBuffer(ev));
      if (b[0] === 0 && b.length >= 9) out.push(Number(b.readBigUInt64LE(1)));
    }
  }
  return out;
}

export interface OutcomeChain {
  readonly contract: { index: number; subindex: number };
  commit(sender: Account, items: CommitItem[]): Promise<{ seqs: number[]; txHash: string }>;
  reveal(sender: Account, items: Array<{ seq: number; probabilityBps: number; salt: string }>): Promise<{ txHash: string }>;
  resolve(sender: Account, items: Array<{ seq: number; outcome: boolean; evidence: string }>): Promise<{ txHash: string }>;
  forfeit(sender: Account, seqs: number[]): Promise<{ txHash: string }>;
  setOperator(sender: Account, items: Array<{ agentId: number; operator: string; allowed: boolean }>): Promise<{ txHash: string }>;
  count(): Promise<number>;
  forecasts(from: number, limit: number): Promise<Forecast[]>;
  agent(agentId: number): Promise<AgentScore>;
  operator(agentId: number, operator: string): Promise<string | null>;
}

export const serializeOutcomeInit = (registry: { index: number; subindex: number }): Parameter.Type =>
  serializeInitContractParameters(ContractName.fromString(OUTCOME_CONTRACT), { registry }, schema());

/** gRPC client for a deployed outcome_registry instance. */
export class OutcomeClient implements OutcomeChain {
  constructor(private readonly o: { client: ConcordiumGRPCNodeClient; network: Network; contract: { index: number; subindex: number }; log?: (m: string) => void }) {}

  get contract() { return this.o.contract; }
  get explorer() { return explorerContract(this.o.network, this.o.contract.index, this.o.contract.subindex); }

  private param(entrypoint: string, value: unknown): Parameter.Type {
    return serializeUpdateContractParameters(ContractName.fromString(OUTCOME_CONTRACT), EntrypointName.fromString(entrypoint), value, schema());
  }

  private async update(sender: Account, entrypoint: string, value: unknown, energy: number): Promise<TxResult> {
    const p = this.param(entrypoint, value);
    return updateContract(this.o.client, this.o.network, sender, this.o.contract, `${OUTCOME_CONTRACT}.${entrypoint}`, Buffer.from(Parameter.toBuffer(p)).toString('hex'), energy, this.o.log);
  }

  private async view<T>(entrypoint: string, value?: unknown): Promise<T> {
    const r = await this.o.client.invokeContract({
      contract: ContractAddress.create(this.o.contract.index, this.o.contract.subindex),
      method: ReceiveName.fromString(`${OUTCOME_CONTRACT}.${entrypoint}`),
      ...(value === undefined ? {} : { parameter: this.param(entrypoint, value) }),
    });
    if (r.tag !== 'success' || !r.returnValue) throw new Error(`${entrypoint}: ${r.tag === 'failure' ? JSON.stringify(r.reason, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) : 'no return value'}`);
    return deserializeReceiveReturnValue(toArrayBuffer(ReturnValue.toBuffer(r.returnValue)), schema(), ContractName.fromString(OUTCOME_CONTRACT), EntrypointName.fromString(entrypoint)) as T;
  }

  async commit(sender: Account, items: CommitItem[]) {
    const value = items.map(i => ({
      agent_id: i.agentId, claim: i.claim, commitment: hexBytes(i.commitment), evidence: hexBytes(i.evidence ?? ZERO_HASH), resolver: i.resolver,
      resolves_at: i.resolvesAt, reveal_window: i.revealWindow, reveal: opt(i.reveal ? { probability_bps: i.reveal.probabilityBps, salt: hexBytes(i.reveal.salt) } : null),
    }));
    // Each item reads the registry once or twice across contracts; give the batch room.
    const r = await this.update(sender, 'commit', value, 25_000 + items.length * 12_000);
    const seqs = committedSeqs(r.summary, this.o.contract);
    if (seqs.length !== items.length) throw new Error(`commit ${r.hash}: expected ${items.length} Committed events, read ${seqs.length}`);
    return { seqs, txHash: r.hash };
  }

  async reveal(sender: Account, items: Array<{ seq: number; probabilityBps: number; salt: string }>) {
    const r = await this.update(sender, 'reveal', items.map(i => ({ seq: i.seq, probability_bps: i.probabilityBps, salt: hexBytes(i.salt) })), 10_000 + items.length * 4_000);
    return { txHash: r.hash };
  }

  async resolve(sender: Account, items: Array<{ seq: number; outcome: boolean; evidence: string }>) {
    const r = await this.update(sender, 'resolve', items.map(i => ({ seq: i.seq, outcome: i.outcome, evidence: hexBytes(i.evidence) })), 10_000 + items.length * 4_000);
    return { txHash: r.hash };
  }

  async forfeit(sender: Account, seqs: number[]) {
    const r = await this.update(sender, 'forfeit', seqs, 10_000 + seqs.length * 4_000);
    return { txHash: r.hash };
  }

  async setOperator(sender: Account, items: Array<{ agentId: number; operator: string; allowed: boolean }>) {
    const r = await this.update(sender, 'setOperator', items.map(i => ({ agent_id: i.agentId, operator: i.operator, allowed: i.allowed })), 20_000 + items.length * 8_000);
    return { txHash: r.hash };
  }

  async count() { return Number((await this.view<{ count: string | number }>('info')).count); }

  async forecasts(from: number, limit: number): Promise<Forecast[]> {
    const rows = await this.view<Array<[string | number, RawForecast]>>('forecasts', { from, limit });
    return rows.map(([seq, f]) => parseForecast(Number(seq), f));
  }

  async agent(agentId: number): Promise<AgentScore> {
    const s = await this.view<Record<string, string | number>>('agent', agentId);
    return { committed: Number(s.committed), revealed: Number(s.revealed), resolved: Number(s.resolved), scored: Number(s.scored), forfeited: Number(s.forfeited), brierSum: Number(s.brier_sum), yes: Number(s.yes), probabilitySum: Number(s.probability_sum) };
  }

  async operator(agentId: number, operator: string) {
    return unopt(await this.view<{ Some?: [string]; None?: [] }>('operator', { agent_id: agentId, operator }));
  }
}

// ── Sentinel as a tenant ────────────────────────────────────────────────
/** One verdict's forecasts on the registry. Persisted as JSON lines; the latest line for a digest wins. */
export interface LedgerEntry {
  digest: string;
  mint: string;
  claim: string;
  resolvesAt: number;
  /** agent name → sequence number on the contract */
  seqs: Record<string, number>;
  /** the gateway's sealed forecast: kept here until it is revealed */
  sealed: { agent: string; probabilityBps: number; salt: string } | null;
  commitTx: string | null;
  resolveTx: string | null;
  revealTx: string | null;
  outcome: boolean | null;
  error: string | null;
  at: number;
}

export interface OutcomeLedgerOptions {
  chain: OutcomeChain;
  /** the account that commits (an operator the owner authorised) and resolves */
  operator: Account;
  /** agent name (judge, holders, …, gateway) → Agent Registry token id */
  agents: Record<string, number>;
  /** the gateway's sealed forecast: P(rug) from the free, rules-only tier; null skips it */
  quickProbability?: ((mint: string) => Promise<number | null>) | null;
  lookup: (digest: string) => StoredVerdict | null | undefined;
  network: Network;
  horizon?: number;
  /** seconds after resolution the sealed forecast may still be revealed (default 7 days) */
  revealWindow?: number;
  dataDir?: string | null;
  now?: () => number;
  log?: (m: string) => void;
}

export interface OutcomeAgentRow { agentId: number; name: string | null; owner: string | null; committed: number; revealed: number; resolved: number; scored: number; forfeited: number; brier: number | null; baseRate: number | null; skill: number | null; meanForecast: number | null }

const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');

export class OutcomeLedger {
  private readonly entries = new Map<string, LedgerEntry>();
  private readonly file: string | null;
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly horizon: number;
  /** forecasts read back from the contract, by sequence number */
  private readonly known = new Map<number, Forecast>();
  private syncedTo = 0;
  private lastSync = 0;
  private syncing: Promise<void> | null = null;

  constructor(private readonly o: OutcomeLedgerOptions) {
    this.horizon = o.horizon ?? HORIZONS.d1;
    this.file = o.dataDir ? join(o.dataDir, 'outcome-ledger.jsonl') : null;
    if (this.file && existsSync(this.file)) for (const line of readFileSync(this.file, 'utf8').split('\n')) if (line.trim()) { const e = JSON.parse(line) as LedgerEntry; this.entries.set(e.digest, e); }
  }

  private now() { return this.o.now?.() ?? Math.floor(Date.now() / 1000); }
  private save(e: LedgerEntry) {
    this.entries.set(e.digest, e);
    if (!this.file) return;
    mkdirSync(this.o.dataDir!, { recursive: true });
    appendFileSync(this.file, JSON.stringify(e) + '\n');
  }

  entry(digest: string) { return this.entries.get(digest) ?? null; }

  /**
   * Seal a verdict's forecasts. Tokens with nothing at stake are not forecast (the track leaves them unscored too).
   * Called after the verdict is stored; never throws.
   */
  async onVerdict(v: StoredVerdict): Promise<LedgerEntry | null> {
    if (this.entries.get(v.attestation.digest)?.commitTx) return this.entries.get(v.attestation.digest)!;
    if (!hasStake(marketThen(v))) return null;
    const claim = rugClaim(v.mint, this.horizon);
    const resolvesAt = v.stored.at + this.horizon;
    const resolver = this.o.operator.address.toString();
    const base = { claim, evidence: v.attestation.digest, resolver, resolvesAt, revealWindow: this.o.revealWindow ?? 7 * 86_400 };
    const items: Array<CommitItem & { name: string }> = [];
    const open = (name: string, p: number) => {
      const agentId = this.o.agents[name];
      if (agentId == null) return;
      const salt = newSalt(), bps = toProbabilityBps(p);
      items.push({ ...base, name, agentId, commitment: commitmentHex(agentId, bps, salt, claim), reveal: { probabilityBps: bps, salt } });
    };
    open('judge', v.probability?.rug ?? v.riskScore / 100);
    for (const f of v.findings) open(f.agent, f.riskScore / 100);
    let sealed: LedgerEntry['sealed'] = null;
    const gw = this.o.agents.gateway;
    if (gw != null && this.o.quickProbability) {
      const p = await this.o.quickProbability(v.mint).catch(() => null);
      if (p != null) {
        const salt = newSalt(), bps = toProbabilityBps(p);
        sealed = { agent: 'gateway', probabilityBps: bps, salt };
        items.push({ ...base, name: 'gateway', agentId: gw, commitment: commitmentHex(gw, bps, salt, claim), reveal: null });
      }
    }
    if (!items.length) return null;
    const entry: LedgerEntry = { digest: v.attestation.digest, mint: v.mint, claim, resolvesAt, seqs: {}, sealed, commitTx: null, resolveTx: null, revealTx: null, outcome: null, error: null, at: this.now() };
    try {
      const r = await this.o.chain.commit(this.o.operator, items);
      items.forEach((it, i) => { entry.seqs[it.name] = r.seqs[i]!; });
      entry.commitTx = r.txHash;
      this.o.log?.(`outcomes · committed ${items.length} forecasts on ${v.mint.slice(0, 6)} (${sealed ? '1 sealed' : 'all open'}) · ${explorerTx(this.o.network, r.txHash)}`);
    } catch (e) {
      // A rejected transaction quotes its whole parameter; keep the reason, not the bytes.
      entry.error = `commit: ${(e instanceof Error ? e.message : String(e)).replace(/,"parameter":"[0-9a-f]+"/, '').slice(0, 400)}`;
      this.o.log?.(`outcomes · ${entry.error}`);
    }
    this.save(entry);
    return entry;
  }

  /** Post outcomes graded at the horizon, then open the sealed forecasts. Retries what failed before. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const e of [...this.entries.values()]) {
        if (!e.commitTx) continue;
        const v = this.o.lookup(e.digest);
        const g: StoredOutcome | undefined = v?.outcomes?.find(x => x.horizon === this.horizon);
        if (!e.resolveTx && g && this.now() >= e.resolvesAt) {
          // What the resolver read, hashed: anyone holding the two market readings can recompute the label.
          const evidence = sha256Hex(JSON.stringify({ rule: g.rule ?? null, labels: g.labels, rugged: g.rugged, liquidityBps: g.liquidityBps, priceBps: g.priceBps, at: g.at, gradeTx: g.concordiumTx }));
          const seqs = Object.values(e.seqs);
          try {
            const r = await this.o.chain.resolve(this.o.operator, seqs.map(seq => ({ seq, outcome: g.rugged, evidence })));
            this.save({ ...e, resolveTx: r.txHash, outcome: g.rugged, error: null });
            this.o.log?.(`outcomes · resolved ${seqs.length} on ${e.mint.slice(0, 6)} → ${g.rugged ? 'rugged' : 'alive'} · ${explorerTx(this.o.network, r.txHash)}`);
          } catch (err) { this.save({ ...e, error: `resolve: ${err instanceof Error ? err.message : String(err)}` }); continue; }
        }
        const cur = this.entries.get(e.digest)!;
        if (cur.resolveTx && cur.sealed && !cur.revealTx) {
          const seq = cur.seqs[cur.sealed.agent];
          if (seq == null) continue;
          try {
            const r = await this.o.chain.reveal(this.o.operator, [{ seq, probabilityBps: cur.sealed!.probabilityBps, salt: cur.sealed!.salt }]);
            this.save({ ...cur, revealTx: r.txHash, error: null });
            this.o.log?.(`outcomes · revealed the gateway's sealed ${(cur.sealed.probabilityBps / 100).toFixed(0)}% on ${cur.mint.slice(0, 6)} · ${explorerTx(this.o.network, r.txHash)}`);
          } catch (err) { this.save({ ...cur, error: `reveal: ${err instanceof Error ? err.message : String(err)}` }); }
        }
      }
    } finally { this.running = false; }
  }

  start(everyMs = 5 * 60_000): void {
    if (this.timer) return;
    const run = () => { this.tick().catch(e => this.o.log?.(`outcomes · ${e instanceof Error ? e.message : e}`)); };
    this.timer = setInterval(run, everyMs);
    this.timer.unref?.();
    setTimeout(run, 10_000).unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** Read new forecasts from the contract and refresh the ones still moving. At most once a minute unless forced. */
  async sync(force = false): Promise<void> {
    if (!force && Date.now() - this.lastSync < 60_000) return;
    if (this.syncing) return this.syncing;
    this.syncing = (async () => {
      const count = await this.o.chain.count();
      for (let from = this.syncedTo; from < count; from += 50) for (const f of await this.o.chain.forecasts(from, 50)) this.known.set(f.seq, f);
      this.syncedTo = count;
      // Forecasts not final yet can still change; re-read them in pages.
      const moving = [...this.known.values()].filter(f => f.status === 'open' || f.status === 'revealed').map(f => f.seq).sort((a, b) => a - b);
      for (let i = 0; i < moving.length;) {
        const from = moving[i]!;
        for (const f of await this.o.chain.forecasts(from, 50)) this.known.set(f.seq, f);
        while (i < moving.length && moving[i]! < from + 50) i++;
      }
      this.lastSync = Date.now();
    })().finally(() => { this.syncing = null; });
    return this.syncing;
  }

  private readonly owners = new Map<number, string>();
  /**
   * Who answers for an agent, as the contract knows it: the registry owner that authorised the committer, or the
   * committer itself when it committed as the owner (the contract checked that against the Agent Registry).
   */
  private async ownerOf(agentId: number): Promise<string | null> {
    if (this.owners.has(agentId)) return this.owners.get(agentId)!;
    const committer = [...this.known.values()].find(f => f.agentId === agentId)?.committer;
    if (!committer) return null;
    const owner = (await this.o.chain.operator(agentId, committer).catch(() => null)) ?? committer;
    this.owners.set(agentId, owner);
    return owner;
  }

  private names(): Map<number, string> { return new Map(Object.entries(this.o.agents).map(([n, id]) => [id, n])); }

  /** The public view: every agent that has forecast here (Sentinel's and anyone else's), scored by the contract. */
  async report(limit = 50) {
    await this.sync();
    const names = this.names();
    const ids = [...new Set([...Object.values(this.o.agents), ...[...this.known.values()].map(f => f.agentId)])];
    const agents: OutcomeAgentRow[] = [];
    for (const id of ids) {
      const s = await this.o.chain.agent(id);
      if (!s.committed) continue;
      agents.push({ agentId: id, name: names.get(id) ?? null, owner: await this.ownerOf(id), committed: s.committed, revealed: s.revealed, resolved: s.resolved, scored: s.scored, forfeited: s.forfeited, ...deriveScore(s) });
    }
    agents.sort((a, b) => (b.skill ?? -Infinity) - (a.skill ?? -Infinity) || b.scored - a.scored);
    const all = [...this.known.values()].sort((a, b) => b.seq - a.seq);
    const txOf = new Map<number, string | null>();
    for (const e of this.entries.values()) for (const seq of Object.values(e.seqs)) txOf.set(seq, e.commitTx);
    return {
      contract: { ...this.o.chain.contract, explorer: explorerContract(this.o.network, this.o.chain.contract.index, this.o.chain.contract.subindex) },
      claimFormat: 'sentinel.rug/v<rule>:solana:<mint>@<horizon seconds>',
      agents,
      recent: all.slice(0, limit).map(f => ({ ...f, name: names.get(f.agentId) ?? null, tx: txOf.get(f.seq) ?? null })),
      totals: { forecasts: all.length, scored: all.filter(f => f.status === 'scored').length, forfeited: all.filter(f => f.status === 'forfeited').length, agents: agents.length },
    };
  }

  async agentReport(agentId: number, limit = 100) {
    await this.sync();
    const s = await this.o.chain.agent(agentId);
    const names = this.names();
    return {
      agent: { agentId, name: names.get(agentId) ?? null, owner: await this.ownerOf(agentId), committed: s.committed, revealed: s.revealed, resolved: s.resolved, scored: s.scored, forfeited: s.forfeited, ...deriveScore(s) } satisfies OutcomeAgentRow,
      forecasts: [...this.known.values()].filter(f => f.agentId === agentId).sort((a, b) => b.seq - a.seq).slice(0, limit),
    };
  }
}

// ── For other agents: the registry in two calls ─────────────────────────
/** The live testnet instance (cards/outcome-contract.json). */
export const OUTCOME_REGISTRY_TESTNET = { index: 13060, subindex: 0 } as const;

/**
 * Seal and open forecasts for an agent you own in the Concordium Agent Registry (or that its owner authorised you for).
 *   const registry = new OutcomeRegistry({ client: nodeClient('testnet'), account });
 *   const f = await registry.commitForecast({ agentId, claim, probability: 0.12, resolvesAt });   // keep f.salt
 *   await registry.reveal({ seq: f.seq, probability: 0.12, salt: f.salt });
 */
export class OutcomeRegistry {
  private readonly chain: OutcomeClient;
  constructor(private readonly o: { client: ConcordiumGRPCNodeClient; account: Account; network?: Network; contract?: { index: number; subindex: number }; log?: (m: string) => void }) {
    this.chain = new OutcomeClient({ client: o.client, network: o.network ?? 'testnet', contract: o.contract ?? OUTCOME_REGISTRY_TESTNET, ...(o.log ? { log: o.log } : {}) });
  }

  /**
   * Commit one forecast. Sealed by default: only the hash goes on chain until you reveal, and a sealed forecast never
   * revealed counts at the worst score. `resolver` defaults to your own account; name an independent one when you can.
   */
  async commitForecast(f: { agentId: number; claim: string; probability: number; resolvesAt: number; sealed?: boolean; resolver?: string; revealWindow?: number; evidence?: string }) {
    const salt = newSalt(), bps = toProbabilityBps(f.probability);
    const commitment = commitmentHex(f.agentId, bps, salt, f.claim);
    const r = await this.chain.commit(this.o.account, [{
      agentId: f.agentId, claim: f.claim, commitment, evidence: f.evidence ?? ZERO_HASH, resolver: f.resolver ?? this.o.account.address.toString(),
      resolvesAt: f.resolvesAt, revealWindow: f.revealWindow ?? 7 * 86_400, reveal: f.sealed === false ? { probabilityBps: bps, salt } : null,
    }]);
    return { seq: r.seqs[0]!, salt, commitment, txHash: r.txHash };
  }

  reveal(r: { seq: number; probability: number; salt: string }) { return this.chain.reveal(this.o.account, [{ seq: r.seq, probabilityBps: toProbabilityBps(r.probability), salt: r.salt }]); }
  resolve(r: { seq: number; outcome: boolean; evidence?: string }) { return this.chain.resolve(this.o.account, [{ seq: r.seq, outcome: r.outcome, evidence: r.evidence ?? ZERO_HASH }]); }
  async score(agentId: number) { const s = await this.chain.agent(agentId); return { ...s, ...deriveScore(s) }; }
}
