// Deploy the outcome_registry contract (Proof-of-Outcome) and authorise Sentinel's operator for its agents.
//   node concordium/dist/scripts/deploy-outcomes.js [--operators-only]
// 1. Deploys outcome-contract/outcome_registry.wasm.v1 from the owner and initialises it against the Agent Registry
//    (CIS-8004) of the network, unless cards/outcome-contract.json already names an instance.
// 2. The owner of agents 981–989 lets the submitter account commit and resolve for them (setOperator). The contract
//    checks on chain that the sender holds each agent's registry token.
// Needs CONCORDIUM_OWNER_* (the agents' owner) and CONCORDIUM_SUBMITTER_* (the operator).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '@sentinel/agents';
import { accountFromEnv, deployModule, explorerContract, initContract, nodeClient } from '../chain.js';
import { OUTCOME_CONTRACT, OUTCOME_WASM_FILE, OutcomeClient, serializeOutcomeInit } from '../outcomes.js';
import { CONTRACTS, type Network } from '../registry.js';

loadEnv();
const network = (process.env.CONCORDIUM_NETWORK ?? 'testnet') as Network;
const owner = accountFromEnv('CONCORDIUM_OWNER');
const operator = accountFromEnv('CONCORDIUM_SUBMITTER');
if (!owner || !operator) { console.error('CONCORDIUM_OWNER_* and CONCORDIUM_SUBMITTER_* are required'); process.exit(1); }
const client = nodeClient(network, process.env.CONCORDIUM_NODE);
const log = (m: string) => console.error(m);
const cards = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cards');
const outFile = join(cards, 'outcome-contract.json');

let out = existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) as Record<string, unknown> & { contract: { index: number; subindex: number } } : null;
if (!out) {
  const registry = CONTRACTS[network].cis8004;
  log(`deploying ${OUTCOME_WASM_FILE} from ${owner.address.toString()} on ${network}; registry <${registry.index},${registry.subindex}>`);
  const dep = await deployModule(client, network, owner, OUTCOME_WASM_FILE, log);
  const init = await initContract(client, network, owner, dep.moduleRef, OUTCOME_CONTRACT, serializeOutcomeInit(registry), 30_000, log);
  out = { network, moduleRef: dep.moduleRef, deployTx: dep.hash, initTx: init.hash, contract: init.address, registry, explorer: explorerContract(network, init.address.index, init.address.subindex) };
  writeFileSync(outFile, JSON.stringify(out, null, 2) + '\n');
  log(`contract <${init.address.index},${init.address.subindex}> · ${out.explorer}`);
}

const oc = new OutcomeClient({ client, network, contract: out.contract, log });
const agents = Object.entries(JSON.parse(readFileSync(join(cards, 'registry.json'), 'utf8')) as Record<string, { tokenId: number }>).map(([name, r]) => ({ name, id: r.tokenId }));
const op = operator.address.toString();
const missing: typeof agents = [];
for (const a of agents) if ((await oc.operator(a.id, op)) !== owner.address.toString()) missing.push(a);
if (missing.length) {
  const r = await oc.setOperator(owner, missing.map(a => ({ agentId: a.id, operator: op, allowed: true })));
  log(`operator ${op} authorised for ${missing.map(a => `${a.name} ${a.id}`).join(', ')} · tx ${r.txHash}`);
  out = { ...out, operator: op, operatorTx: r.txHash };
  writeFileSync(outFile, JSON.stringify(out, null, 2) + '\n');
} else log(`operator ${op} already authorised for all ${agents.length} agents`);
console.log(JSON.stringify(out, null, 2));
