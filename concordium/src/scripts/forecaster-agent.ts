// The reference third-party agent: a BTC forecaster with its own account and its own Agent Registry entry.
// It uses Sentinel only the way any agent would: it names Sentinel's resolver account in each sealed
// forecast, then reveals its probability after the outcome time. Sentinel resolves from the public candle
// named in the claim; the outcome_registry contract scores it. Its record is then readable by anyone
// through Sentinel's should_i_pay.
//
//   node dist/scripts/forecaster-agent.js --register            mint the registry entry and pin its card (once)
//   node dist/scripts/forecaster-agent.js --rounds 12 --every 10 --horizon 30 [--reveal-wait]
//
// Account: CONCORDIUM_FORECASTER_* (wallet file, or address + key), falling back to CONCORDIUM_PAYER_*.
// Resolver: CONCORDIUM_SUBMITTER_ADDRESS (Sentinel's resolver). Needs SENTINEL_BASE_URL for the card URL.
// Public facts go to cards/external/forecaster-registry.json; unrevealed salts stay in the data dir.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TransactionHash } from '@concordium/web-sdk';
import { loadEnv } from '@sentinel/agents';
import { accountFromEnv, nodeClient, updateContract } from '../chain.js';
import { priceClaim } from '../claims.js';
import { minuteVolatility, pickThreshold, probabilityAbove, recentCloses } from '../forecaster.js';
import { OutcomeRegistry, OUTCOME_REGISTRY_TESTNET } from '../outcomes.js';
import { buildAgentCard, buildRegister, buildSetAgentUri, registeredTokenId, sha256Hex, tokenAddress, type AgentCardInput } from '../registry.js';

loadEnv();
const args = process.argv.slice(2);
const argOf = (k: string, d: number) => { const i = args.indexOf(k); return i >= 0 ? Number(args[i + 1]) : d; };
const log = (m: string) => console.error(`${new Date().toISOString().slice(11, 19)} ${m}`);
const network = 'testnet' as const;
const PRODUCT = 'BTC-USD';

const here = dirname(fileURLToPath(import.meta.url));
const extDir = join(here, '..', '..', 'cards', 'external');
const regFile = join(extDir, 'forecaster-registry.json');
const dataDir = process.env.SENTINEL_DATA_DIR ?? join(here, '..', '..', 'data');
const stateFile = join(dataDir, 'forecaster-state.json');

const account = accountFromEnv('CONCORDIUM_FORECASTER') ?? accountFromEnv('CONCORDIUM_PAYER');
if (!account) { console.error('set CONCORDIUM_FORECASTER_ADDRESS/_KEY (or CONCORDIUM_PAYER_*)'); process.exit(1); }
const resolver = process.env.CONCORDIUM_SUBMITTER_ADDRESS ?? '';
if (!resolver) { console.error('CONCORDIUM_SUBMITTER_ADDRESS (Sentinel resolver) is required'); process.exit(1); }
const client = nodeClient(network, process.env.CONCORDIUM_NODE);
const me = account.address.toString();

interface Pending { seq: number; probability: number; salt: string; resolvesAt: number; claim: string; commitTx: string }
interface State { pending: Pending[]; revealed: Array<Pending & { revealTx: string }> }
const loadState = (): State => (existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) as State : { pending: [], revealed: [] });
const saveState = (s: State) => { mkdirSync(dataDir, { recursive: true }); writeFileSync(stateFile, JSON.stringify(s, null, 1)); };

async function register() {
  const baseUrl = process.env.SENTINEL_BASE_URL;
  if (!baseUrl) throw new Error('SENTINEL_BASE_URL is required to host the card');
  if (existsSync(regFile)) { log(`already registered: ${readFileSync(regFile, 'utf8')}`); return; }
  const input: AgentCardInput = {
    name: 'Reference Forecaster (BTC)',
    description: 'A deliberately simple third-party agent: forecasts whether BTC-USD closes above a threshold in 30 minutes, from a driftless random walk at realised volatility. Every forecast is sealed in Concordium\'s outcome_registry before the outcome, resolved by Sentinel from the public candle named in the claim, and scored on chain. It exists to show any agent can earn a graded record.',
    agentUri: `${baseUrl}/agents/external/forecaster/agent-card.json`,
    ownerAccount: me,
    skills: [{ id: 'forecast.btc-above', name: 'BTC above threshold', description: 'P(BTC-USD 1-minute close above a threshold at a stated time), sealed on Concordium before the outcome.', tags: ['forecast', 'btc', 'proof-of-outcome'] }],
    provider: { organization: 'Sentinel reference agents', url: 'https://sentinelagent.pro' },
    documentationUrl: 'https://sentinelagent.pro/docs',
  };
  const pre = await buildAgentCard(network, input);
  const reg = await buildRegister(network, me, input.agentUri, pre.metadata_hash_hex);
  const sent = await updateContract(client, network, account!, reg.contract_address, reg.receive_name, reg.parameter_hex, reg.suggested_energy ?? 30_000, log);
  let tokenId = registeredTokenId(sent.summary);
  if (tokenId == null) tokenId = registeredTokenId(await client.getBlockItemStatus(TransactionHash.fromHexString(sent.hash)));
  if (tokenId == null) throw new Error(`could not read token id from ${sent.explorer}`);
  log(`registered token ${tokenId} · ${sent.explorer}`);
  const final = await buildAgentCard(network, { ...input, tokenId });
  mkdirSync(extDir, { recursive: true });
  writeFileSync(join(extDir, 'forecaster.json'), final.agent_card_json);
  if (sha256Hex(readFileSync(join(extDir, 'forecaster.json'))) !== final.metadata_hash_hex) throw new Error('written card does not hash to the pinned hash');
  const set = await buildSetAgentUri(network, me, tokenId, input.agentUri, final.metadata_hash_hex);
  const r2 = await updateContract(client, network, account!, set.contract_address, set.receive_name, set.parameter_hex, set.suggested_energy ?? 30_000, log);
  const addr = await tokenAddress(network, tokenId);
  const info = { network, tokenId, tokenAddress: addr.token_address, owner: me, agentUri: input.agentUri, metadataHash: final.metadata_hash_hex, registerTx: sent.hash, setUriTx: r2.hash, resolver };
  writeFileSync(regFile, JSON.stringify(info, null, 2) + '\n');
  log(`card pinned · ${r2.explorer} · deploy the API so ${input.agentUri} serves cards/external/forecaster.json`);
}

/** Reveal every forecast whose outcome time has passed: the probability was hidden from everyone, resolver included, until now. */
async function revealDue(reg: OutcomeRegistry) {
  const state = loadState();
  const now = Math.floor(Date.now() / 1000);
  // Reveal everything whose outcome time has passed: the probability was hidden from everyone, resolver included, until now.
  for (const p of state.pending.filter(x => x.resolvesAt + 60 < now)) {
    try {
      const { txHash } = await reg.reveal({ seq: p.seq, probability: p.probability, salt: p.salt });
      state.revealed.push({ ...p, revealTx: txHash });
      state.pending = state.pending.filter(x => x.seq !== p.seq);
      saveState(state);
      log(`revealed #${p.seq} p=${p.probability} · ${txHash.slice(0, 10)}…`);
    } catch (e) { log(`reveal #${p.seq} failed: ${e instanceof Error ? e.message : e}`); }
  }
}

async function commitOne(reg: OutcomeRegistry, tokenId: number, n: number, horizonMin: number) {
  const state = loadState();
  const now = Math.floor(Date.now() / 1000);
  const { closes } = await recentCloses(PRODUCT, 60);
  const price = closes[closes.length - 1]!;
  const sigma = minuteVolatility(closes) ?? 0.0008;
  const threshold = pickThreshold(price, n);
  const at = now + horizonMin * 60;
  const probability = probabilityAbove(price, threshold, sigma, horizonMin);
  const claim = priceClaim({ source: 'coinbase', product: PRODUCT, threshold, at });
  const r = await reg.commitForecast({ agentId: tokenId, claim, probability, resolvesAt: at, sealed: true, resolver, revealWindow: 6 * 3600 });
  state.pending.push({ seq: r.seq, probability, salt: r.salt, resolvesAt: at, claim, commitTx: r.txHash });
  saveState(state);
  log(`sealed #${r.seq}: ${claim} (price ${price}, σ/min ${sigma.toFixed(5)}) · ${r.txHash.slice(0, 10)}…`);
}

if (args.includes('--register')) await register();
else {
  if (!existsSync(regFile)) { console.error('not registered yet: run with --register first'); process.exit(1); }
  const { tokenId } = JSON.parse(readFileSync(regFile, 'utf8')) as { tokenId: number };
  const reg = new OutcomeRegistry({ client, account, network, contract: OUTCOME_REGISTRY_TESTNET, log });
  const rounds = argOf('--rounds', 1), everyMin = argOf('--every', 10), horizon = argOf('--horizon', 30);
  for (let n = 0; n < rounds; n++) {
    try { await revealDue(reg); await commitOne(reg, tokenId, n + loadState().revealed.length + loadState().pending.length, horizon); }
    catch (e) { log(`round failed: ${e instanceof Error ? e.message : e}`); }
    if (n < rounds - 1) await new Promise(r => setTimeout(r, everyMin * 60_000));
  }
  // --reveal-wait: stay until every forecast made here can be revealed, then reveal it.
  if (args.includes('--reveal-wait')) {
    for (let p = loadState().pending; p.length; p = loadState().pending) {
      const wait = Math.max(0, Math.min(...p.map(x => x.resolvesAt + 61)) - Math.floor(Date.now() / 1000));
      log(`waiting ${wait}s to reveal ${p.length} forecast(s)…`);
      await new Promise(r => setTimeout(r, wait * 1000 + 1000));
      await revealDue(reg);
    }
  } else await revealDue(reg);
}
process.exit(0);
