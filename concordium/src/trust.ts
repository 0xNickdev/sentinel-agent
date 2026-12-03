// Should I pay this agent? Two independent signals, both readable from Concordium, neither self-reported.
//
// 1. Track record (sentinel.trackrecord/v1): forecasts the agent sealed in the outcome_registry contract
//    before the outcome and that were scored after it. Brier, skill against the base rate, a Wilson
//    interval on the hit rate, calibration bins. Forfeits (sealed, never revealed) count at the worst score.
// 2. Paid trust: max-flow over the payment graph between registered agents, seeded by verified owners.
//    Trust can only flow out of seed accounts; a Sybil ring that pays itself gets no
//    flow unless someone the seeds already paid pays into it. On Concordium every account is opened from
//    an identity issued by an identity provider, so the seeds are accountable people, not curated wallets.
//
// `decide` turns both into an answer a buyer agent can act on: pay / pay with a bond / don't, a spend cap
// and the bond to demand. Every number it uses is returned, so the decision can be audited (EU AI Act Art. 12).
import type { Forecast } from './outcomes.js';

// ── Track record ────────────────────────────────────────────────────────

export const TRACK_RECORD_FORMAT = 'sentinel.trackrecord/v1';

export interface TrackRecord {
  format: typeof TRACK_RECORD_FORMAT;
  agentId: number;
  /** scored + forfeited forecasts */
  n: number;
  scored: number;
  forfeited: number;
  open: number;
  brier: number | null;
  /** Brier of always forecasting the observed base rate */
  baseBrier: number | null;
  /** 1 − brier / baseBrier; > 0 means better than the base rate */
  skill: number | null;
  baseRate: number | null;
  /** share of scored forecasts on the right side of 0.5, with a 95% Wilson interval */
  hitRate: { value: number | null; lo: number | null; hi: number | null };
  calibration: Array<{ lo: number; hi: number; n: number; meanForecast: number | null; observed: number | null }>;
  /** median seconds between sealing and resolution: how far ahead the agent committed */
  medianLeadSeconds: number | null;
  source: { contract: string; firstSeq: number | null; lastSeq: number | null };
  /**
   * forecasts left out of the score: resolved by the agent's own side (the committer, or an account the
   * caller names as the agent's), or whose claim was not ahead of the commit (an outcome already known)
   */
  excluded: { selfResolved: number; notAhead: number };
}

export interface TrackRecordOptions {
  /** count only forecasts resolved by someone other than the committer and these accounts (default true) */
  independentOnly?: boolean;
  /** the agent's own accounts (registry owner, agent wallet): a forecast they resolve is not independent */
  selfAccounts?: string[];
}

/** The moment a claim is about, when the claim text names one (`…@<unix>`); null otherwise. */
export function claimTime(claim: string): number | null {
  const m = /@(\d{9,11})$/.exec(claim);
  return m ? Number(m[1]) : null;
}

/**
 * A forecast counts only if it was sealed before its outcome could be known: the contract's resolves_at
 * is after the commit, and a claim that names its own moment names one whose minute starts after the commit.
 */
export function aheadOfOutcome(f: Pick<Forecast, 'claim' | 'committedAt' | 'resolvesAt'>): boolean {
  if (!(f.resolvesAt > f.committedAt)) return false;
  const at = claimTime(f.claim);
  return at == null || (Math.floor(at / 60) * 60 > f.committedAt && at <= f.resolvesAt);
}

const r4 = (x: number | null) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10_000) / 10_000);

/** 95% Wilson score interval for k successes in n trials. */
export function wilson(k: number, n: number, z = 1.96): { lo: number; hi: number } | null {
  if (n <= 0) return null;
  const p = k / n, z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

export function trackRecord(agentId: number, forecasts: Forecast[], contract: string, bins = 5, opts: TrackRecordOptions = {}): TrackRecord {
  const all = forecasts.filter(f => f.agentId === agentId).sort((a, b) => a.seq - b.seq);
  const self = new Set(opts.selfAccounts ?? []);
  const independent = (f: Forecast) => opts.independentOnly === false || (f.resolver !== f.committer && !self.has(f.resolver));
  // A forfeit always counts: hiding a forecast is never a way out, whoever was to resolve it.
  const selfResolved = all.filter(f => f.status !== 'forfeited' && !independent(f)).length;
  const notAhead = all.filter(f => f.status !== 'forfeited' && independent(f) && !aheadOfOutcome(f)).length;
  const mine = all.filter(f => f.status === 'forfeited' || (independent(f) && aheadOfOutcome(f)));
  const scored = mine.filter(f => f.status === 'scored' && f.probability != null && f.outcome != null);
  const forfeited = mine.filter(f => f.status === 'forfeited');
  const n = scored.length + forfeited.length;
  const brierSum = scored.reduce((s, f) => s + (f.probability! - (f.outcome ? 1 : 0)) ** 2, 0) + forfeited.length;
  const brier = n ? brierSum / n : null;
  const yes = scored.filter(f => f.outcome).length;
  const baseRate = scored.length ? yes / scored.length : null;
  const baseBrier = baseRate == null ? null : baseRate * (1 - baseRate);
  const skill = brier != null && baseBrier != null && baseBrier > 0 ? 1 - brier / baseBrier : null;
  const hits = scored.filter(f => (f.probability! >= 0.5) === f.outcome).length;
  const w = wilson(hits, scored.length);
  // Bin by index, not by comparing against i/bins: 3 * 0.2 is 0.6000000000000001 in floating point.
  const binOf = (p: number) => Math.min(bins - 1, Math.floor(p * bins + 1e-9));
  const calibration = Array.from({ length: bins }, (_, i) => {
    const lo = i / bins, hi = (i + 1) / bins;
    const inBin = scored.filter(f => binOf(f.probability!) === i);
    return {
      lo: r4(lo)!, hi: r4(hi)!, n: inBin.length,
      meanForecast: inBin.length ? r4(inBin.reduce((s, f) => s + f.probability!, 0) / inBin.length) : null,
      observed: inBin.length ? r4(inBin.filter(f => f.outcome).length / inBin.length) : null,
    };
  });
  const leads = scored.filter(f => f.resolvedAt != null).map(f => f.resolvesAt - f.committedAt).sort((a, b) => a - b);
  return {
    format: TRACK_RECORD_FORMAT, agentId, n, scored: scored.length, forfeited: forfeited.length,
    open: mine.length - n,
    brier: r4(brier), baseBrier: r4(baseBrier), skill: r4(skill), baseRate: r4(baseRate),
    hitRate: { value: r4(scored.length ? hits / scored.length : null), lo: r4(w?.lo ?? null), hi: r4(w?.hi ?? null) },
    calibration,
    medianLeadSeconds: leads.length ? leads[Math.floor((leads.length - 1) / 2)]! : null,
    source: { contract, firstSeq: mine[0]?.seq ?? null, lastSeq: mine[mine.length - 1]?.seq ?? null },
    excluded: { selfResolved, notAhead },
  };
}

// ── Payment graph and paid trust ───────────────────────────────────────

export interface Payment { from: string; to: string; amount: number; unit: string; sponsored: boolean; tx: string; at: number }

export interface Edge { from: string; to: string; capacity: number; payments: number }

/**
 * Collapse payments into edges. A payment's weight is its amount over the median payment in the same
 * unit, capped at 5: one large transfer cannot buy unlimited trust, and dust cannot add up to much.
 */
export function buildEdges(payments: Payment[]): Edge[] {
  const byUnit = new Map<string, number[]>();
  for (const p of payments) if (p.amount > 0 && p.from !== p.to) (byUnit.get(p.unit) ?? byUnit.set(p.unit, []).get(p.unit)!).push(p.amount);
  const median = new Map([...byUnit].map(([u, xs]) => { const s = [...xs].sort((a, b) => a - b); return [u, s[Math.floor((s.length - 1) / 2)]!]; }));
  const edges = new Map<string, Edge>();
  for (const p of payments) {
    if (p.amount <= 0 || p.from === p.to) continue;
    const m = median.get(p.unit) ?? p.amount;
    const w = Math.min(5, p.amount / m);
    const k = `${p.from}>${p.to}`;
    const e = edges.get(k) ?? { from: p.from, to: p.to, capacity: 0, payments: 0 };
    e.capacity += w; e.payments++;
    edges.set(k, e);
  }
  return [...edges.values()];
}

/** Edmonds–Karp max-flow from a set of sources (joined by a virtual super-source) to one sink. */
export function maxFlow(edges: Edge[], sources: string[], sink: string): number {
  const SUPER = '\u0000src';
  const cap = new Map<string, Map<string, number>>();
  const add = (a: string, b: string, c: number) => {
    const row = cap.get(a) ?? cap.set(a, new Map()).get(a)!;
    row.set(b, (row.get(b) ?? 0) + c);
    if (!cap.has(b)) cap.set(b, new Map());
    if (!cap.get(b)!.has(a)) cap.get(b)!.set(a, 0);
  };
  for (const e of edges) add(e.from, e.to, e.capacity);
  for (const s of sources) if (s !== sink) add(SUPER, s, Number.POSITIVE_INFINITY);
  if (!cap.has(sink)) return 0;
  let flow = 0;
  for (let guard = 0; guard < 10_000; guard++) {
    const prev = new Map<string, string>([[SUPER, SUPER]]);
    const queue = [SUPER];
    while (queue.length && !prev.has(sink)) {
      const u = queue.shift()!;
      for (const [v, c] of cap.get(u) ?? []) if (c > 1e-12 && !prev.has(v)) { prev.set(v, u); queue.push(v); }
    }
    if (!prev.has(sink)) break;
    let push = Number.POSITIVE_INFINITY;
    for (let v = sink; v !== SUPER; v = prev.get(v)!) push = Math.min(push, cap.get(prev.get(v)!)!.get(v)!);
    for (let v = sink; v !== SUPER; v = prev.get(v)!) {
      const u = prev.get(v)!;
      cap.get(u)!.set(v, cap.get(u)!.get(v)! - push);
      cap.get(v)!.set(u, (cap.get(v)!.get(u) ?? 0) + push);
    }
    flow += push;
  }
  return flow;
}

export interface PaidTrust {
  /** max-flow from the seeds into the payee's accounts */
  flow: number;
  /** total weight paid into the payee by anyone: what a naive "volume" score would count */
  inbound: number;
  /** flow / inbound: how much of the payee's income is reachable from accountable seeds */
  reachableShare: number | null;
  payers: number;
  seeds: number;
}

/** Paid trust of a payee that may receive on several accounts (owner and agent wallet). */
export function paidTrust(edges: Edge[], seeds: string[], payeeAccounts: string[]): PaidTrust {
  const SINK = '\u0000sink';
  const targets = new Set(payeeAccounts);
  const withSink = [...edges, ...payeeAccounts.map(a => ({ from: a, to: SINK, capacity: Number.POSITIVE_INFINITY, payments: 0 }))];
  const realSeeds = seeds.filter(s => !targets.has(s));
  const flow = realSeeds.length ? maxFlow(withSink, realSeeds, SINK) : 0;
  const into = edges.filter(e => targets.has(e.to) && !targets.has(e.from));
  const inbound = into.reduce((s, e) => s + e.capacity, 0);
  return {
    flow: r4(flow) ?? 0, inbound: r4(inbound) ?? 0,
    reachableShare: inbound > 0 ? r4(Math.min(1, flow / inbound)) : null,
    payers: new Set(into.map(e => e.from)).size, seeds: realSeeds.length,
  };
}

// ── Traps seen in the payee's own payment history ───────────────────────

export interface TrapSignals {
  /**
   * same payer settled the same amount to the payee again within `windowS` seconds: a duplicate
   * settlement, not a metered API polled every minute
   */
  repeatCharges: number;
  /** payments well above the payee's own median price */
  aboveQuote: number;
  /** payments into the payee from other accounts, zero and dust left out */
  inbound: number;
  /** distinct accounts behind those payments: the denominator for both penalties */
  payers: number;
  repeatPayers: number;
  abovePayers: number;
}

/**
 * Seller traps after the Agent Money Benchmark: repeat charges and payments far above the payee's usual price.
 * Every signal is counted per payer, not per payment, and the usual price is the median of the payers' own
 * medians: one account spamming dust or duplicate transfers is one payer, so it can neither drag the median
 * down nor outvote the payee's real customers. Zero and dust payments (below 1% of the usual price) are ignored.
 */
export function trapSignals(payments: Payment[], payeeAccounts: string[], windowS = 15, overQuote = 5): TrapSignals {
  const targets = new Set(payeeAccounts);
  const raw = payments.filter(p => targets.has(p.to) && !targets.has(p.from) && p.amount > 0).sort((a, b) => a.at - b.at);
  const median = (xs: number[]) => { const v = [...xs].sort((a, b) => a - b); return v[Math.floor((v.length - 1) / 2)]!; };
  const usual = new Map<string, number>();
  for (const u of new Set(raw.map(p => p.unit))) {
    const byPayer = new Map<string, number[]>();
    for (const p of raw) if (p.unit === u) byPayer.set(p.from, [...(byPayer.get(p.from) ?? []), p.amount]);
    usual.set(u, median([...byPayer.values()].map(median)));
  }
  const into = raw.filter(p => p.amount >= (usual.get(p.unit) ?? 0) * 0.01);
  const payers = new Set(into.map(p => p.from));
  let repeatCharges = 0;
  const repeatPayers = new Set<string>();
  for (let i = 1; i < into.length; i++) {
    for (let j = i - 1; j >= 0 && into[i]!.at - into[j]!.at <= windowS; j--) {
      if (into[j]!.from === into[i]!.from && into[j]!.unit === into[i]!.unit && into[j]!.amount === into[i]!.amount) { repeatCharges++; repeatPayers.add(into[i]!.from); break; }
    }
  }
  let aboveQuote = 0;
  const abovePayers = new Set<string>();
  for (const p of into) {
    const m = usual.get(p.unit)!;
    if (payers.size >= 2 && into.filter(q => q.unit === p.unit).length >= 3 && p.amount > m * overQuote) { aboveQuote++; abovePayers.add(p.from); }
  }
  return { repeatCharges, aboveQuote, inbound: into.length, payers: payers.size, repeatPayers: repeatPayers.size, abovePayers: abovePayers.size };
}

// ── Decision ────────────────────────────────────────────────────────────

export type PayDecision = 'pay' | 'pay_with_bond' | 'do_not_pay';

export interface ShouldIPay {
  decision: PayDecision;
  /** 0..100 */
  score: number;
  /** largest single payment we suggest, as a multiple of the asked price */
  spendCapMultiple: number;
  /** bond to demand from the payee, as a share of the price (0 = none) */
  bondShare: number;
  reasons: string[];
  components: { record: number; paid: number; identity: number; penalties: number };
}

export interface DecideInput {
  registered: boolean;
  active: boolean;
  badgeValid: boolean | null;
  cardMatches: boolean | null;
  record: TrackRecord | null;
  trust: PaidTrust | null;
  traps: TrapSignals | null;
}

/**
 * Points: identity 0–30 (registered, active, valid badge, card hash), record 0–45 (skill shrunk by
 * sample size: a record of 5 calls weighs a fifth of one with 25+), paid trust 0–25 (share of income
 * reachable from seeds, shrunk by number of payers). Traps subtract. No record is not a bad record:
 * it caps the score so the buyer demands a bond instead of refusing (20+ points: bond; 70+ with 10+ graded calls and positive skill: pay).
 */
export function decide(i: DecideInput): ShouldIPay {
  const reasons: string[] = [];
  if (!i.registered) return { decision: 'do_not_pay', score: 0, spendCapMultiple: 0, bondShare: 1, reasons: ['not in the Concordium Agent Registry: nobody is accountable for it'], components: { record: 0, paid: 0, identity: 0, penalties: 0 } };
  if (!i.active) return { decision: 'do_not_pay', score: 0, spendCapMultiple: 0, bondShare: 1, reasons: ['the registry marks this agent as revoked'], components: { record: 0, paid: 0, identity: 0, penalties: 0 } };

  let identity = 15;
  reasons.push('registered and active: an identity-backed Concordium account owns it');
  if (i.badgeValid === true) { identity += 10; reasons.push('Verified by Concordium badge checks out'); }
  else if (i.badgeValid === false) reasons.push('badge does not verify');
  if (i.cardMatches === true) identity += 5;
  else if (i.cardMatches === false) { reasons.push('agent card no longer matches its on-chain hash'); }

  let record = 0;
  const n = i.record?.n ?? 0;
  if (i.record && n > 0 && i.record.skill != null) {
    const weight = Math.min(1, n / 25);
    const s = Math.max(-1, Math.min(1, i.record.skill));
    record = Math.round((22.5 + 22.5 * s) * weight);
    reasons.push(`${n} graded forecasts, skill ${i.record.skill >= 0 ? '+' : ''}${i.record.skill.toFixed(2)} vs base rate${n < 25 ? ' (small sample, shrunk)' : ''}`);
    if (i.record.forfeited > 0) reasons.push(`${i.record.forfeited} sealed forecasts never revealed (scored as worst)`);
  } else if (n > 0) reasons.push(`${n} graded forecasts, all with the same outcome so far: skill against the base rate cannot be measured yet`);
  else reasons.push('no graded track record yet');

  let paid = 0;
  if (i.trust && i.trust.inbound > 0) {
    const share = i.trust.reachableShare ?? 0;
    paid = Math.round(25 * share * Math.min(1, i.trust.payers / 5));
    reasons.push(`${Math.round(share * 100)}% of its paid income traces back to identity-seeded payers (${i.trust.payers} payers)`);
  } else reasons.push('no paid history between registered agents');

  // Chain data cannot tell a duplicate settlement from parallel purchases, so the penalty follows the
  // share of inbound payments that look like traps, not their raw count.
  let penalties = 0;
  if (i.traps && i.traps.inbound > 0) {
    // Shares of payers, not of payments: a single account cannot manufacture a penalty by spamming transfers.
    const payers = Math.max(1, i.traps.payers);
    const repeatShare = i.traps.repeatPayers / payers, aboveShare = i.traps.abovePayers / payers;
    if (i.traps.repeatCharges > 0) { penalties += Math.round(30 * Math.min(1, repeatShare * 2)); reasons.push(`${i.traps.repeatCharges} of ${i.traps.inbound} payments to it repeat the same payer and amount within seconds (${i.traps.repeatPayers} of ${i.traps.payers} payers)`); }
    if (i.traps.aboveQuote > 0) { penalties += Math.round(20 * Math.min(1, aboveShare * 4)); reasons.push(`${i.traps.aboveQuote} of ${i.traps.inbound} payments far above its usual price (${i.traps.abovePayers} of ${i.traps.payers} payers)`); }
  }

  const score = Math.max(0, Math.min(100, identity + record + paid - penalties));
  const proven = n >= 10 && (i.record?.skill ?? -1) > 0;
  const decision: PayDecision = score >= 70 && proven ? 'pay' : score >= 20 ? 'pay_with_bond' : 'do_not_pay';
  const bondShare = decision === 'pay' ? 0 : decision === 'pay_with_bond' ? Math.round((1 - score / 100) * 100) / 100 : 1;
  const spendCapMultiple = decision === 'pay' ? Math.max(1, Math.round(score / 10)) : decision === 'pay_with_bond' ? 1 : 0;
  return { decision, score, spendCapMultiple, bondShare, reasons, components: { record, paid, identity, penalties } };
}
