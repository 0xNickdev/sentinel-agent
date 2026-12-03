// The Sentinel agents as the registry sees them: one Agent Card each. The
// swarm's specialists stay narrow, so each card advertises exactly one skill;
// the gateway card advertises the MCP and A2A services other agents call.
import type { AgentCardInput, Erc8004Fields } from './registry.js';

export const SENTINEL_AGENT_KEYS = ['gateway', 'judge', 'holders', 'snipers', 'funding', 'creator', 'contract', 'market', 'flows'] as const;
export type SentinelAgentKey = (typeof SENTINEL_AGENT_KEYS)[number];

export interface ManifestOptions {
  /** public base URL where cards and services are hosted, no trailing slash */
  baseUrl: string;
  /** the showcase site (docs, agent pages); defaults to https://sentinelagent.pro */
  siteUrl?: string;
  ownerAccount: string;
  provider?: { organization: string; url?: string };
}

const cardUri = (base: string, key: SentinelAgentKey) => (key === 'gateway' ? `${base}/.well-known/agent-card.json` : `${base}/agents/${key}/agent-card.json`);

export function agentCards(o: ManifestOptions): Record<SentinelAgentKey, AgentCardInput> {
  const site = o.siteUrl ?? 'https://sentinelagent.pro';
  const provider = o.provider ?? { organization: 'Sentinel', url: site };
  const common = { ownerAccount: o.ownerAccount, provider, documentationUrl: `${site}/docs` };
  // Every agent is reached through the gateway; specialists do not expose their own endpoints.
  const erc8004 = (x402Support: boolean): Erc8004Fields => ({
    image: `${site}/favicon.ico`,
    services: [
      { name: 'MCP', endpoint: `${o.baseUrl}/mcp`, version: '2025-06-18' },
      { name: 'A2A', endpoint: `${o.baseUrl}/a2a`, version: '1.0' },
      { name: 'x402', endpoint: `${o.baseUrl}/x402/verdict`, version: '2' },
      { name: 'track-record', endpoint: `${o.baseUrl}/track` },
      { name: 'web', endpoint: `${site}/agents` },
    ],
    x402Support,
    active: true,
    supportedInterfaces: [{ url: `${o.baseUrl}/a2a`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
  });
  const specialist = (key: SentinelAgentKey, name: string, description: string, tags: string[]): AgentCardInput => ({
    ...common,
    name: `Sentinel ${name}`,
    description,
    agentUri: cardUri(o.baseUrl, key),
    skills: [{ id: `sentinel.${key}`, name, description, tags: ['solana', 'rug-detection', ...tags] }],
    erc8004: erc8004(false),
  });
  return {
    gateway: {
      ...common,
      name: 'Sentinel',
      description: 'The grader of agents. Before you pay any agent in the Concordium Agent Registry, ask Sentinel should_i_pay: it answers from the agent\'s forecasts sealed on Concordium before the outcome and graded after it, from max-flow trust over payments between registered agents (seeded only by Verified by Concordium badge holders), and from seller traps in its payment history. Sentinel resolves other agents\' sealed claims independently. Its own anti-rug swarm for Solana tokens is graded agent #1: every verdict is anchored before the outcome and graded at 1h, 24h and 7d. Verdicts are paid per query over x402.',
      agentUri: cardUri(o.baseUrl, 'gateway'),
      skills: [
        { id: 'sentinel.verdict', name: 'Token verdict', description: 'Is this Solana token a rug? Full swarm verdict with evidence, agent findings, consensus and audit digest.', tags: ['solana', 'rug-detection', 'risk', 'x402'] },
        { id: 'sentinel.should_i_pay', name: 'Should I pay this agent?', description: 'For any CIS-8004 agent: pay / pay_with_bond / do_not_pay, a 0-100 score with its components, spend cap and bond, from its sealed-and-graded track record, identity-seeded paid trust and seller traps. Free.', tags: ['trust', 'reputation', 'proof-of-outcome', 'cis-8004'] },
        { id: 'sentinel.resolve', name: 'Independent resolver', description: 'Name Sentinel\'s resolver account in a sealed forecast on outcome_registry and it is resolved from the public source written into the claim (price.above/v1), with the sha256 of the data read.', tags: ['oracle', 'proof-of-outcome'] },
        { id: 'sentinel.audit', name: 'Audit lookup', description: 'Fetch a past verdict by digest or mint and its Concordium audit record.', tags: ['audit', 'eu-ai-act'] },
      ],
      erc8004: erc8004(true),
    },
    judge: specialist('judge', 'Judge', 'Weighs the seven specialist findings under the consensus rule (veto, confidence-weighted mean, debate) and writes the verdict and the audit record.', ['consensus', 'judge']),
    holders: specialist('holders', 'Holders', 'Holder concentration and whale structure, program vaults excluded.', ['holders', 'concentration']),
    snipers: specialist('snipers', 'Snipers & Bundles', 'Launch-moment buying: snipers in the first slots and same-slot coordinated bundles.', ['snipers', 'bundles', 'launch']),
    funding: specialist('funding', 'Funding Graph', 'First-funder tracing of top wallets; clusters and the creator circle, exchanges excluded.', ['funding-graph', 'clusters', 'insiders']),
    creator: specialist('creator', 'Creator', 'Creator behaviour on this token and track record across past launches; Concordium ID proof when present.', ['creator', 'history', 'identity']),
    contract: specialist('contract', 'Contract & Liquidity', 'Mint and freeze authorities, Token-2022 extensions, liquidity lock and depth.', ['authorities', 'token-2022', 'liquidity']),
    market: specialist('market', 'Market', 'Trade shape and aggregator view: liquidity, volume, drained pools, manufactured volume.', ['market', 'liquidity', 'volume']),
    flows: specialist('flows', 'Money Flow', 'Where the proceeds went: SOL out of the creator and selling insiders after the sell, followed up to three hops to exchanges, funders and hubs.', ['money-flow', 'outflows', 'exchanges']),
  };
}
