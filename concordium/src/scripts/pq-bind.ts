// Bind Sentinel's post-quantum verdict key (ML-DSA-65) to the ID-verified owner account on Concordium.
//   node dist/scripts/pq-bind.js
// Two halves, so neither side can claim the other alone:
//   - the owner account writes the statement on chain (registerData, CBOR text):
//       sentinel.pqkey/1|ML-DSA-65|sha256:<hash of the public key>|owner:<account>|agents:981-989
//   - the ML-DSA key signs the same statement (context sentinel.pqkey/1), published as `possession`.
// The CIS-8 External Key Registry has no ML-DSA proof scheme yet, hence registerData. Writes cards/pq-binding.json,
// which the gateway serves in /.well-known/sentinel-keys.json and agent-keys.json, and verify.mjs checks against the chain.
// Needs CONCORDIUM_OWNER_ADDRESS/KEY and SENTINEL_PQ_SEED (the same seed the API signs with) in .env.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keysFromSeed, loadEnv, ATTEST_ALG } from '@sentinel/agents';
import { accountFromEnv, cborText, nodeClient, registerData } from '../chain.js';
import { agentIdsFrom } from '../gateway.js';
import { bindingStatement, signPossession, verifyPossession, type PqBinding } from '../pqkey.js';
import type { Network } from '../registry.js';

loadEnv();
const network = (process.env.CONCORDIUM_NETWORK ?? 'testnet') as Network;
const owner = accountFromEnv('CONCORDIUM_OWNER');
const seed = process.env.SENTINEL_PQ_SEED;
if (!owner || !seed) { console.error('need CONCORDIUM_OWNER_ADDRESS/KEY and SENTINEL_PQ_SEED'); process.exit(1); }
const log = (m: string) => console.error(m);

const cardsDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cards');
const out = join(cardsDir, 'pq-binding.json');
const keys = keysFromSeed(seed);
const agents = agentIdsFrom(JSON.parse(readFileSync(join(cardsDir, 'registry.json'), 'utf8')));
const statement = bindingStatement({ alg: ATTEST_ALG, publicKeyHex: keys.publicKeyHex, owner: owner.address.toString(), agents });

if (existsSync(out)) {
  const prev = JSON.parse(readFileSync(out, 'utf8')) as PqBinding;
  if (prev.statement === statement && prev.network === network) { log(`already bound: ${prev.explorer}`); process.exit(0); }
}

const possession = signPossession(keys.secretKey, statement);
if (!verifyPossession(keys.publicKeyHex, statement, possession)) throw new Error('possession signature does not verify');
log(`statement (${Buffer.byteLength(statement)} bytes): ${statement}`);
const r = await registerData(nodeClient(network), network, owner, cborText(statement).toString('hex'), log);
const binding: PqBinding = { network, owner: owner.address.toString(), alg: ATTEST_ALG, statement, possession, tx: r.hash, explorer: r.explorer ?? '', at: new Date().toISOString() };
writeFileSync(out, JSON.stringify(binding, null, 2) + '\n');
log(`bound · ${r.explorer}`);
