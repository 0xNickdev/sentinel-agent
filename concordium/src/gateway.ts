// The Sentinel gateway: serves the Agent Cards byte-exact (what the registry
// hash pins), sells verdicts over x402, and appends every verdict to the audit
// contract through the shared VerdictService. MCP and A2A mount on the same
// app from `mcp/`.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { ATTEST_ALG, type SwarmEvent } from '@sentinel/agents';
import { SENTINEL_AGENT_KEYS, type SentinelAgentKey } from './agents-manifest.js';
import { FreeBudgetError, type VerdictService } from './service.js';
import { trackReport } from './track.js';
import { paywall, type PaywallOptions } from './x402.js';

export interface GatewayOptions {
  /** directory with the hosted cards: <dir>/gateway.json, <dir>/<key>.json */
  cardsDir: string;
  service: VerdictService;
  paywall?: PaywallOptions | null;
  /** expose GET /stream/verdict (SSE of swarm events, unpaid) for the showcase site; default true */
  publicStream?: boolean;
  log?: (m: string) => void;
}

export const cardPath = (key: SentinelAgentKey) => (key === 'gateway' ? '/.well-known/agent-card.json' : `/agents/${key}/agent-card.json`);

/** What a client is told when a call fails: our own messages pass, anything from a dependency (which may quote a URL with a key) does not. */
export function publicError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (e instanceof FreeBudgetError || /^not a Solana mint/.test(m)) return m;
  return /https?:\/\/|api[-_]?key|token=/i.test(m) ? 'upstream error' : m.slice(0, 200);
}

const clampLimit = (q: string | undefined, d: number) => Math.max(1, Math.min(100, Math.floor(Number(q ?? d)) || d));

export function gatewayApp(o: GatewayOptions): Hono {
  const app = new Hono();

  // Cards are served from disk, byte for byte: the registry compares sha256 of this body.
  for (const key of SENTINEL_AGENT_KEYS) {
    app.get(cardPath(key), c => {
      const file = join(o.cardsDir, `${key}.json`);
      if (!existsSync(file)) return c.text('card not built yet', 404);
      return c.body(readFileSync(file), 200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' });
    });
  }
  // Cards of other agents this server hosts (e.g. the reference forecaster), cards/external/<name>.json, same byte-for-byte rule.
  app.get('/agents/external/:name/agent-card.json', c => {
    const name = c.req.param('name');
    if (!/^[a-z0-9-]{1,40}$/.test(name)) return c.text('bad name', 400);
    const file = join(o.cardsDir, 'external', `${name}.json`);
    if (!existsSync(file)) return c.text('no such card', 404);
    return c.body(readFileSync(file), 200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' });
  });
  app.get('/healthz', c => c.json({ ok: true, paywall: Boolean(o.paywall) }));
  // Public keys: verify any Sentinel verdict offline (ML-DSA-65 over digest ‖ mint ‖ verdict ‖ score ‖ at).
  app.get('/.well-known/sentinel-keys.json', c => c.json({ attestation: { alg: ATTEST_ALG, publicKey: o.service.keys.publicKeyHex, ephemeral: o.service.keys.ephemeral, context: 'sentinel.verdict/1' } }));

  if (o.publicStream !== false) {
    // Live swarm for the site: one SSE stream per request, events as they happen, verdict last.
    app.get('/stream/verdict', c => {
      // Unpaid: served from the 5-minute cache or the free budget; `fresh` is a paid-door option and ignored here.
      const mint = c.req.query('mint') ?? '';
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start: async controller => {
          const send = (ev: SwarmEvent | { type: 'error'; error: string }) => controller.enqueue(encoder.encode(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`));
          try {
            await o.service.freeVerdict(mint, ev => { if (ev.type !== 'verdict') send(ev); }).then(v => send({ type: 'verdict', verdict: v }));
          } catch (e) {
            send({ type: 'error', error: publicError(e) });
          } finally {
            controller.close();
          }
        },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' } });
    });
  }
  // Live launches (pump.fun creates off Geyser): JSON snapshot and an SSE stream for the site.
  app.get('/launches', c => c.json({ enabled: o.service.launchFeedEnabled, launches: o.service.launches(clampLimit(c.req.query('limit'), 50)) }));
  if (o.publicStream !== false) {
    app.get('/stream/launches', c => {
      if (!o.service.launchFeedEnabled) return c.json({ enabled: false }, 404);
      const encoder = new TextEncoder();
      let off: (() => void) | null = null, ping: NodeJS.Timeout | null = null;
      const stream = new ReadableStream({
        start: controller => {
          const send = (event: string, data: unknown) => { try { controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { off?.(); } };
          for (const ev of o.service.launches(8).reverse()) send('launch', ev);
          off = o.service.onLaunch(ev => send('launch', ev));
          ping = setInterval(() => send('ping', { at: Date.now() }), 15_000);
        },
        cancel: () => { off?.(); if (ping) clearInterval(ping); },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' } });
    });
  }
  app.get('/verdicts', c => c.json(o.service.recent(clampLimit(c.req.query('limit'), 20)).map(summary)));
  // The track: every sealed verdict scored against what happened (Brier, log score, reliability, per specialist).
  app.get('/track', c => c.json(trackReport(o.service.all())));
  app.get('/verdicts/:digest', c => { const v = o.service.lookup({ digest: c.req.param('digest') }); return v ? c.json(v) : c.json({ error: 'unknown digest' }, 404); });

  if (o.paywall) app.use(paywall(o.paywall));

  app.post('/x402/verdict', async c => {
    // The swarm always reads the chain itself: a caller-supplied snapshot would let anyone get a signed,
    // anchored verdict on data they made up.
    const body = (await c.req.json().catch(() => ({}))) as { mint?: string; fresh?: boolean };
    const mint = typeof body.mint === 'string' ? body.mint : '';
    if (!mint) return c.json({ error: 'mint required' }, 400);
    try {
      const v = await o.service.verdict(mint, undefined, body.fresh ? { fresh: true } : {});
      return c.json(v);
    } catch (e) {
      return c.json({ error: publicError(e) }, 400);
    }
  });

  return app;
}

export const summary = (v: { mint: string; verdict: string; riskScore: number; confidence: number; at: number; attestation: { digest: string; concordiumTx: string | null }; stored?: { at: number }; probability?: { rug: number } }) =>
  ({ mint: v.mint, verdict: v.verdict, riskScore: v.riskScore, confidence: v.confidence, at: v.at, digest: v.attestation.digest, concordiumTx: v.attestation.concordiumTx, storedAt: v.stored?.at ?? null,
    // the forecast the track scores: the sealed P(rugged at 24 h); absent on verdicts sealed before calibration
    probability: v.probability?.rug ?? null,
    outcomes: (v as { outcomes?: Array<{ horizon: number; rugged: boolean; void?: boolean }> }).outcomes?.map(o => ({ horizon: o.horizon, rugged: o.rugged, ...(o.void ? { void: true } : {}) })) ?? [] });
