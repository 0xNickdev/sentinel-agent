// Post-quantum keys for agents: how Sentinel binds its own ML-DSA key to the ID-verified owner on
// Concordium, how it publishes its keys, and how `should_i_pay` reads another agent's readiness.
//
// Why it matters for a buyer: an agent's account and its answers are signed with Ed25519 or ECDSA
// today. A large quantum computer recovers those private keys from the public keys (Shor), so after
// that day anyone could produce "signed" answers in the agent's name, including back-dated ones. An
// agent that also signs with a post-quantum scheme, under a key its accountable owner bound on chain
// before that day, keeps its record attributable.
import { createHash } from 'node:crypto';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { readCapped, safeFetch } from './safe-fetch.js';

export const PQ_BINDING_TAG = 'sentinel.pqkey/1';
const POSSESSION_CONTEXT = new TextEncoder().encode(PQ_BINDING_TAG);

/** NIST post-quantum signature schemes (FIPS 204, 205, draft 206) and the stateful hash-based ones (SP 800-208). */
export const PQ_SIGNATURE_ALG = /^(ML-DSA-(44|65|87)|SLH-DSA-[A-Z0-9-]+|FN-DSA-(512|1024)|Falcon-(512|1024)|Dilithium[235]|SPHINCS\+.*|XMSS(MT)?.*|LMS.*|HSS.*)$/i;

/** Compact agent list: 981-989 for a run, comma-separated otherwise. */
export function agentRange(ids: number[]): string {
  const s = [...new Set(ids)].sort((a, b) => a - b);
  if (!s.length) return '';
  return s.every((x, i) => x === s[0]! + i) && s.length > 2 ? `${s[0]}-${s.at(-1)}` : s.join(',');
}

/**
 * The statement the owner account writes on chain with registerData (CBOR text, under 256 bytes):
 * sentinel.pqkey/1|ML-DSA-65|sha256:<hash of the public key>|owner:<account>|agents:981-989
 */
export function bindingStatement(o: { alg: string; publicKeyHex: string; owner: string; agents: number[] }): string {
  const h = createHash('sha256').update(Buffer.from(o.publicKeyHex, 'hex')).digest('hex');
  return `${PQ_BINDING_TAG}|${o.alg}|sha256:${h}|owner:${o.owner}|agents:${agentRange(o.agents)}`;
}

const possessionMessage = (statement: string) => new Uint8Array(createHash('sha256').update(statement).digest());

/** The key's half of the binding: the ML-DSA key signs the statement, so the owner cannot bind a key it does not hold. */
export function signPossession(secretKey: Uint8Array, statement: string): string {
  return Buffer.from(ml_dsa65.sign(possessionMessage(statement), secretKey, { context: POSSESSION_CONTEXT })).toString('hex');
}

export function verifyPossession(publicKeyHex: string, statement: string, signatureHex: string): boolean {
  try { return ml_dsa65.verify(Buffer.from(signatureHex, 'hex'), possessionMessage(statement), Buffer.from(publicKeyHex, 'hex'), { context: POSSESSION_CONTEXT }); } catch { return false; }
}

/** What scripts/pq-bind.ts writes to cards/pq-binding.json and the gateway serves. */
export interface PqBinding { network: string; owner: string; alg: string; statement: string; possession: string; tx: string; explorer: string; at: string }

// ── /.well-known/agent-keys.json ────────────────────────────────────────

export const AGENT_KEYS_FORMAT = 'agent-keys/v1';

export interface AgentKey {
  alg: string;
  publicKey: string;
  use: 'sign';
  /** CIS-8004 token ids that sign with this key; absent means every agent whose card is on this origin */
  agents?: number[];
  /** where the key is bound to an accountable owner on chain, if anywhere */
  binding?: { chain: string; tx: string; statement?: string; possession?: string } | null;
}

export interface AgentKeys { format: typeof AGENT_KEYS_FORMAT; keys: AgentKey[]; note?: string }

// ── Readiness of another agent ─────────────────────────────────────────

export interface QuantumReadiness {
  /** true: a post-quantum signing key is published for this agent; false: none found; null: could not tell */
  ready: boolean | null;
  alg: string | null;
  source: 'card' | 'well-known' | null;
  /** a chain transaction the publisher says binds the key to its owner (claimed, not checked here) */
  bindingTx: string | null;
  /** also publishes a classical key, so its answers can carry a hybrid signature */
  hybrid: boolean;
  reason: string;
  scored: false;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** Every {alg, publicKey|key|...} object anywhere in a JSON document, depth-limited. */
function keysIn(doc: unknown, depth = 0, out: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  if (depth > 6 || out.length > 50) return out;
  if (Array.isArray(doc)) { for (const x of doc) keysIn(x, depth + 1, out); return out; }
  if (!isObj(doc)) return out;
  const alg = doc.alg ?? doc.algorithm ?? doc.kty;
  if (typeof alg === 'string') out.push(doc);
  for (const v of Object.values(doc)) keysIn(v, depth + 1, out);
  return out;
}

const appliesTo = (k: Record<string, unknown>, tokenId: number) => !Array.isArray(k.agents) || k.agents.some(a => Number(a) === tokenId);

/** Pure part: decide readiness from what the card and the well-known file contain. */
export function readinessFrom(tokenId: number, card: unknown, wellKnown: unknown): QuantumReadiness {
  const fromCard = keysIn(card).filter(k => appliesTo(k, tokenId));
  const fromWellKnown = isObj(wellKnown) && Array.isArray(wellKnown.keys) ? (wellKnown.keys as unknown[]).filter(isObj).filter(k => appliesTo(k, tokenId)) : [];
  const all: Array<[Record<string, unknown>, 'card' | 'well-known']> = [...fromCard.map(k => [k, 'card'] as [Record<string, unknown>, 'card']), ...fromWellKnown.map(k => [k, 'well-known'] as [Record<string, unknown>, 'well-known'])];
  const algOf = (k: Record<string, unknown>) => String(k.alg ?? k.algorithm ?? k.kty ?? '');
  const pq = all.find(([k]) => PQ_SIGNATURE_ALG.test(algOf(k)));
  const hybrid = !!pq && all.some(([k]) => /^(Ed25519|EdDSA|ES256K?|secp256k1|ECDSA.*)$/i.test(algOf(k)));
  if (!pq) return { ready: false, alg: null, source: null, bindingTx: null, hybrid: false, scored: false, reason: 'no post-quantum signing key published: once a large quantum computer breaks Ed25519/ECDSA, answers could be forged in its name (informational, not scored)' };
  const [k, source] = pq;
  const b = isObj(k.binding) && typeof k.binding.tx === 'string' && /^[0-9a-f]{64}$/i.test(k.binding.tx) ? k.binding.tx : null;
  return {
    ready: true, alg: algOf(k), source, bindingTx: b, hybrid, scored: false,
    reason: `signs with ${algOf(k)}${hybrid ? ' alongside a classical key (hybrid)' : ''}: its answers stay attributable after a quantum computer breaks Ed25519${b ? `; key bound to its owner on chain (tx ${b.slice(0, 12)}…)` : ''} (informational, not scored)`,
  };
}

async function getJson(url: string, f?: typeof fetch): Promise<unknown> {
  const res = await safeFetch(url, { timeoutMs: 5_000, ...(f ? { fetch: f } : {}) });
  if (!res.ok) { await res.body?.cancel(); return null; }
  try { return JSON.parse(Buffer.from(await readCapped(res, 256 * 1024)).toString('utf8')); } catch { return null; }
}

/** Reads the agent's card and /.well-known/agent-keys.json on the card's origin. Never throws. */
export async function quantumReadiness(tokenId: number, cardUri: string | null, o: { fetch?: typeof fetch } = {}): Promise<QuantumReadiness> {
  if (!cardUri) return { ready: null, alg: null, source: null, bindingTx: null, hybrid: false, scored: false, reason: 'no agent card URI in the registry: post-quantum readiness unknown' };
  try {
    const origin = new URL(cardUri).origin;
    const [card, wk] = await Promise.all([getJson(cardUri, o.fetch).catch(() => null), getJson(`${origin}/.well-known/agent-keys.json`, o.fetch).catch(() => null)]);
    if (card == null && wk == null) return { ready: null, alg: null, source: null, bindingTx: null, hybrid: false, scored: false, reason: 'agent card unreachable: post-quantum readiness unknown' };
    return readinessFrom(tokenId, card, wk);
  } catch {
    return { ready: null, alg: null, source: null, bindingTx: null, hybrid: false, scored: false, reason: 'agent card URI is not a public URL: post-quantum readiness unknown' };
  }
}
