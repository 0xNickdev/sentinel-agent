// Resolve due price claims that name Sentinel's resolver account, and forfeit overdue sealed forecasts.
//   node dist/scripts/resolve-claims.js            one pass
//   node dist/scripts/resolve-claims.js --loop     every 60 s (the API server runs the same loop when it has the submitter key)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '@sentinel/agents';
import { accountFromEnv, nodeClient } from '../chain.js';
import { ClaimResolver } from '../claims.js';
import { OutcomeClient } from '../outcomes.js';

loadEnv();
const log = (m: string) => console.error(`${new Date().toISOString().slice(11, 19)} ${m}`);
const account = accountFromEnv('CONCORDIUM_SUBMITTER');
if (!account) { console.error('CONCORDIUM_SUBMITTER_* is required'); process.exit(1); }
const file = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cards', 'outcome-contract.json');
const { contract } = JSON.parse(readFileSync(file, 'utf8')) as { contract: { index: number; subindex: number } };
const chain = new OutcomeClient({ client: nodeClient('testnet', process.env.CONCORDIUM_NODE), network: 'testnet', contract, log });
const resolver = new ClaimResolver({ chain, account, log });
// start() unrefs its timer so it never holds a server open; here the loop is the whole process, so hold it.
if (process.argv.includes('--loop')) { resolver.start(60_000); setInterval(() => {}, 1 << 30); }
else { console.log(JSON.stringify(await resolver.tick())); process.exit(0); }
