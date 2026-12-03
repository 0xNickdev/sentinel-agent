// Collect the payment graph between registered agents from the public wallet-proxy.
//   node dist/scripts/payment-graph.js [--network testnet]
// Lists the registry, reads each agent account's transfer history, keeps transfers between two agent accounts. Writes cards/payment-graph-<network>.json. Read-only.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectPaymentGraph } from '../paygraph.js';
import { listAllAgents } from '../registry-audit.js';
import { buildEdges } from '../trust.js';

const args = process.argv.slice(2);
const i = args.indexOf('--network');
const network = (i >= 0 ? args[i + 1] : 'testnet') as 'testnet' | 'mainnet';
const log = (m: string) => console.error(m);
const cards = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cards');

const agents = await listAllAgents(network);
log(`[${network}] ${agents.length} agents`);

const graph = await collectPaymentGraph(network, agents, { log });
const edges = buildEdges(graph.payments);
writeFileSync(join(cards, `payment-graph-${network}.json`), JSON.stringify(graph) + '\n');
console.log(JSON.stringify({ network, accounts: graph.accounts, payments: graph.payments.length, sponsored: graph.payments.filter(p => p.sponsored).length, edges: edges.length, payers: new Set(edges.map(e => e.from)).size, payees: new Set(edges.map(e => e.to)).size }, null, 2));
