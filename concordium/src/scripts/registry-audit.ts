// Audit the Concordium Agent Registry (CIS-8004) on testnet and mainnet.
//   node dist/scripts/registry-audit.js                 both networks
//   node dist/scripts/registry-audit.js --network testnet
//   --badge-owners N   cap on owners whose badges are checked through the hosted service (default 250)
// Writes cards/registry-audit-<network>.json (summary + per-agent rows). Read-only: no keys, no transactions.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '@sentinel/agents';
import { nodeClient } from '../chain.js';
import { OutcomeClient, OUTCOME_REGISTRY_TESTNET } from '../outcomes.js';
import { callRegistryTool, type Network } from '../registry.js';
import { endpointLive, fetchCard, hostOf, listAllAgents, pool, summarize, type AgentAuditRow, type CardFetch } from '../registry-audit.js';

loadEnv();
const args = process.argv.slice(2);
const argOf = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const networks = (argOf('--network') ? [argOf('--network')] : ['testnet', 'mainnet']) as Network[];
const badgeOwnerCap = Number(argOf('--badge-owners') ?? 250);
const log = (m: string) => console.error(m);
const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cards');

/** agentId → number of forecasts in the testnet outcome registry. */
async function gradedCounts(): Promise<Map<number, number>> {
  const counts = new Map<number, number>();
  const chain = new OutcomeClient({ client: nodeClient('testnet'), network: 'testnet', contract: OUTCOME_REGISTRY_TESTNET });
  const total = await chain.count();
  for (let from = 0; from < total; from += 50) {
    for (const f of await chain.forecasts(from, 50)) if (f.status === 'scored' || f.status === 'forfeited') counts.set(f.agentId, (counts.get(f.agentId) ?? 0) + 1);
  }
  return counts;
}

interface BadgeReport { agents: Array<{ token_id: number; badge_valid: boolean }> }

async function audit(network: Network) {
  log(`[${network}] listing agents…`);
  const agents = await listAllAgents(network);
  log(`[${network}] ${agents.length} agents`);

  const uris = [...new Set(agents.map(a => a.agent_uri).filter((u): u is string => !!u && /^https?:\/\//i.test(u)))];
  log(`[${network}] fetching ${uris.length} distinct cards…`);
  const cardByUri = new Map<string, CardFetch>();
  await pool(uris, 24, async (u, i) => { cardByUri.set(u, await fetchCard(u)); if (i % 200 === 0) log(`  cards ${i}/${uris.length}`); });

  const endpoints = new Set<string>();
  for (const c of cardByUri.values()) if (c.ok && c.facts.endpoints[0]) endpoints.add(c.facts.endpoints[0]);
  log(`[${network}] probing ${endpoints.size} distinct endpoints…`);
  const liveByEndpoint = new Map<string, boolean>();
  await pool([...endpoints], 24, async e => { liveByEndpoint.set(e, await endpointLive(e)); });

  const graded = network === 'testnet' ? await gradedCounts().catch(e => { log(`graded lookup failed: ${e}`); return new Map<number, number>(); }) : new Map<number, number>();

  const rows: AgentAuditRow[] = agents.map(a => {
    const c = a.agent_uri ? cardByUri.get(a.agent_uri) : undefined;
    const card: AgentAuditRow['card'] = !a.agent_uri ? 'no_uri' : !c || !c.ok ? 'unreachable' : c.sha256 === (a.metadata_hash_hex ?? '').toLowerCase() ? 'match' : 'mismatch';
    const ep = c?.ok ? c.facts.endpoints[0] : undefined;
    return {
      tokenId: a.token_id, owner: a.owner_account, status: a.status, uri: a.agent_uri, uriHost: hostOf(a.agent_uri), card,
      endpointLive: ep ? liveByEndpoint.get(ep) ?? false : null,
      hasBadge: c?.ok ? c.facts.hasBadge : false, badgeValid: null, x402: c?.ok ? c.facts.x402 : false,
      graded: graded.get(a.token_id) ?? 0,
    };
  });

  // Badges: the hosted checker validates every badge an owner holds (on-chain record, card hash, extension form).
  const owners = [...new Set(rows.filter(r => r.hasBadge && r.status === 'Active').map(r => r.owner))].slice(0, badgeOwnerCap);
  log(`[${network}] checking badges for ${owners.length} owners…`);
  const byToken = new Map(rows.map(r => [r.tokenId, r]));
  await pool(owners, 3, async owner => {
    try {
      const rep = await callRegistryTool<BadgeReport>('check_badge', { id: owner, network });
      for (const a of rep.agents) { const r = byToken.get(a.token_id); if (r) r.badgeValid = a.badge_valid; }
    } catch (e) { log(`  badge ${owner.slice(0, 8)}…: ${e instanceof Error ? e.message : e}`); }
  });

  const summary = { ...summarize(network, rows), badgeOwnersChecked: owners.length, badgeOwnerCap };
  const file = join(outDir, `registry-audit-${network}.json`);
  writeFileSync(file, JSON.stringify({ summary, rows }, null, 1) + '\n');
  log(`[${network}] wrote ${file}`);
  console.log(JSON.stringify(summary, null, 2));
}

for (const n of networks) await audit(n);
