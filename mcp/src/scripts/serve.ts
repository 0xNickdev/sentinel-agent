// The Sentinel server: Agent Cards + x402 verdicts + audit (gateway), MCP at
// /mcp, A2A at /a2a. Reads .env; every Concordium piece is optional in dev.
//   node mcp/dist/scripts/serve.js
import { serve } from '@hono/node-server';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapFromEnv } from '@sentinel/concordium';
import { sentinelApp } from '../app.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const b = bootstrapFromEnv(root);
// web-sdk 12.0.2 leaves one verification promise unawaited; a bad presentation must log, never take the server down.
process.on('unhandledRejection', e => b.log(`unhandled rejection: ${e instanceof Error ? e.message : String(e)}`));
const app = sentinelApp({ service: b.service, cardsDir: b.cardsDir, network: b.network, baseUrl: b.baseUrl, paywall: b.paywall, corsOrigins: b.corsOrigins, creatorProofs: b.creatorProofs, guarantee: b.guarantee, outcomes: b.outcomes, trust: b.trust, cover: b.cover, log: b.log });
// Hosts such as Railway assign the port through PORT.
const port = Number(process.env.SENTINEL_GATEWAY_PORT ?? process.env.PORT ?? 4020);
b.resolver?.start();
b.sampler?.start();
b.warm?.start();
b.guarantee?.start();
b.outcomes?.start();
b.cover?.start();
b.claims?.start(60_000);
// The payment graph is rebuilt from the chain every 6 h (SENTINEL_TRUST_REFRESH_H, 0 = never).
const trustEveryH = Number(process.env.SENTINEL_TRUST_REFRESH_H ?? 6);
if (b.trust && trustEveryH > 0) setInterval(() => { void b.trust!.refreshGraph(); }, trustEveryH * 3_600_000).unref();
serve({ fetch: app.fetch, port }, () => {
  b.log(`sentinel · http://localhost:${port} · public ${b.baseUrl}`);
  b.log(`  MCP  ${b.baseUrl}/mcp${b.paywall ? ` (sentinel_verdict paid: ${Number(b.paywall.priceMicroCcd) / 1e6} CCD)` : ' (free)'}`);
  b.log(`  A2A  ${b.baseUrl}/a2a · card ${b.baseUrl}/.well-known/agent-card.json`);
  b.log(`  x402 POST ${b.baseUrl}/x402/verdict · audit ${b.audit ? 'on' : 'off'}`);
  b.log(`  id   ${b.baseUrl}/id/request · /id/verify · ${b.creatorProofs ? 'on' : 'off'}`);
  b.log(`  outcomes ${b.baseUrl}/outcomes · ${b.outcomes ? 'on' : 'off'} · cover ${b.baseUrl}/cover · ${b.cover ? 'on' : 'off'}`);
  b.log(`  trust ${b.baseUrl}/trust/agents/:id · /trust/audit · /trust/leaderboard · ${b.trust ? 'on' : 'off'}`);
  b.log(`  track ${b.baseUrl}/track · resolver ${b.resolver ? `on (${b.resolver.horizons.map(h => `${h}s`).join(', ')})` : 'off'}`);
});
