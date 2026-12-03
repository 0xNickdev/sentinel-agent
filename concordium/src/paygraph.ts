// The payment graph between registered agents, read from Concordium's public wallet-proxy.
// Nodes: accounts that own or receive for an agent in the CIS-8004 registry. Edges: CCD transfers
// between two such accounts (x402 settlements arrive as sponsored transfers and are flagged).
// Limitation, stated rather than hidden: the wallet-proxy history does not list PLT (CIS-7) token
// transfers, so stablecoin settlements are not in this graph yet.
import type { Network } from './registry.js';
import { pool, type RegistryAgent } from './registry-audit.js';
import type { Payment } from './trust.js';

export const WALLET_PROXY: Record<Exclude<Network, 'devnet'>, string> = {
  testnet: 'https://wallet-proxy.testnet.concordium.com',
  mainnet: 'https://wallet-proxy.mainnet.concordium.software',
};

interface ProxyTx {
  id: number;
  blockTime: number;
  transactionHash: string;
  sponsor?: { sponsor: string };
  details: { type: string; outcome: string; transferSource?: string; transferDestination?: string; transferAmount?: string };
}

/** Successful CCD transfers in one account's history (both directions), µCCD as amount. */
export function parseTransfers(txs: ProxyTx[]): Payment[] {
  const out: Payment[] = [];
  for (const t of txs) {
    const d = t.details;
    if (d.outcome !== 'success' || !(d.type === 'transfer' || d.type === 'transferWithMemo')) continue;
    if (!d.transferSource || !d.transferDestination || !d.transferAmount) continue;
    out.push({ from: d.transferSource, to: d.transferDestination, amount: Number(d.transferAmount), unit: 'microCCD', sponsored: !!t.sponsor, tx: t.transactionHash, at: Math.floor(t.blockTime) });
  }
  return out;
}

/**
 * An account's CCD transfers, newest first, up to `maxPages` × 1000 transactions. When the history is longer,
 * `onTruncated` is called: the oldest transfers are then missing and the graph says so (`truncated`).
 */
export async function accountTransfers(network: Exclude<Network, 'devnet'>, account: string, opts: { fetch?: typeof fetch; maxPages?: number; onTruncated?: () => void } = {}): Promise<Payment[]> {
  const f = opts.fetch ?? fetch;
  const out: Payment[] = [];
  let from: number | undefined;
  const maxPages = opts.maxPages ?? 20;
  for (let page = 0; ; page++) {
    if (page >= maxPages) { opts.onTruncated?.(); break; }
    const url = `${WALLET_PROXY[network]}/v1/accTransactions/${account}?limit=1000&order=descending${from != null ? `&from=${from}` : ''}`;
    let res = await f(url, { signal: AbortSignal.timeout(20_000) });
    for (let retry = 1; (res.status >= 500 || res.status === 429) && retry <= 3; retry++) { await new Promise(r => setTimeout(r, 1_000 * retry)); res = await f(url, { signal: AbortSignal.timeout(20_000) }); }
    if (!res.ok) throw new Error(`wallet-proxy ${account.slice(0, 8)}…: HTTP ${res.status}`);
    const body = await res.json() as { count: number; limit: number; transactions: ProxyTx[] };
    out.push(...parseTransfers(body.transactions));
    if (body.transactions.length < body.limit) break;
    from = body.transactions[body.transactions.length - 1]!.id;
  }
  return out;
}

export interface PaymentGraph {
  network: Network;
  at: string;
  accounts: number;
  /** account → token ids it owns or receives for */
  agentsByAccount: Record<string, number[]>;
  payments: Payment[];
  /** accounts whose history could not be read; a run with many failures is not a picture of the chain */
  failed?: number;
  /** accounts with more history than was read: their oldest transfers are not in the graph */
  truncated?: number;
}

/** Accounts tied to registry agents: the owner, and the payment wallet when one is set. */
export function agentAccounts(agents: RegistryAgent[]): Map<string, number[]> {
  const m = new Map<string, number[]>();
  const add = (a: string | null, id: number) => { if (!a) return; const l = m.get(a) ?? m.set(a, []).get(a)!; if (!l.includes(id)) l.push(id); };
  for (const a of agents) if (a.status === 'Active') { add(a.owner_account, a.token_id); add(a.agent_wallet, a.token_id); }
  return m;
}

/** Build the graph: every transfer whose two ends are both agent accounts, deduplicated by tx hash. */
export async function collectPaymentGraph(network: Exclude<Network, 'devnet'>, agents: RegistryAgent[], opts: { fetch?: typeof fetch; log?: (m: string) => void; concurrency?: number } = {}): Promise<PaymentGraph> {
  const accounts = agentAccounts(agents);
  const seen = new Map<string, Payment>();
  let done = 0, failed = 0, truncated = 0;
  await pool([...accounts.keys()], opts.concurrency ?? 8, async acc => {
    try { for (const p of await accountTransfers(network, acc, { ...(opts.fetch ? { fetch: opts.fetch } : {}), onTruncated: () => { truncated++; opts.log?.(`  ${acc.slice(0, 8)}…: history longer than read, oldest transfers left out`); } })) if (accounts.has(p.from) && accounts.has(p.to)) seen.set(p.tx, p); }
    catch (e) { failed++; opts.log?.(`  ${e instanceof Error ? e.message : e}`); }
    if (++done % 100 === 0) opts.log?.(`  histories ${done}/${accounts.size}`);
  });
  return { network, at: new Date().toISOString(), accounts: accounts.size, agentsByAccount: Object.fromEntries(accounts), payments: [...seen.values()].sort((a, b) => a.at - b.at), failed, truncated };
}
