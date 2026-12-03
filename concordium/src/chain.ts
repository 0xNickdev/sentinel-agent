// Thin wrapper over the Concordium web-sdk for what Sentinel needs on-chain:
// a gRPC client, account signers from wallet export files, and sending an
// UpdateContract / DeployModule / InitContract transaction and waiting for it.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { credentials } from '@grpc/grpc-js';
import {
  AccountAddress, AccountTransactionType, CcdAmount, ContractAddress, ContractName, Energy, ModuleReference, Parameter, ReceiveName,
  TransactionExpiry, TransactionHash, DataBlob, buildAccountSigner, buildBasicAccountSigner, parseWallet, signTransaction, getTransactionRejectReason, affectedContracts,
  type AccountSigner, type AccountTransaction, type BlockItemSummaryInBlock,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { CborMemo, Token, TokenAmount, TokenId } from '@concordium/web-sdk/plt';
import type { Network } from './registry.js';

export const GRPC: Record<Network, { host: string; port: number }> = {
  testnet: { host: 'grpc.testnet.concordium.com', port: 20000 },
  mainnet: { host: 'grpc.mainnet.concordium.software', port: 20000 },
  devnet: { host: 'grpc.devnet.concordium.com', port: 20000 },
};

export function nodeClient(network: Network = 'testnet', override?: string): ConcordiumGRPCNodeClient {
  const [host, port] = override ? [override.split(':')[0]!, Number(override.split(':')[1] ?? 20000)] : [GRPC[network].host, GRPC[network].port];
  return new ConcordiumGRPCNodeClient(host, port, credentials.createSsl(), { timeout: 20_000 });
}

export interface Account { address: AccountAddress.Type; signer: AccountSigner; label: string }

/** Load an account from a wallet export file (Browser Wallet / ID app) or from an address + hex key. */
export function loadAccount(opts: { walletFile?: string; address?: string; privateKeyHex?: string; label?: string }): Account {
  if (opts.walletFile) {
    const wallet = parseWallet(readFileSync(opts.walletFile, 'utf8'));
    return { address: AccountAddress.fromBase58(wallet.value.address), signer: buildAccountSigner(wallet), label: opts.label ?? opts.walletFile };
  }
  if (opts.address && opts.privateKeyHex) return { address: AccountAddress.fromBase58(opts.address), signer: buildBasicAccountSigner(opts.privateKeyHex), label: opts.label ?? opts.address };
  throw new Error('loadAccount: need walletFile or address + privateKeyHex');
}

/** Account from env: `<PREFIX>_WALLET` (export file path) or `<PREFIX>_ADDRESS` + `<PREFIX>_KEY`. */
export function accountFromEnv(prefix: string): Account | null {
  const file = process.env[`${prefix}_WALLET`];
  const address = process.env[`${prefix}_ADDRESS`], key = process.env[`${prefix}_KEY`];
  if (file) return loadAccount({ walletFile: file, label: prefix });
  if (address && key) return loadAccount({ address, privateKeyHex: key, label: prefix });
  return null;
}

export interface TxResult { hash: string; blockHash: string; explorer: string; summary: NonNullable<BlockItemSummaryInBlock['summary']> }

export const explorerTx = (network: Network, hash: string) => `https://${network === 'mainnet' ? '' : 'testnet.'}ccdscan.io/transactions/${hash}`;
// CCDScan has no /contracts/ path (404): contracts open in its drawer, addressed by query parameters.
export const explorerContract = (network: Network, index: number, subindex = 0) => `https://${network === 'mainnet' ? '' : 'testnet.'}ccdscan.io/?dcount=1&dentity=contract&dcontractAddressIndex=${index}&dcontractAddressSubIndex=${subindex}`;

/**
 * One transaction at a time per account: the next nonce is read from the node, so two sends from the same account
 * in flight would take the same nonce and one would be refused. The resolver, the outcome ledger and the audit
 * record share the submitter account; this queue keeps them in line.
 */
const accountQueues = new Map<string, Promise<unknown>>();
export function inAccountQueue<T>(account: Account, f: () => Promise<T>): Promise<T> {
  const key = account.address.toString();
  const p = (accountQueues.get(key) ?? Promise.resolve()).then(f, f);
  const tail = p.catch(() => undefined);
  accountQueues.set(key, tail);
  void tail.then(() => { if (accountQueues.get(key) === tail) accountQueues.delete(key); });
  return p;
}

/**
 * A transaction that reached the node but whose fate is not known here (the wait timed out, the node dropped).
 * It may still finalize: whoever moved money must check `hash` with txOutcome before ever sending again.
 */
export class SubmittedTxError extends Error {
  constructor(readonly hash: string, why: string) { super(`transaction ${hash} submitted, outcome unknown: ${why}`); }
}

async function awaitFinal(client: ConcordiumGRPCNodeClient, hash: TransactionHash.Type, hex: string) {
  try { return await client.waitForTransactionFinalization(hash, 120_000); }
  catch (e) { throw new SubmittedTxError(hex, e instanceof Error ? e.message : String(e)); }
}

export type TxOutcome = 'success' | 'rejected' | 'pending' | 'absent';

/** What became of a submitted transaction: finalized (success or rejected), still pending, or unknown to the node. */
export async function txOutcome(client: ConcordiumGRPCNodeClient, hex: string): Promise<TxOutcome> {
  let st;
  try { st = await client.getBlockItemStatus(TransactionHash.fromHexString(hex)); }
  catch (e) { if (/not.?found/i.test(e instanceof Error ? e.message : String(e))) return 'absent'; throw e; }
  if (st.status !== 'finalized') return 'pending';
  const summary = st.outcome.summary;
  if (!summary) return 'pending'; // undecodable: never treat as a failure that would allow a resend
  return getTransactionRejectReason(summary) ? 'rejected' : 'success';
}

function send(client: ConcordiumGRPCNodeClient, network: Network, account: Account, type: AccountTransactionType, payload: AccountTransaction['payload'], log?: (m: string) => void): Promise<TxResult> {
  return inAccountQueue(account, () => sendNow(client, network, account, type, payload, log));
}

async function sendNow(client: ConcordiumGRPCNodeClient, network: Network, account: Account, type: AccountTransactionType, payload: AccountTransaction['payload'], log?: (m: string) => void): Promise<TxResult> {
  const { nonce } = await client.getNextAccountNonce(account.address);
  const tx: AccountTransaction = { type, header: { sender: account.address, nonce, expiry: TransactionExpiry.futureMinutes(5) }, payload };
  const signature = await signTransaction(tx, account.signer);
  const hash = await client.sendAccountTransaction(tx, signature);
  const hex = TransactionHash.toHexString(hash);
  log?.(`sent ${AccountTransactionType[type]} ${hex}, waiting for finalization`);
  const result = await awaitFinal(client, hash, hex);
  if (!result.summary) throw new SubmittedTxError(hex, 'node returned a summary this SDK cannot decode');
  const reject = getTransactionRejectReason(result.summary);
  if (reject) throw new Error(`transaction ${hex} rejected: ${JSON.stringify(reject, (_, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
  return { hash: hex, blockHash: result.blockHash.toString(), explorer: explorerTx(network, hex), summary: result.summary };
}

/** CBOR text string, the memo encoding wallets and explorers decode. Memos are capped at 256 bytes. */
export function cborText(text: string): Buffer {
  const b = Buffer.from(text, 'utf8');
  const head = b.length < 24 ? Buffer.from([0x60 + b.length]) : b.length < 256 ? Buffer.from([0x78, b.length]) : Buffer.from([0x79, b.length >> 8, b.length & 0xff]);
  const out = Buffer.concat([head, b]);
  if (out.length > 256) throw new Error(`memo too long (${out.length} bytes)`);
  return out;
}

const toArrayBuffer = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

/** Plain CCD transfer with a text memo, waited to finalization. */
export function transferCcd(client: ConcordiumGRPCNodeClient, network: Network, account: Account, to: string, microCcd: bigint, memo: string, log?: (m: string) => void) {
  return send(client, network, account, AccountTransactionType.TransferWithMemo, { toAddress: AccountAddress.fromBase58(to), amount: CcdAmount.fromMicroCcd(microCcd), memo: new DataBlob(toArrayBuffer(cborText(memo))) }, log);
}

/** Call a contract entrypoint with an already-serialised parameter. */
export function updateContract(client: ConcordiumGRPCNodeClient, network: Network, account: Account, contract: { index: number; subindex: number }, receiveName: string, parameterHex: string, energy = 30_000, log?: (m: string) => void) {
  return send(client, network, account, AccountTransactionType.Update, {
    amount: CcdAmount.zero(),
    address: ContractAddress.create(contract.index, contract.subindex),
    receiveName: ReceiveName.fromString(receiveName),
    message: Parameter.fromHexString(parameterHex),
    maxContractExecutionEnergy: Energy.create(energy),
  }, log);
}

/** A module's reference is the sha256 of the versioned module bytes. */
export const moduleRefOf = (wasmFile: string) => createHash('sha256').update(readFileSync(wasmFile)).digest('hex');

export async function deployModule(client: ConcordiumGRPCNodeClient, network: Network, account: Account, wasmFile: string, log?: (m: string) => void): Promise<{ hash: string | null; explorer: string | null; moduleRef: string; alreadyDeployed: boolean }> {
  const moduleRef = moduleRefOf(wasmFile);
  try {
    await client.getModuleSource(ModuleReference.fromHexString(moduleRef));
    log?.(`module ${moduleRef} already on chain, skipping deploy`);
    return { hash: null, explorer: null, moduleRef, alreadyDeployed: true };
  } catch { /* not deployed yet */ }
  const r = await send(client, network, account, AccountTransactionType.DeployModule, { source: new Uint8Array(readFileSync(wasmFile)) }, log);
  return { hash: r.hash, explorer: r.explorer, moduleRef, alreadyDeployed: false };
}

export async function initContract(client: ConcordiumGRPCNodeClient, network: Network, account: Account, moduleRef: string, contractName: string, param: Parameter.Type, energy = 30_000, log?: (m: string) => void): Promise<TxResult & { address: { index: number; subindex: number } }> {
  const r = await send(client, network, account, AccountTransactionType.InitContract, {
    amount: CcdAmount.zero(), moduleRef: ModuleReference.fromHexString(moduleRef), initName: ContractName.fromString(contractName), param, maxContractExecutionEnergy: Energy.create(energy),
  }, log);
  const [addr] = affectedContracts(r.summary);
  if (!addr) throw new Error(`init ${r.hash}: no contract address in summary`);
  return { ...r, address: { index: Number(addr.index), subindex: Number(addr.subindex) } };
}

/**
 * Protocol-level token (PLT) transfer with a text memo, waited to finalization. `amount` is in the token's smallest
 * unit. Validated against the chain first, so an allow-list or balance problem fails here with a readable error
 * instead of as a rejected transaction.
 */
export function transferPlt(client: ConcordiumGRPCNodeClient, network: Network, account: Account, tokenId: string, to: string, amount: bigint, memo: string, log?: (m: string) => void): Promise<TxResult> {
  return inAccountQueue(account, () => transferPltNow(client, network, account, tokenId, to, amount, memo, log));
}

async function transferPltNow(client: ConcordiumGRPCNodeClient, network: Network, account: Account, tokenId: string, to: string, amount: bigint, memo: string, log?: (m: string) => void): Promise<TxResult> {
  const token = await Token.fromId(client, TokenId.fromString(tokenId));
  const hash = await Token.transfer(token, account.address, { recipient: AccountAddress.fromBase58(to), amount: TokenAmount.create(amount, token.info.state.decimals), memo: CborMemo.fromString(memo) }, account.signer, undefined, { autoScale: false, validate: true });
  const hex = TransactionHash.toHexString(hash);
  log?.(`sent ${tokenId} transfer ${hex}, waiting for finalization`);
  const result = await awaitFinal(client, hash, hex);
  if (!result.summary) throw new SubmittedTxError(hex, 'node returned a summary this SDK cannot decode');
  const reject = getTransactionRejectReason(result.summary);
  if (reject) throw new Error(`transaction ${hex} rejected: ${JSON.stringify(reject, (_, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
  return { hash: hex, blockHash: result.blockHash.toString(), explorer: explorerTx(network, hex), summary: result.summary };
}

/**
 * Anchor up to 256 bytes on chain with a RegisterData transaction (the pattern for proving a log or a record existed
 * at a point in time without putting the record itself on chain). `dataHex` is usually a sha256.
 */
export function registerData(client: ConcordiumGRPCNodeClient, network: Network, account: Account, dataHex: string, log?: (m: string) => void): Promise<TxResult> {
  const b = Buffer.from(dataHex, 'hex');
  if (!b.length || b.length > 256) throw new Error(`registerData: 1..256 bytes, got ${b.length}`);
  return send(client, network, account, AccountTransactionType.RegisterData, { data: new DataBlob(toArrayBuffer(b)) }, log);
}
