#!/usr/bin/env node
// verify.mjs: check a Sentinel verdict without trusting Sentinel.
//
// Usage:  node verify.mjs [digest] [--api https://api.sentinelagent.pro] [--grpc host:port]
//         node verify.mjs --file verdict.json   (a saved copy: edit one field and watch a check fail)
//         (no digest: the newest anchored verdict)
// Needs:  Node 22+, `npm ci` in this repository (for @noble/post-quantum and @concordium/web-sdk).
//
// What it checks, each one on its own:
//   1. the digest is sha256 over the canonical JSON of the evidence and the conclusion,
//      recomputed here from the published verdict, with code that does not import Sentinel's;
//   2. the ML-DSA-65 signature (FIPS 204) over digest | mint | verdict | risk | time verifies
//      against the key Sentinel publishes at /.well-known/sentinel-keys.json;
//   3. the audit contract <13039,0> on Concordium testnet holds the same digest, mint, verdict
//      and risk score at the sequence number the verdict names, read straight from a public node;
//   4. the anchoring transaction is finalized, succeeded, and updated that contract;
//   5. each outcome grade the API reports matches the grade the contract holds.
// It sends no transaction and holds no key.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { credentials } from '@grpc/grpc-js';
import { ContractAddress, ContractName, EntrypointName, ReceiveName, ReturnValue, TransactionHash, affectedContracts, deserializeReceiveReturnValue, getTransactionRejectReason, serializeUpdateContractParameters } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

const AUDIT = { index: 13039n, subindex: 0n };
const CONTRACT = 'sentinel_audit';
const CONTEXT = new TextEncoder().encode('sentinel.verdict/1');

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); if (i < 0) return dflt; const v = args[i + 1]; args.splice(i, 2); return v; };
const API = opt('--api', 'https://api.sentinelagent.pro').replace(/\/$/, '');
const FILE = opt('--file', null);
const [gHost, gPort] = opt('--grpc', 'grpc.testnet.concordium.com:20000').split(':');
let digest = args[0];
if (digest && !/^[0-9a-f]{64}$/.test(digest)) { console.error('usage: node verify.mjs [64-hex digest] [--file verdict.json] [--api url] [--grpc host:port]'); process.exit(2); }

let failures = 0;
const ok = m => console.log(`OK    ${m}`);
const fail = m => { failures++; console.log(`FAIL  ${m}`); };
const info = m => console.log(`INFO  ${m}`);
const check = (cond, good, bad) => (cond ? ok(good) : fail(bad));

const get = async path => { const r = await fetch(`${API}${path}`); if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`); return r.json(); };

// Canonical JSON: keys sorted, arrays in order, values as JSON.stringify writes them.
const canonical = v => Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
  : JSON.stringify(v);

// The conclusion the digest covers: the judge's answer, the vetoes, each specialist's finding, the consensus.
// Prose that does not change the decision (scorecard, timeline, advocate) is published but not hashed.
const attested = v => ({
  verdict: v.verdict, riskScore: v.riskScore, probability: v.probability, confidence: v.confidence,
  headline: v.headline, decisive: v.decisive, reasoning: v.reasoning, topReasons: v.topReasons, action: v.action,
  vetoes: v.vetoes.map(x => x.code),
  findings: v.findings.map(f => ({ agent: f.agent, agentRegistryId: f.agentRegistryId, riskScore: f.riskScore, confidence: f.confidence, label: f.label, summary: f.summary })),
  consensus: { rule: v.consensus.rule, weightedScore: v.consensus.weightedScore, spread: v.consensus.spread, debateRounds: v.consensus.debateRounds },
  council: v.council ? { scores: v.council.scores } : null,
  models: v.models,
});

const schema = (() => { const b = readFileSync(new URL('./concordium/audit-contract/schema.bin', import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); })();
const client = new ConcordiumGRPCNodeClient(gHost, Number(gPort ?? 20000), credentials.createSsl(), { timeout: 20_000 });
async function view(entrypoint, param) {
  const parameter = param === undefined ? undefined : serializeUpdateContractParameters(ContractName.fromString(CONTRACT), EntrypointName.fromString(entrypoint), param, schema);
  const r = await client.invokeContract({ contract: ContractAddress.create(AUDIT.index, AUDIT.subindex), method: ReceiveName.fromString(`${CONTRACT}.${entrypoint}`), ...(parameter ? { parameter } : {}) });
  if (r.tag !== 'success' || !r.returnValue) throw new Error(`${entrypoint}: ${r.tag === 'failure' ? JSON.stringify(r.reason) : 'no return value'}`);
  const rv = ReturnValue.toBuffer(r.returnValue);
  return deserializeReceiveReturnValue(rv.buffer.slice(rv.byteOffset, rv.byteOffset + rv.byteLength), schema, ContractName.fromString(CONTRACT), EntrypointName.fromString(entrypoint));
}

try {
  if (FILE) digest = JSON.parse(readFileSync(FILE, 'utf8')).attestation?.digest;
  if (!digest) {
    const list = await get('/verdicts?limit=20');
    digest = list.find(x => x.concordiumTx)?.digest;
    if (!digest) throw new Error('no anchored verdict in the newest 20');
    info(`no digest given: checking the newest anchored verdict`);
  }
  const v = FILE ? JSON.parse(readFileSync(FILE, 'utf8')) : await get(`/verdicts/${digest}`);
  info(FILE ? `from ${FILE}` : `${API}/verdicts/${digest}`);
  info(`${v.mint} · ${v.verdict} · risk ${v.riskScore} · at ${new Date(v.at * 1000).toISOString()}`);

  // 1. digest
  const recomputed = createHash('sha256').update(canonical({ chain: v.chain, mint: v.mint, at: v.at, evidence: v.evidence, verdict: attested(v) })).digest('hex');
  check(recomputed === digest && v.attestation?.digest === digest, 'digest recomputed from the published evidence and conclusion', `digest mismatch: recomputed ${recomputed}`);

  // 2. post-quantum signature, against the published key
  const keys = await get('/.well-known/sentinel-keys.json');
  const sig = v.attestation?.signature;
  if (!sig) fail('verdict carries no signature');
  else {
    check(sig.alg === 'ML-DSA-65', 'signature algorithm is ML-DSA-65', `unexpected algorithm ${sig.alg}`);
    check(sig.publicKey === keys.attestation.publicKey, 'signing key is the one published at /.well-known/sentinel-keys.json', 'signing key differs from the published key');
    const msg = createHash('sha256').update(`${digest}|${v.mint}|${v.verdict}|${v.riskScore}|${v.at}`).digest();
    let valid = false;
    try { valid = ml_dsa65.verify(Buffer.from(sig.signature, 'hex'), msg, Buffer.from(keys.attestation.publicKey, 'hex'), { context: CONTEXT }); } catch { /* invalid */ }
    check(valid, 'ML-DSA-65 signature verifies over digest | mint | verdict | risk | time', 'signature does not verify');
  }

  // 3. the contract's own record
  const seq = v.stored?.auditSeq;
  if (seq == null) fail('verdict names no audit sequence number (not anchored)');
  else {
    const rec = await view('view', seq);
    info(`contract <13039,0> · record ${seq}, read from ${gHost}`);
    check(Buffer.from(rec.digest.map(Number)).toString('hex') === digest, `record ${seq} holds this digest`, `record ${seq} holds another digest`);
    check(rec.subject === v.mint && rec.verdict === v.verdict && Number(rec.risk_score) === v.riskScore, `record ${seq} holds the same mint, verdict and risk score`, `record ${seq} says ${rec.subject} ${rec.verdict} ${rec.risk_score}`);
    check(Number(rec.observed_at) === v.at, `record ${seq} holds the same observation time`, `record ${seq} observed_at ${rec.observed_at} ≠ ${v.at}`);
    info(`recorded on chain at ${rec.recorded_at} by ${rec.submitter}`);

    // 5. grades
    const onChain = await view('grades', seq);
    const reported = (v.outcomes ?? []).filter(o => o.concordiumTx);
    for (const o of reported) {
      const g = onChain.find(x => Number(x.horizon) === o.horizon);
      check(g && g.rugged === o.rugged, `grade at ${o.horizon / 3600} h is on chain: ${o.rugged ? 'rugged' : 'not rugged'}`, `grade at ${o.horizon} s: API says rugged=${o.rugged}, contract says ${g ? g.rugged : 'nothing'}`);
    }
    if (!reported.length) info('no outcome graded on chain yet');
  }

  // 4. the anchoring transaction
  const tx = v.attestation?.concordiumTx;
  if (!tx) fail('verdict names no anchoring transaction');
  else {
    const st = await client.getBlockItemStatus(TransactionHash.fromHexString(tx));
    const summary = st.status === 'finalized' ? st.outcome.summary : null;
    check(Boolean(summary), `transaction ${tx.slice(0, 12)}… is finalized`, `transaction ${tx} is ${st.status}`);
    if (summary) {
      check(!getTransactionRejectReason(summary), 'transaction succeeded', 'transaction was rejected');
      check(affectedContracts(summary).some(c => c.index === AUDIT.index && c.subindex === AUDIT.subindex), 'transaction updated contract <13039,0>', 'transaction did not touch contract <13039,0>');
    }
    info(`https://testnet.ccdscan.io/transactions/${tx}`);
  }
} catch (e) {
  fail(e instanceof Error ? e.message : String(e)); if (process.env.DEBUG) console.error(e);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
