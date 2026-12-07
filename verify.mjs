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
//   5. each outcome grade the API reports matches the grade the contract holds;
//   6. hybrid: the Ed25519 half verifies too (verdicts signed since 5 Dec 2026 carry both);
//   7. both keys are bound on chain to the account that owns the agents: the ML-DSA key by a
//      registerData statement it also signed, the Ed25519 key through the CIS-8 External Key Registry,
//      and that account holds agent 981 in the Concordium Agent Registry (CIS-8004 balanceOf).
// It sends no transaction and holds no key.
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { credentials } from '@grpc/grpc-js';
import { AccountAddress, ContractAddress, ContractName, Parameter, EntrypointName, ReceiveName, ReturnValue, TransactionHash, affectedContracts, deserializeReceiveReturnValue, getTransactionRejectReason, serializeUpdateContractParameters } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

const AUDIT = { index: 13039n, subindex: 0n };
const CIS8 = { index: 12801n, subindex: 0n };
const REGISTRY = { index: 12802n, subindex: 0n }; // CIS-8004, the Concordium Agent Registry on testnet
const PQ_BINDING_CONTEXT = new TextEncoder().encode('sentinel.pqkey/1');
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

const finalized = async hash => { const st = await client.getBlockItemStatus(TransactionHash.fromHexString(hash)); return st.status === 'finalized' && !getTransactionRejectReason(st.outcome.summary) ? st.outcome.summary : null; };
/** registerData payloads are CBOR text strings: 0x60+len, 0x78 len, or 0x79 len16, then UTF-8. */
const cborText = hex => { const b = Buffer.from(hex, 'hex'); const h = b[0]; const off = h >= 0x60 && h < 0x78 ? 1 : h === 0x78 ? 2 : h === 0x79 ? 3 : -1; return off < 0 ? null : b.subarray(off).toString('utf8'); };
async function holdsAgent(account, tokenId) {
  const id = Buffer.alloc(8); id.writeBigUInt64LE(BigInt(tokenId));
  const param = Buffer.concat([Buffer.from([1, 0, 8]), id, Buffer.from([0]), Buffer.from(AccountAddress.fromBase58(account).decodedAddress)]);
  const r = await client.invokeContract({ contract: ContractAddress.create(REGISTRY.index, REGISTRY.subindex), method: ReceiveName.fromString('CIS-8004.balanceOf'), parameter: Parameter.fromBuffer(param) });
  return r.tag === 'success' && r.returnValue && Buffer.from(ReturnValue.toBuffer(r.returnValue)).toString('hex') === '010001';
}
async function checkBindings(keys) {
  const b = keys.attestation?.binding;
  if (!b) { fail('the ML-DSA key names no on-chain binding'); return; }
  const s = await finalized(b.tx);
  check(s && s.transactionType === 'registerData', `ML-DSA key binding ${b.tx.slice(0, 12)}… is a finalized registerData`, `binding ${b.tx} is not a finalized registerData`);
  if (!s) return;
  const owner = s.sender.toString();
  const onChain = cborText(s.dataRegistered.data);
  const keyHash = createHash('sha256').update(Buffer.from(keys.attestation.publicKey, 'hex')).digest('hex');
  check(onChain === b.statement, 'the statement on chain is the one published', `chain holds "${onChain}"`);
  check(onChain?.startsWith(`sentinel.pqkey/1|ML-DSA-65|sha256:${keyHash}|owner:${owner}|`), 'it names this ML-DSA key, and the account that wrote it as owner', 'statement does not name this key and its sender');
  let pos = false;
  try { pos = ml_dsa65.verify(Buffer.from(b.possession, 'hex'), createHash('sha256').update(onChain).digest(), Buffer.from(keys.attestation.publicKey, 'hex'), { context: PQ_BINDING_CONTEXT }); } catch { /* invalid */ }
  check(pos, 'the ML-DSA key signed the same statement: both sides agree', 'possession signature does not verify');
  const agents = /\|agents:(\d+)/.exec(onChain ?? '')?.[1];
  if (agents) check(await holdsAgent(owner, agents), `${owner.slice(0, 8)}… holds agent ${agents} in the Concordium Agent Registry`, `${owner} does not hold agent ${agents}`);
  info(`https://testnet.ccdscan.io/transactions/${b.tx}`);

  const c = keys.classical?.binding;
  if (!keys.classical) return;
  if (!c) { fail('the Ed25519 key names no on-chain binding'); return; }
  const cs = await finalized(c.tx);
  const touched = cs ? affectedContracts(cs).some(x => x.index === CIS8.index && x.subindex === CIS8.subindex) : false;
  const carries = cs ? JSON.stringify(cs.events ?? [], (_, x) => (typeof x === 'bigint' ? String(x) : x)).includes(keys.classical.publicKey) : false;
  check(touched && carries && cs.sender.toString() === owner, `Ed25519 key bound by the same account in CIS-8 <12801,0> (${c.tx.slice(0, 12)}…)`, `Ed25519 binding ${c.tx} does not bind this key from ${owner}`);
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

    // 6. hybrid: the classical half, same message with the domain tag in front (Ed25519 has no context parameter)
    const ed = v.attestation?.classicalSignature;
    if (!ed) info('no Ed25519 half: signed before hybrid signing began (5 Dec 2026), ML-DSA-65 alone');
    else {
      check(keys.classical && ed.publicKey === keys.classical.publicKey, 'Ed25519 key is the one published beside the ML-DSA key', 'Ed25519 key differs from the published one');
      let edValid = false;
      try { edValid = edVerify(null, Buffer.concat([Buffer.from('sentinel.verdict/1|'), msg]), createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(ed.publicKey, 'hex')]), format: 'der', type: 'spki' }), Buffer.from(ed.signature, 'hex')); } catch { /* invalid */ }
      check(edValid, 'Ed25519 signature verifies too: hybrid, forging it needs both schemes broken', 'Ed25519 signature does not verify');
    }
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

  // 7. the keys, bound on chain to the account that owns the agents
  await checkBindings(keys);
} catch (e) {
  fail(e instanceof Error ? e.message : String(e)); if (process.env.DEBUG) console.error(e);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
