// Money leaves the pool at most once. A transfer is recorded as `sending` before it is submitted, and a
// transfer whose finalization was not seen is recorded as `unconfirmed` with its hash. Neither is ever sent
// again blindly: an unconfirmed one is looked up on chain until it finalizes (done), is rejected (safe to
// resend) or has been unknown to the node well past its 5-minute expiry (safe to resend). A `sending` record
// found at boot means the process died mid-transfer with no hash: it is held for a human to check.
import { SubmittedTxError, type TxOutcome } from './chain.js';

export type PayoutStatus = 'sending' | 'unconfirmed' | 'held';

export interface PayoutRecord { status: string; tx: string | null; at: number }

export type Next = 'send' | 'wait' | 'done' | 'hold';

/** What to do with a payout given its last record. `at` is unix seconds; expiry plus margin is 15 minutes. */
export async function reconcile(prev: PayoutRecord | null, check: ((hash: string) => Promise<TxOutcome>) | null, now: number): Promise<{ next: Next; outcome?: TxOutcome }> {
  if (!prev || prev.status === 'failed') return { next: 'send' };
  if (prev.status === 'sending' || prev.status === 'held') return { next: 'hold' };
  if (prev.status !== 'unconfirmed' || !prev.tx) return { next: 'wait' };
  if (!check) return { next: 'wait' };
  const outcome = await check(prev.tx);
  if (outcome === 'success') return { next: 'done', outcome };
  if (outcome === 'rejected') return { next: 'send', outcome };
  if (outcome === 'absent' && now - prev.at > 900) return { next: 'send', outcome };
  return { next: 'wait', outcome };
}

export type Sent = { ok: true; hash: string } | { ok: false; unconfirmed: string | null; error: string };

/** Run a transfer and classify the result: sent, submitted with an unknown fate, or failed before submission. */
export async function attempt(send: () => Promise<{ hash: string }>): Promise<Sent> {
  try { return { ok: true, hash: (await send()).hash }; }
  catch (e) {
    if (e instanceof SubmittedTxError) return { ok: false, unconfirmed: e.hash, error: e.message };
    return { ok: false, unconfirmed: null, error: e instanceof Error ? e.message : String(e) };
  }
}
