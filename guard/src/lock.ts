// Spend locks: what a paying agent may spend, enforced in code, outside the model.
//
// Concordium's Protocol-Level Locks (Simple Locks announced for January 2027, Enhanced Locks for March) let an owner
// put fixed rules on an agent's funds on chain: who may receive them, which tokens, until when, and how much in
// total. Until they ship, this lock enforces the same four rules on every x402 payment the agent signs, before it is
// signed, and `toSpec()` exports them in that shape, so moving the rule on chain is a change of where it is enforced,
// not of what it says.
//
//   const lock = new SpendLock({ recipients: [POOL, OWNER], tokens: { CCD: '5000000' }, expiresAt: inAWeek });
//   const pay = concordiumPayer({ address, privateKeyHex, lock });   // every payment passes through lock.select

export interface SpendLockSpec {
  /** accounts payments may go to (the x402 payTo); omitted = any */
  recipients?: string[];
  /** token → most the agent may spend in total, in the token's smallest unit (microCCD for CCD); a token not listed cannot be spent */
  tokens: Record<string, string>;
  /** unix seconds; nothing may be paid after it */
  expiresAt?: number;
}

/** A requirement as x402 offers it: the subset the lock reads. */
export interface PayRequirement { asset: string; amount: string; payTo: string }

export class SpendLockError extends Error {
  constructor(message: string) { super(`spend lock: ${message}`); this.name = 'SpendLockError'; }
}

export class SpendLock {
  private readonly spentBy = new Map<string, bigint>();
  private readonly total: Map<string, bigint>;

  constructor(readonly spec: SpendLockSpec, private readonly now: () => number = () => Math.floor(Date.now() / 1000)) {
    this.total = new Map(Object.entries(spec.tokens).map(([t, a]) => {
      if (!/^\d+$/.test(a)) throw new Error(`spend lock: amount for ${t} must be an integer in the smallest unit, got ${a}`);
      return [t, BigInt(a)];
    }));
  }

  private static tokenOf(asset: string) { return asset === '' || asset.toUpperCase() === 'CCD' ? 'CCD' : asset; }

  /** Why the lock refuses this payment, or null when it may be paid. */
  refusal(r: PayRequirement): string | null {
    if (this.spec.expiresAt !== undefined && this.now() > this.spec.expiresAt) return `expired at ${new Date(this.spec.expiresAt * 1000).toISOString()}`;
    if (this.spec.recipients && !this.spec.recipients.includes(r.payTo)) return `recipient ${r.payTo} is not on the lock`;
    const token = SpendLock.tokenOf(r.asset);
    const cap = this.total.get(token);
    if (cap === undefined) return `token ${token} is not on the lock`;
    if (!/^\d+$/.test(r.amount)) return `unreadable amount ${r.amount}`;
    const left = cap - (this.spentBy.get(token) ?? 0n);
    if (BigInt(r.amount) > left) return `${r.amount} ${token} is more than the ${left} left on the lock`;
    return null;
  }

  /**
   * x402 payment policy: keep the offers the lock allows, reserve the first (the one the client pays) and return only
   * it. A reservation is never released, so a failed payment counts as spent: the lock errs on the side of the owner.
   */
  select<R extends PayRequirement>(_x402Version: number, reqs: R[]): R[] {
    const reasons: string[] = [];
    for (const r of reqs) {
      const why = this.refusal(r);
      if (why) { reasons.push(why); continue; }
      const token = SpendLock.tokenOf(r.asset);
      this.spentBy.set(token, (this.spentBy.get(token) ?? 0n) + BigInt(r.amount));
      return [r];
    }
    throw new SpendLockError(reasons.length ? reasons.join('; ') : 'no payment offered');
  }

  /** Spent and left per token, in the smallest unit. */
  state(): Record<string, { total: string; spent: string; left: string }> {
    return Object.fromEntries([...this.total].map(([t, cap]) => {
      const s = this.spentBy.get(t) ?? 0n;
      return [t, { total: cap.toString(), spent: s.toString(), left: (cap - s).toString() }];
    }));
  }

  /** The lock in the shape of the announced Protocol-Level Lock rules, ready to move on chain. */
  toSpec(owner: string | null = null) {
    return {
      schema: 'sentinel.spend-lock/1',
      enforcedBy: 'code (sentinelagent-guard) until Concordium Protocol-Level Locks ship',
      owner,
      recipients: this.spec.recipients ?? null,
      tokens: Object.entries(this.spec.tokens).map(([id, amount]) => ({ id, amount })),
      expiry: this.spec.expiresAt !== undefined ? new Date(this.spec.expiresAt * 1000).toISOString() : null,
    };
  }
}
