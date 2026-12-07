// Wire the Concordium side from .env: network, accounts, facilitator,
// paywall, audit client, verdict service, demo snapshots. Everything is
// optional so the server comes up in dev with nothing configured and gains
// pieces as keys and deployments appear.
import { GuaranteeBook } from './guarantee.js';
import { CoverBook } from './cover.js';
import { OutcomeClient, OutcomeLedger } from './outcomes.js';
import { sealedVerdictForecasts, TrustService } from './trust-service.js';
import { ClaimResolver } from './claims.js';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { loadEnv } from '@sentinel/agents';
import { HORIZONS, LaunchFeed, OUTCOME_RULE, type TokenSnapshot } from '@sentinel/engine';
import { AuditClient } from './audit.js';
import { Resolver } from './track.js';
import { LaunchSampler } from './sampler.js';
import { WarmKeeper } from './warm.js';
import { accountFromEnv, nodeClient } from './chain.js';
import type { Network } from './registry.js';
import { VerdictService } from './service.js';
import { CreatorProofs } from './idproof.js';
import { facilitatorApp, parsePltPrice, type PaywallOptions } from './x402.js';

export interface Bootstrap {
  network: Network;
  baseUrl: string;
  cardsDir: string;
  dataDir: string;
  service: VerdictService;
  paywall: PaywallOptions | null;
  facilitatorUrl: string | null;
  audit: boolean;
  /** browser origins allowed to call the API directly (SENTINEL_CORS_ORIGINS, comma-separated); dev defaults to localhost sites */
  corsOrigins: string[];
  /** grades sealed verdicts against outcomes at fixed horizons; null when SENTINEL_RESOLVER=0 */
  resolver: Resolver | null;
  /** judges random live launches on a clock to feed the track; null unless SENTINEL_SAMPLER_EVERY_MIN is set */
  sampler: LaunchSampler | null;
  /** keeps the site's example tokens judged; null unless SENTINEL_WARM_MINTS is set */
  warm: WarmKeeper | null;
  /** Concordium ID proofs bound to creator wallets; null without a verifier account (the sponsor pays the anchors) */
  creatorProofs: CreatorProofs | null;
  /** the verdict guarantee: refunds a paid SAFE that rugs; null without a paywall */
  guarantee: GuaranteeBook | null;
  /** resolves price claims that name Sentinel's resolver account; null without the submitter key */
  claims: ClaimResolver | null;
  /** should_i_pay: registry, sealed track records and the identity-seeded payment graph; null on devnet */
  trust: TrustService | null;
  /** Proof-of-Outcome: Sentinel's forecasts on the outcome_registry contract; null until it is deployed (cards/outcome-contract.json) */
  outcomes: OutcomeLedger | null;
  /** rug cover priced by the sealed probability; null without a paywall */
  cover: CoverBook | null;
  log: (m: string) => void;
}

export function bootstrapFromEnv(root: string, log: (m: string) => void = m => console.error(`${new Date().toISOString().slice(11, 19)} ${m}`)): Bootstrap {
  loadEnv();
  const network = (process.env.CONCORDIUM_NETWORK ?? 'testnet') as Network;
  const cardsDir = process.env.SENTINEL_CARDS_DIR ?? join(root, 'concordium', 'cards');
  const dataDir = process.env.SENTINEL_DATA_DIR ?? join(root, 'concordium', 'data');
  const baseUrl = process.env.SENTINEL_BASE_URL ?? `http://localhost:${process.env.SENTINEL_GATEWAY_PORT ?? 4020}`;

  // x402: facilitator in-process when we hold the sponsor key, external when a URL is given, off otherwise.
  const sponsor = accountFromEnv('CONCORDIUM_SPONSOR');
  let facilitatorUrl = process.env.X402_FACILITATOR_URL || null;
  if (sponsor && !facilitatorUrl) {
    const port = Number(process.env.X402_FACILITATOR_PORT ?? 4021);
    // Loopback only: /verify and /settle have no auth and must never be reachable from outside the container.
    serve({ fetch: facilitatorApp({ network, sponsor }).fetch, port, hostname: '127.0.0.1' });
    facilitatorUrl = `http://127.0.0.1:${port}`;
    log(`facilitator · ${facilitatorUrl} · sponsor ${sponsor.address.toString()}`);
  }
  const payTo = process.env.CONCORDIUM_PAY_TO || accountFromEnv('CONCORDIUM_OWNER')?.address.toString() || null;
  // The guarantee pool also takes the PLT price, so it can refund in the token that was paid (an allow-listed PLT
  // needs both ends on the list; the owner key never leaves the owner's machine, so the owner cannot be that end).
  const pool = accountFromEnv('CONCORDIUM_GUARANTEE') ?? sponsor;
  const pltPrice = parsePltPrice(process.env.X402_PRICE_PLT);
  if (process.env.X402_PRICE_PLT && !pltPrice) log(`paywall · X402_PRICE_PLT is not <tokenId>:<amount>, ignored`);
  if (pltPrice && !pool) log('paywall · X402_PRICE_PLT needs CONCORDIUM_GUARANTEE or CONCORDIUM_SPONSOR to receive it, ignored');
  const paywall: PaywallOptions | null = facilitatorUrl && payTo
    ? { network, payTo, facilitatorUrl, priceMicroCcd: process.env.X402_PRICE_MICROCCD ?? '1000000', routes: ['POST /x402/verdict'],
        plt: pltPrice && pool ? { ...pltPrice, payTo: pool.address.toString() } : null }
    : null;
  if (!paywall) log('paywall · off (set CONCORDIUM_SPONSOR_WALLET or X402_FACILITATOR_URL, plus CONCORDIUM_PAY_TO or CONCORDIUM_OWNER_WALLET)');
  else if (paywall.plt) log(`paywall · also priced in ${paywall.plt.asset}: ${paywall.plt.amount} (smallest unit) to ${paywall.plt.payTo}`);

  // Audit: needs the deployed contract address and the submitter key.
  const auditFile = join(cardsDir, 'audit-contract.json');
  const submitter = accountFromEnv('CONCORDIUM_SUBMITTER') ?? accountFromEnv('CONCORDIUM_OWNER');
  const registryFile = join(cardsDir, 'registry.json');
  const registryCards = existsSync(registryFile) ? JSON.parse(readFileSync(registryFile, 'utf8')) as Record<string, { tokenId: number }> : {};
  const agentIds = Object.values(registryCards).map(r => r.tokenId);
  const agents = Object.fromEntries(Object.entries(registryCards).map(([name, r]) => [name, r.tokenId]));
  const audit = existsSync(auditFile) && submitter
    ? { client: new AuditClient({ client: nodeClient(network, process.env.CONCORDIUM_NODE), network, contract: (JSON.parse(readFileSync(auditFile, 'utf8')) as { contract: { index: number; subindex: number } }).contract, log }), submitter, agentIds, agents, network }
    : null;
  if (!audit) log('audit · off (deploy the contract: node concordium/dist/scripts/deploy-audit.js)');

  // Launch feed: pump.fun creates over Shyft Yellowstone gRPC; optional, and a failing feed only logs.
  let launchFeed: LaunchFeed | null = null;
  if (process.env.SHYFT_GRPC_URL && process.env.SHYFT_GRPC_TOKEN) {
    try { launchFeed = new LaunchFeed({ url: process.env.SHYFT_GRPC_URL, token: process.env.SHYFT_GRPC_TOKEN, log }); } catch (e) { log(`launch · feed disabled: ${e instanceof Error ? e.message : String(e)}`); }
  } else log('launch · off (set SHYFT_GRPC_URL and SHYFT_GRPC_TOKEN for the live launch feed)');

  // Verified creators: the sponsor pays the two RegisterData anchors, so the creator never needs CCD.
  const verifier = accountFromEnv('CONCORDIUM_VERIFIER') ?? sponsor;
  const creatorProofs = verifier && process.env.SENTINEL_IDPROOF !== '0'
    ? new CreatorProofs({ grpc: nodeClient(network, process.env.CONCORDIUM_NODE), network, verifier, resourceId: process.env.SENTINEL_SITE_URL ?? 'https://sentinelagent.pro', dataDir, log })
    : null;
  log(creatorProofs ? `idproof · on · verifier ${verifier!.address.toString()}` : 'idproof · off (needs CONCORDIUM_SPONSOR_* or CONCORDIUM_VERIFIER_*)');

  const service = new VerdictService({ rpcUrl: process.env.SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com', fallbackRpcUrl: process.env.SOLANA_RPC_URL_FALLBACK || process.env.SOLANA_RPC_URL_SHYFT || null, audit, dataDir, launchFeed, creatorProofs, log, ...(process.env.SENTINEL_FREE_RUNS_PER_HOUR ? { freeRunsPerHour: Math.max(0, Number(process.env.SENTINEL_FREE_RUNS_PER_HOUR) || 0) } : {}), ...(process.env.SENTINEL_FREE_CACHE_HOURS ? { freeCacheS: Math.max(0, Number(process.env.SENTINEL_FREE_CACHE_HOURS) || 0) * 3600 } : {}) });

  // Demo snapshots: pre-warmed TokenSnapshot JSON files so the demo never waits on RPC.
  const seedDir = process.env.SENTINEL_SEED_SNAPSHOTS;
  if (seedDir && existsSync(seedDir)) {
    for (const f of readdirSync(seedDir).filter(f => f.endsWith('.json'))) {
      try { const s = JSON.parse(readFileSync(join(seedDir, f), 'utf8')) as TokenSnapshot; if (s.mint && s.holders) { service.seed(s); log(`seed · ${s.mint} from ${f}`); } } catch { /* not a snapshot */ }
    }
  }
  // Resolver: the track. Off only when asked; without the audit contract it still grades locally.
  const resolver = process.env.SENTINEL_RESOLVER === '0' ? null : new Resolver({
    service, audit, log,
    ...(process.env.SENTINEL_RESOLVE_EVERY_S ? { intervalMs: Number(process.env.SENTINEL_RESOLVE_EVERY_S) * 1000 } : {}),
    ...(process.env.SENTINEL_RESOLVE_HORIZONS ? { horizons: process.env.SENTINEL_RESOLVE_HORIZONS.split(',').map(Number).filter(n => n > 0) } : {}),
  });
  if (!resolver) log('resolve · off (SENTINEL_RESOLVER=0)');
  // Sampler: unbiased calls for the track. Costs model tokens per run, so it is opt-in with a daily cap.
  const everyMin = Number(process.env.SENTINEL_SAMPLER_EVERY_MIN ?? 0);
  const sampler = everyMin > 0 && launchFeed
    ? new LaunchSampler({ service, everyMin, perDay: Number(process.env.SENTINEL_SAMPLER_PER_DAY ?? 48), log })
    : null;
  log(sampler ? `sample · on: one launch every ${everyMin} min, at most ${process.env.SENTINEL_SAMPLER_PER_DAY ?? 48}/day` : 'sample · off (set SENTINEL_SAMPLER_EVERY_MIN to judge live launches for the track)');
  // Warm list: the example tokens on the site, re-judged once a cache period so a visitor never waits on them.
  const warmMints = (process.env.SENTINEL_WARM_MINTS ?? '').split(',').map(m => m.trim()).filter(Boolean);
  const cacheS = (Number(process.env.SENTINEL_FREE_CACHE_HOURS) || 24) * 3600;
  const warm = warmMints.length ? new WarmKeeper({ service, mints: warmMints, refreshS: Math.max(3600, cacheS - 3600), log }) : null;
  log(warm ? `warm · on: ${warmMints.length} example token(s), one run each per ${cacheS / 3600} h` : 'warm · off (set SENTINEL_WARM_MINTS to keep the example tokens judged)');
  // Guarantee: refunds come from the pool above (CONCORDIUM_GUARANTEE or the sponsor), only for payments this server settled.
  const guarantee = paywall
    ? new GuaranteeBook({ network, pool, client: pool ? nodeClient(network, process.env.CONCORDIUM_NODE) : null, lookup: digest => service.lookup({ digest }), dataDir, log,
        ...(process.env.SENTINEL_GUARANTEE_HORIZON_S ? { terms: { horizon: Number(process.env.SENTINEL_GUARANTEE_HORIZON_S) } } : {}) })
    : null;
  if (guarantee && resolver && !resolver.horizons.includes(guarantee.terms.horizon)) log(`guarantee · horizon ${guarantee.terms.horizon}s is not graded by the resolver; claims will never close`);
  log(guarantee ? `guarantee · on: ${guarantee.terms.bands.join('/')} rugged by +${guarantee.terms.horizon}s is refunded from ${pool ? pool.address.toString() : 'nobody (read-only)'}` : 'guarantee · off (needs the paywall)');
  // Proof-of-Outcome: the submitter commits as an operator the agents' owner authorised on the contract (setOperator).
  const outcomeFile = join(cardsDir, 'outcome-contract.json');
  const outcomes = existsSync(outcomeFile) && submitter && process.env.SENTINEL_OUTCOMES !== '0'
    ? new OutcomeLedger({
        chain: new OutcomeClient({ client: nodeClient(network, process.env.CONCORDIUM_NODE), network, contract: (JSON.parse(readFileSync(outcomeFile, 'utf8')) as { contract: { index: number; subindex: number } }).contract, log }),
        operator: submitter, agents, network, dataDir, log, lookup: digest => service.lookup({ digest }),
        // The gateway's own forecast is the free tier: engine rules, no models. Sealed until the outcome is in.
        quickProbability: async mint => (await service.quick(mint)).riskScore / 100,
      })
    : null;
  if (outcomes) service.onVerdictStored(v => { void outcomes.onVerdict(v); });
  log(outcomes ? `outcomes · on: forecasts committed by ${submitter!.address.toString()} for ${Object.keys(agents).length} agents` : 'outcomes · off (deploy: node concordium/dist/scripts/deploy-outcomes.js)');
  // Trust: read-only, so it needs no keys. Sentinel's own verdicts count as sealed forecasts (anchored in the audit
  // contract before the outcome), graded at 24 h under the current outcome rule.
  const outcomeContract = existsSync(outcomeFile) ? (JSON.parse(readFileSync(outcomeFile, 'utf8')) as { contract: { index: number; subindex: number } }).contract : null;
  const judgeId = agents.judge;
  const trust = network === 'devnet' || process.env.SENTINEL_TRUST === '0' ? null : new TrustService({
    network, cardsDir, stateDir: dataDir, log,
    outcomes: outcomeContract ? new OutcomeClient({ client: nodeClient(network, process.env.CONCORDIUM_NODE), network, contract: outcomeContract, log }) : null,
    outcomeContractLabel: outcomeContract ? `outcome_registry <${outcomeContract.index},${outcomeContract.subindex}>` : 'outcome_registry',
    ...(typeof judgeId === 'number' ? { extraForecasts: () => sealedVerdictForecasts(service.all(), judgeId, HORIZONS.d1, OUTCOME_RULE), extraSourceLabel: 'Sentinel verdicts anchored in sentinel_audit before the outcome' } : {}),
  });
  // Independent resolver for other agents' forecasts that name the submitter account as resolver.
  const claims = outcomeContract && submitter && process.env.SENTINEL_CLAIMS !== '0'
    ? new ClaimResolver({ chain: new OutcomeClient({ client: nodeClient(network, process.env.CONCORDIUM_NODE), network, contract: outcomeContract, log }), account: submitter, log })
    : null;
  log(claims ? `claims · on: resolving price claims addressed to ${submitter!.address.toString()}` : 'claims · off');
  log(trust ? `trust · on: ${JSON.stringify(trust.graphInfo() ?? 'no payment graph yet (node concordium/dist/scripts/payment-graph.js)')}` : 'trust · off');
  // Cover: premiums are paid to the pool, which also pays the claims and anchors each policy.
  const cover = paywall
    ? new CoverBook({ network, pool, client: pool ? nodeClient(network, process.env.CONCORDIUM_NODE) : null, lookup: digest => service.lookup({ digest }), dataDir, log })
    : null;
  log(cover ? `cover · on: premiums to ${pool ? pool.address.toString() : 'nobody (read-only)'}` : 'cover · off (needs the paywall)');
  const corsOrigins = (process.env.SENTINEL_CORS_ORIGINS ?? 'http://localhost:3000,http://localhost:3100').split(',').map(s => s.trim()).filter(Boolean);
  return { network, baseUrl, cardsDir, dataDir, service, paywall, facilitatorUrl, audit: Boolean(audit), corsOrigins, resolver, sampler, warm, creatorProofs, guarantee, outcomes, trust, claims, cover, log };
}
